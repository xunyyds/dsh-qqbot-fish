// 向量召回：可选的语义检索层。默认完全惰性——VEC_ENABLED 关着或没配服务时，
// embed() 立刻返回 null，一次网络请求都不发，searchSimilar() 也不碰库，
// 关键词召回完全不受影响。
//
// 落库格式沿用鱼魂的老库：
//   vec(memory_id, model_id, dim, generation_id, blob)   blob = Float32Array 的原始字节
//   vec_meta 记当前代 generation_id（哪一批算出来的）、provider、维度
//   model_id 写成「模型名:维度」：换模型 / 换维度天然分桶，旧向量不会串进新查询。
//
// 失败安全：对外函数都不 throw，读不到库、网络挂、数据脏一律退化成 null / [] / false。
import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import {
  SOUL_DB, VEC_ENABLED, VEC_PROVIDER, VEC_MODEL, VEC_DIM, VEC_MAX_BYTES,
  API_TIMEOUT_MS, RECALL_LIMIT_MAX, RECALL_CANDIDATE_FACTOR,
} from './config.js'
import { alog } from './stack.js'

// ── 模块内部节奏参数（config.js 里没有对应开关，只在这里用） ──

/** 补算时一批多少条、批与批之间歇多久（限速，别把 embedding 服务打爆）。 */
const REBUILD_BATCH = 20
const REBUILD_PAUSE_MS = 50

/** 一次补算默认最多处理多少条（deps.limit 可以覆盖）。 */
const REBUILD_MAX_ITEMS = 1000

/** 同一条错误日志的最短重复间隔：服务挂了不能每轮刷一行。 */
const ERR_LOG_GAP_MS = 60_000

/**
 * 融合分的权重：关键词命中的是「原词真的对上了」，属于硬证据；
 * 向量只说明「意思像」，容易把一堆同语义的旧闲聊顶上来。
 * 所以关键词拿 3 倍权重，向量部分只负责在同分附近微调先后。
 */
const KEYWORD_WEIGHT = 0.75
const VEC_WEIGHT = 0.25

// ── 连接：第一次真正用到才打开，打不开一律当「没有库」 ──

let roDb = null
let roStamp = ''
let rwDb = null

/** 只读连接：库文件改了就重开（跟 soul.js 一个套路）。 */
function openRead() {
  try {
    const stamp = String(statSync(SOUL_DB).mtimeMs)
    if (roDb && roStamp === stamp) return roDb
    if (roDb) { try { roDb.close() } catch { /* 已经关掉就算了 */ } }
    roDb = new DatabaseSync(SOUL_DB, { readOnly: true })
    roStamp = stamp
    return roDb
  } catch {
    roDb = null
    roStamp = ''
    return null
  }
}

/** 写连接：整个进程复用一条，打不开返回 null。 */
function openWrite() {
  try {
    if (rwDb) return rwDb
    rwDb = new DatabaseSync(SOUL_DB)
    return rwDb
  } catch { return null }
}

// ── 小工具 ──

/** 向量层是否真的可用：总开关打开 + 配了服务地址，两个条件缺一不可。 */
function vecReady() {
  return Boolean(VEC_ENABLED) && String(VEC_PROVIDER || '').trim() !== ''
}

/** 当前模型 + 维度对应的 model_id；维度 0 表示「还不知道，等返回结果告诉我们」。 */
function modelKey(dim) {
  return `${VEC_MODEL}:${dim}`
}

/** 各种入参收敛成干净的 Float32Array；空、含 NaN / Infinity 的都当脏数据返回 null。 */
function toFloat32(value) {
  let out = null
  if (value instanceof Float32Array) out = value
  else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    try { out = Float32Array.from(value) } catch { return null }
  }
  if (!out || !out.length) return null
  for (let i = 0; i < out.length; i++) {
    if (!Number.isFinite(out[i])) return null
  }
  return out
}

