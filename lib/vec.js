import { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import {
  SOUL_DB, VEC_ENABLED, VEC_PROVIDER, VEC_MODEL, VEC_DIM, VEC_MAX_BYTES,
  API_TIMEOUT_MS, RECALL_LIMIT_MAX, RECALL_CANDIDATE_FACTOR,
} from './config.js'
import { MINUTE_MS } from './constants.js'
import { alog } from './stack.js'

const REBUILD_BATCH = 20
const REBUILD_PAUSE_MS = 50

const REBUILD_MAX_ITEMS = 1000

const ERR_LOG_GAP_MS = MINUTE_MS

const KEYWORD_WEIGHT = 0.75
const VEC_WEIGHT = 0.25

let roDb = null
let roStamp = ''
let rwDb = null

function openRead() {
  try {
    const stamp = String(statSync(SOUL_DB).mtimeMs)
    if (roDb && roStamp === stamp) return roDb
    if (roDb) { try { roDb.close() } catch {} }
    roDb = new DatabaseSync(SOUL_DB, { readOnly: true })
    roStamp = stamp
    return roDb
  } catch {
    roDb = null
    roStamp = ''
    return null
  }
}

function openWrite() {
  try {
    if (rwDb) return rwDb
    rwDb = new DatabaseSync(SOUL_DB)
    return rwDb
  } catch { return null }
}

function vecReady() {
  return Boolean(VEC_ENABLED) && String(VEC_PROVIDER || '').trim() !== ''
}

function modelKey(dim) {
  return `${VEC_MODEL}:${dim}`
}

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

function fromBlob(blob) {
  let bytes = null
  if (blob instanceof Uint8Array) bytes = blob
  else if (ArrayBuffer.isView(blob)) bytes = new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
  else if (blob instanceof ArrayBuffer) bytes = new Uint8Array(blob)
  else if (Array.isArray(blob)) bytes = Uint8Array.from(blob)
  if (!bytes || !bytes.byteLength || bytes.byteLength % 4 !== 0) return null
  return new Float32Array(Uint8Array.from(bytes).buffer)
}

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

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

let errLoggedAt = 0
let errLoggedMsg = ''

function warnOnce(msg) {
  const text = String(msg).slice(0, 120)
  const now = Date.now()
  if (text === errLoggedMsg && now - errLoggedAt < ERR_LOG_GAP_MS) return
  errLoggedMsg = text
  errLoggedAt = now
  alog('[vec] ' + text)
}

function currentGeneration(d, key, dim) {
  try {
    const row = d.prepare('SELECT generation_id FROM vec_meta WHERE model_id = ? ORDER BY built_at DESC, id DESC LIMIT 1')
      .get(key)
    if (row && row.generation_id !== null && row.generation_id !== undefined) {
      return Number(row.generation_id) || 0
    }
  } catch {}
  const gen = Date.now()
  d.prepare("INSERT INTO vec_meta (model_id, dim, provider, generation_id, built_at, status) VALUES (?, ?, ?, ?, ?, 'ready')")
    .run(key, dim, String(VEC_PROVIDER || ''), gen, gen)
  return gen
}

function dominantDim(d, prefix) {
  try {
    const row = d.prepare('SELECT dim, COUNT(*) AS n FROM vec WHERE model_id LIKE ? GROUP BY dim ORDER BY n DESC, dim DESC LIMIT 1')
      .get(prefix + '%')
    return row ? Number(row.dim) || 0 : 0
  } catch { return 0 }
}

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
    d.prepare('DELETE FROM vec WHERE memory_id = ?').run(id)
    d.prepare('INSERT INTO vec (memory_id, model_id, dim, generation_id, blob) VALUES (?, ?, ?, ?, ?)')
      .run(id, key, vec.length, generation, blob)
    return true
  } catch { return false }
}

export async function searchSimilar(ownerId, query, limit) {
  try {
    if (!vecReady() || !ownerId) return []
    const qvec = await embed(query)
    if (!qvec) return []
    const d = openRead()
    if (!d) return []
    const top = Math.max(1, Math.min(RECALL_LIMIT_MAX, Number(limit) || 5))
    const scanCap = Math.max(200, top * RECALL_CANDIDATE_FACTOR)
    const rows = d.prepare(`SELECT m.id AS id, v.dim AS dim, v.blob AS blob
      FROM vec v JOIN memory m ON m.id = v.memory_id
      WHERE m.owner_id = ? AND m.status = 'active' AND v.model_id = ?
      ORDER BY m.id DESC LIMIT ?`).all(String(ownerId), modelKey(qvec.length), scanCap)
    const scored = []
    for (const row of rows) {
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
    const pauseMs = clampInt(opts.pauseMs, REBUILD_PAUSE_MS, 0, MINUTE_MS)
    const maxItems = clampInt(opts.limit, REBUILD_MAX_ITEMS, 1, REBUILD_MAX_ITEMS)
    const stopped = () => (opts.signal && opts.signal.aborted === true) ||
      (typeof opts.shouldStop === 'function' && opts.shouldStop() === true)

    const d = openWrite()
    if (!d) return out

    let dim = VEC_DIM > 0 ? VEC_DIM : dominantDim(d, modelKey(''))
    let done = 0
    let lastId = 0

    while (done < maxItems) {
      if (stopped()) break
      const want = Math.min(batchSize, maxItems - done)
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

export function hybridScore(input) {
  const src = input && typeof input === 'object' ? input : {}
  const kw = Number(src.keywordScore)
  const keyword = Number.isFinite(kw) ? Math.max(0, kw) : 0
  const hasVec = src.vecScore !== undefined && src.vecScore !== null
  const cos = Number(src.vecScore)
  const vector = hasVec && Number.isFinite(cos)
    ? ((Math.max(-1, Math.min(1, cos)) + 1) / 2) * VEC_WEIGHT
    : 0
  return keyword * KEYWORD_WEIGHT + vector
}