/** blob（Uint8Array / Buffer / ArrayBuffer / 数字数组）→ Float32Array；长度不是 4 的倍数算坏数据。 */
function fromBlob(blob) {
  let bytes = null
  if (blob instanceof Uint8Array) bytes = blob
  else if (ArrayBuffer.isView(blob)) bytes = new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
  else if (blob instanceof ArrayBuffer) bytes = new Uint8Array(blob)
  else if (Array.isArray(blob)) bytes = Uint8Array.from(blob)
  if (!bytes || !bytes.byteLength || bytes.byteLength % 4 !== 0) return null
  // 复制一份再包 Float32Array：sqlite 返回的视图起点不一定按 4 字节对齐
  return new Float32Array(Uint8Array.from(bytes).buffer)
}

/** 余弦相似度；任一向量全零就没方向可比，返回 0。 */
function cosine(a, b) {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 可选数字参数夹到 [min, max]；没传或不是数字就用默认值。 */
function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

// ── 日志限流 ──

let errLoggedAt = 0
let errLoggedMsg = ''

/** 同一句错误 60 秒内只记一次，避免服务挂掉时每轮 recall 都刷一行日志。 */
function warnOnce(msg) {
  const text = String(msg).slice(0, 120)
  const now = Date.now()
  if (text === errLoggedMsg && now - errLoggedAt < ERR_LOG_GAP_MS) return
  errLoggedMsg = text
  errLoggedAt = now
  alog('[vec] ' + text)
}

// ── vec / vec_meta 读写 ──

/** 当前代的 generation_id：vec_meta 里有就沿用，没有就建一条（顺手记下 provider 与维度）。 */
function currentGeneration(d, key, dim) {
  try {
    const row = d.prepare('SELECT generation_id FROM vec_meta WHERE model_id = ? ORDER BY built_at DESC, id DESC LIMIT 1')
      .get(key)
    if (row && row.generation_id !== null && row.generation_id !== undefined) {
      return Number(row.generation_id) || 0
    }
  } catch { /* 没有 vec_meta 或结构不同：下面照常建一条，建不了由调用方的 try 兜住 */ }
  const gen = Date.now()
  d.prepare("INSERT INTO vec_meta (model_id, dim, provider, generation_id, built_at, status) VALUES (?, ?, ?, ?, ?, 'ready')")
    .run(key, dim, String(VEC_PROVIDER || ''), gen, gen)
  return gen
}

/** 库里这个模型最常用的维度；没有就 0（= 未知）。 */
function dominantDim(d, prefix) {
  try {
    const row = d.prepare('SELECT dim, COUNT(*) AS n FROM vec WHERE model_id LIKE ? GROUP BY dim ORDER BY n DESC, dim DESC LIMIT 1')
      .get(prefix + '%')
    return row ? Number(row.dim) || 0 : 0
  } catch { return 0 }
}

/**
 * 文本 → 向量。没开向量层、没配服务、服务报错、超时，一律返回 null。
 * 走 OpenAI 兼容的 /embeddings 协议：POST { model, input }，读 data[0].embedding。
 * VEC_PROVIDER 要写到端点为止（例如 http://127.0.0.1:8080/v1/embeddings）。
 */
export async function embed(text) {
  if (!vecReady()) return null
  const input = String(text ?? '').trim()
  if (!input) return null
  try {
    const r = await fetch(String(VEC_PROVIDER || '').trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: VEC_MODEL, input }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    })
    if (!r || !r.ok) {
      warnOnce(`embedding 服务返回 ${(r && r.status) || '未知状态'}，这次就当没有向量`)
      return null
    }
    const body = await r.json()
    const raw = body && Array.isArray(body.data) && body.data[0] ? body.data[0].embedding : null
    const vec = toFloat32(raw)
    if (!vec) {
      warnOnce('embedding 服务返回的向量不合法，这次就当没有向量')
      return null
    }
    if (VEC_DIM > 0 && vec.length !== VEC_DIM) {
      warnOnce(`embedding 维度 ${vec.length} 与配置的 ${VEC_DIM} 不一致，看下 QQBOT_VEC_MODEL / QQBOT_VEC_DIM`)
      return null
    }
    return vec
  } catch (e) {
    warnOnce('embedding 请求失败：' + String((e && e.message) || e))
    return null
  }
}

/**
 * 存一条记忆的向量（同一条记忆只留最新一份）。
 * blob 存 Float32Array 的原始字节，dim 取长度，model_id 写「模型名:维度」，
 * generation_id 从 vec_meta 的当前代取。超过 VEC_MAX_BYTES 直接拒绝，任何异常返回 false。
 */
export function storeVector(memoryId, vecLike) {
  try {
    const id = Number(memoryId)
    if (!Number.isInteger(id) || id <= 0) return false
    const vec = toFloat32(vecLike)
    if (!vec) return false
    if (vec.length * 4 > VEC_MAX_BYTES) return false
    const d = openWrite()
    if (!d) return false
    const key = modelKey(vec.length)
    const generation = currentGeneration(d, key, vec.length)
    const blob = Buffer.from(new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength))
    // 一条记忆只保留一份向量：先删再插，省得同一 id 堆多行把余弦比串
    d.prepare('DELETE FROM vec WHERE memory_id = ?').run(id)
    d.prepare('INSERT INTO vec (memory_id, model_id, dim, generation_id, blob) VALUES (?, ?, ?, ?, ?)')
      .run(id, key, vec.length, generation, blob)
    return true
  } catch { return false }
}

/**
 * 语义检索：给当前说话人的 active 记忆按余弦打分，只比同 model_id 的向量。
 * 没开向量层、拿不到 query 向量、库读不了、数据脏，一律返回 []。
 */
export async function searchSimilar(ownerId, query, limit) {
  try {
    if (!vecReady() || !ownerId) return []
    const qvec = await embed(query)
    if (!qvec) return []
    const d = openRead()
    if (!d) return []
    const top = Math.max(1, Math.min(RECALL_LIMIT_MAX, Number(limit) || 5))
    // 先多取几倍候选再截断；按 id 倒序取，新记忆更可能有用。
    const scanCap = Math.max(200, top * RECALL_CANDIDATE_FACTOR)
    const rows = d.prepare(`SELECT m.id AS id, v.dim AS dim, v.blob AS blob
      FROM vec v JOIN memory m ON m.id = v.memory_id
      WHERE m.owner_id = ? AND m.status = 'active' AND v.model_id = ?
      ORDER BY m.id DESC LIMIT ?`).all(String(ownerId), modelKey(qvec.length), scanCap)
    const scored = []
    for (const row of rows) {
      // 老数据可能维度对不上（换过模型 / 写坏了），跳过别硬算
      if (Number(row.dim) !== qvec.length) continue
      const vec = fromBlob(row.blob)
      if (!vec || vec.length !== qvec.length) continue
      const score = cosine(qvec, vec)
      if (!Number.isFinite(score)) continue
      scored.push({ id: Number(row.id), score })
    }
    scored.sort((a, b) => b.score - a.score || b.id - a.id)
    return scored.slice(0, top)
  } catch { return [] }
}

/**
 * 向量层状态（面板 / 诊断用）：开关、模型、当前维度、库里向量条数，
 * 以及已有向量是否还跟当前配置对得上（对不上就该跑一次 rebuildVectors）。
 */
export function vecStatus() {
  const status = {
    enabled: vecReady(),
    model: String(VEC_MODEL || ''),
    dim: VEC_DIM > 0 ? VEC_DIM : 0,
    count: 0,
    compatible: true,
  }
  const d = openRead()
  if (!d) return status
  try {
    const all = d.prepare('SELECT COUNT(*) AS n FROM vec').get()
    status.count = Number(all && all.n) || 0
    // 「模型名:」前缀：只关心当前模型名下的向量，别人的模型不参与兼容性判断
    const dims = d.prepare('SELECT dim, COUNT(*) AS n FROM vec WHERE model_id LIKE ? GROUP BY dim')
      .all(modelKey('') + '%')
    if (!dims.length) return status
    const usable = dims.map((r) => ({ dim: Number(r.dim) || 0, n: Number(r.n) || 0 }))
    if (VEC_DIM <= 0) {
      const best = usable.slice().sort((a, b) => b.n - a.n || b.dim - a.dim)[0]
      status.dim = best.dim
    }
    status.compatible = usable.every((r) => r.dim === status.dim)
    return status
  } catch { return status }
}

/**
 * 给某个人补算向量：分批、限速、可中断。
 * deps: { ownerId, embed?, limit?, batchSize?, pauseMs?, signal?, shouldStop? }
 *   embed 注入假的实现便于测试；不注入时用真实 embed()（没配服务就什么都不做）。
 * 返回 { built, skipped, failed }：
 *   built 写进库、skipped 空文本 / 维度不合 / 超体积、failed 算不出来（网络或服务问题）。
 */
export async function rebuildVectors(deps) {
  const out = { built: 0, skipped: 0, failed: 0 }
  const opts = deps && typeof deps === 'object' ? deps : {}
  try {
    const inject = typeof opts.embed === 'function' ? opts.embed : null
    if (!inject && !vecReady()) return out
    const embedFn = inject || embed
    const ownerId = String(opts.ownerId || '')
    if (!ownerId) return out

    const batchSize = clampInt(opts.batchSize, REBUILD_BATCH, 1, 200)
    const pauseMs = clampInt(opts.pauseMs, REBUILD_PAUSE_MS, 0, 60_000)
    const maxItems = clampInt(opts.limit, REBUILD_MAX_ITEMS, 1, REBUILD_MAX_ITEMS)
    const stopped = () => (opts.signal && opts.signal.aborted === true) ||
      (typeof opts.shouldStop === 'function' && opts.shouldStop() === true)

    const d = openWrite()
    if (!d) return out

    // 维度：配了就按配置；没配就先看库里现成的；实在没有就等第一条结果告诉我们
    let dim = VEC_DIM > 0 ? VEC_DIM : dominantDim(d, modelKey(''))
    let done = 0
    let lastId = 0

    while (done < maxItems) {
      if (stopped()) break
      const want = Math.min(batchSize, maxItems - done)
      // 用 id 游标往后推：写库失败的那几条不会下一轮又被捞回来重算
      const rows = d.prepare(`SELECT m.id AS id, m.content AS content FROM memory m
        WHERE m.owner_id = ? AND m.status = 'active' AND m.id > ?
          AND NOT EXISTS (SELECT 1 FROM vec v WHERE v.memory_id = m.id AND v.model_id = ?)
        ORDER BY m.id LIMIT ?`).all(ownerId, lastId, modelKey(dim), want)
      if (!rows.length) break

      for (const row of rows) {
        if (stopped()) break
        done++
        lastId = Number(row.id)
        const text = String(row.content || '').trim()
        if (!text) { out.skipped++; continue }
        let vec = null
        try { vec = await embedFn(text) } catch { vec = null }
        const float = toFloat32(vec)
        if (!float) { out.failed++; continue }
        // 配置了维度就按配置卡；自适应模式下第一份结果决定维度，之后的都按它对齐
        if (VEC_DIM > 0 && float.length !== VEC_DIM) { out.skipped++; continue }
        if (float.length * 4 > VEC_MAX_BYTES) { out.skipped++; continue }
        if (dim !== float.length) dim = float.length
        if (storeVector(Number(row.id), float)) out.built++
        else out.failed++
      }

      if (stopped()) break
      if (rows.length >= want && done < maxItems && pauseMs > 0) await sleep(pauseMs)
    }
    return out
  } catch { return out }
}

/**
 * 关键词分与向量分的融合（纯函数，只用于排序，不落库）。
 * - 关键词分原样保留量纲（soul.recall 里是「重要度 × 衰减 + 召回强化」，大致 0~4）；
 * - 向量分是余弦（-1~1），先归一到 0~1 再乘权重；
 * - 没给 vecScore 时向量部分算 0，不会凭空给记忆加分。
 * 关键词权重更高：原词对上是硬证据，语义相近只能算旁证。
 */
export function hybridScore(input) {
  const src = input && typeof input === 'object' ? input : {}
  const kw = Number(src.keywordScore)
  const keyword = Number.isFinite(kw) ? Math.max(0, kw) : 0
  // vecScore 缺失（undefined / null）就是「没有向量分」，不是「余弦 0」——后者是 +0.125
  const hasVec = src.vecScore !== undefined && src.vecScore !== null
  const cos = Number(src.vecScore)
  const vector = hasVec && Number.isFinite(cos)
    ? ((Math.max(-1, Math.min(1, cos)) + 1) / 2) * VEC_WEIGHT
    : 0
  return keyword * KEYWORD_WEIGHT + vector
}
