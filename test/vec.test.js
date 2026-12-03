// 向量召回层：默认惰性、按 OpenAI 兼容协议取向量、按余弦排序、维度不合跳过。
// 全程离线：把 globalThis.fetch 换成假的，既能测成功路径，也能断言「一次请求都不发」。
// config.js 在 import 时读 env，所以先把库路径 / 开关指向临时目录再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const VEC_MODULE = pathToFileURL(join(ROOT, 'lib/vec.js')).href
const DIR = mkdtempSync(join(tmpdir(), 'fish-vec-'))
const DB = join(DIR, 'soul.db')
const LOG = join(DIR, 'qqbot.log')
const PROVIDER = 'http://127.0.0.1:1/v1/embeddings'

process.env.FISH_SOUL_DB = DB
process.env.QQBOT_FISH_LOG = LOG
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')
// 本进程按「开着向量层」跑；关掉时的行为交给子进程（config 一个进程只读一次 env）
process.env.QQBOT_VEC = '1'
process.env.QQBOT_VEC_PROVIDER = PROVIDER
process.env.QQBOT_VEC_MODEL = 'fake-embed'
process.env.QQBOT_VEC_DIM = '3'
process.env.QQBOT_VEC_MAX_BYTES = '48' // 12 个 float：够 3 维用，超了正好能测出拒绝

// 临时 soul.db：只建这个模块用到的三张表（列名跟鱼魂的库一致）
const setup = new DatabaseSync(DB)
setup.exec(`CREATE TABLE memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT, character_id TEXT, owner_id TEXT,
  channel TEXT, channel_id TEXT, kind TEXT, content TEXT, keywords TEXT,
  importance INTEGER, emotion INTEGER, source_session TEXT,
  created_at INTEGER, updated_at INTEGER, valid_to INTEGER, status TEXT,
  evidence TEXT, visibility TEXT
)`)
setup.exec('CREATE TABLE vec (memory_id INTEGER, model_id TEXT, dim INTEGER, generation_id INTEGER, blob BLOB)')
setup.exec(`CREATE TABLE vec_meta (
  id INTEGER PRIMARY KEY AUTOINCREMENT, model_id TEXT, dim INTEGER, provider TEXT,
  generation_id INTEGER, built_at INTEGER, status TEXT
)`)
setup.close()

// 拦掉所有 fetch：测试里任何一次真实请求都算错，也保证离线能跑
let fetchHits = 0
let fetchImpl = () => { throw new Error('测试里不该真的联网') }
globalThis.fetch = async (url, init) => { fetchHits++; return fetchImpl(url, init) }

const vec = await import('../lib/vec.js')

const OWNER = 'user:vec_a'

/** OpenAI 兼容 /embeddings 的假响应。 */
const okEmbedding = (arr) => ({ ok: true, status: 200, json: async () => ({ data: [{ embedding: arr }] }) })

function insertMemory(ownerId, content, status = 'active') {
  const d = new DatabaseSync(DB)
  try {
    const r = d.prepare(`INSERT INTO memory (character_id, owner_id, channel, channel_id, kind, content, keywords,
      importance, emotion, source_session, created_at, updated_at, valid_to, status, evidence, visibility)
      VALUES ('feiyu', ?, 'qq', '', 'fact', ?, '', 3, 0, '', ?, ?, NULL, ?, '', 'normal')`)
      .run(ownerId, content, Date.now(), Date.now(), status)
    return Number(r.lastInsertRowid)
  } finally { d.close() }
}

const vecRows = () => {
  const d = new DatabaseSync(DB, { readOnly: true })
  try { return d.prepare('SELECT memory_id, model_id, dim, generation_id, blob FROM vec ORDER BY memory_id').all() } finally { d.close() }
}

/** 某人名下当前模型（3 维）的向量条数。 */
function vecCountFor(ownerId) {
  const d = new DatabaseSync(DB, { readOnly: true })
  try {
    return Number(d.prepare(`SELECT COUNT(*) AS n FROM vec v JOIN memory m ON m.id = v.memory_id
      WHERE m.owner_id = ? AND v.model_id = 'fake-embed:3'`).get(ownerId).n) || 0
  } finally { d.close() }
}

const readLog = () => { try { return readFileSync(LOG, 'utf8') } catch { return '' } }

// ── 1. 默认惰性 ──

test('没开向量或没配服务时：embed 立刻 null，一次请求都不发', () => {
  const baseEnv = {}
  for (const k of ['PATH', 'HOME', 'TMPDIR']) if (process.env[k]) baseEnv[k] = process.env[k]

  /** 在独立进程里跑（config 的开关快照只能在 import 时决定），回传调用结果。 */
  const runChild = (extra) => {
    const script = `
      const calls = []
      globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error('不该发请求') }
      const v = await import(${JSON.stringify(VEC_MODULE)})
      const one = await v.embed('今天想聊钓鱼')
      const rebuilt = await v.rebuildVectors({ ownerId: 'user:child' })
      const similar = await v.searchSimilar('user:child', '钓鱼', 3)
      console.log(JSON.stringify({ one: one === null ? null : [...one], calls, rebuilt, similar }))
    `
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...baseEnv, FISH_SOUL_DB: DB, QQBOT_FISH_LOG: LOG, ...extra },
      encoding: 'utf8',
    })
    return JSON.parse(out.trim().split('\n').pop())
  }

  // 开关关着：地址配了也不许请求
  const off = runChild({ QQBOT_VEC: '0', QQBOT_VEC_PROVIDER: PROVIDER })
  assert.equal(off.one, null)
  assert.deepEqual(off.calls, [])
  assert.deepEqual(off.rebuilt, { built: 0, skipped: 0, failed: 0 })
  assert.deepEqual(off.similar, [])

  // 开关开着但没配地址：同样什么都不做
  const noProvider = runChild({ QQBOT_VEC: '1', QQBOT_VEC_PROVIDER: '' })
  assert.equal(noProvider.one, null)
  assert.deepEqual(noProvider.calls, [])
  assert.deepEqual(noProvider.rebuilt, { built: 0, skipped: 0, failed: 0 })
  assert.deepEqual(noProvider.similar, [])
})

// ── 2. 协议 ──

test('打开后按 OpenAI 兼容协议 POST，读 data[0].embedding', async () => {
  let seen = null
  const before = fetchHits
  fetchImpl = async (url, init) => {
    seen = { url: String(url), init }
    return okEmbedding([0.6, 0.8, 0])
  }
  const v = await vec.embed('一起去钓鱼')
  assert.ok(v instanceof Float32Array, '应该拿到 Float32Array')
  assert.equal(v.length, 3)
  assert.ok(Math.abs(v[0] - 0.6) < 1e-6)
  assert.ok(Math.abs(v[1] - 0.8) < 1e-6)
  assert.equal(fetchHits - before, 1)
  assert.equal(seen.url, PROVIDER)
  assert.equal(seen.init.method, 'POST')
  const body = JSON.parse(seen.init.body)
  assert.equal(body.model, 'fake-embed')
  assert.equal(body.input, '一起去钓鱼')

  // 空文本不值得发一次请求
  const afterEmpty = fetchHits
  assert.equal(await vec.embed('   '), null)
  assert.equal(fetchHits, afterEmpty)
})

// ── 3. 失败降级 ──

test('服务挂了 / 返回 500：embed 返回 null，同一句错误只记一次', async () => {
  const mark = readLog().length
  fetchImpl = async () => { throw new Error('连接被拒绝') }
  assert.equal(await vec.embed('随便一句'), null)
  assert.equal(await vec.embed('再来一句'), null)
  // 两次同样的失败只该留一行日志，不能每轮刷屏
  const lines = readLog().slice(mark).split('\n').filter((l) => l.includes('[vec]'))
  assert.equal(lines.length, 1)

  fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) })
  assert.equal(await vec.embed('服务出错'), null)
})

// ── 4. 往返 + 排序 ──

test('storeVector / searchSimilar 往返：按余弦从大到小排', async () => {
  const near = insertMemory(OWNER, '钓鱼竿收在阳台柜子里')
  const far = insertMemory(OWNER, '猫粮快没了记得买')
  const mid = insertMemory(OWNER, '周末去河边坐坐')
  assert.equal(vec.storeVector(near, Float32Array.of(1, 0, 0)), true)
  assert.equal(vec.storeVector(far, Float32Array.of(0, 1, 0)), true)
  assert.equal(vec.storeVector(mid, Float32Array.of(0.9, 0.1, 0)), true)

  fetchImpl = async () => okEmbedding([1, 0, 0])
  const rows = await vec.searchSimilar(OWNER, '找钓鱼的东西', 3)
  assert.deepEqual(rows.map((r) => r.id), [near, mid, far])
  assert.ok(rows[0].score > 0.99)
  assert.ok(rows[1].score > 0.9 && rows[1].score < 1)
  assert.ok(Math.abs(rows[2].score) < 1e-6)

  // 落库格式：blob 是 Float32Array 的字节，model_id 带维度，代际来自 vec_meta
  const stored = vecRows().find((r) => r.memory_id === near)
  assert.equal(stored.model_id, 'fake-embed:3')
  assert.equal(Number(stored.dim), 3)
  assert.equal(Number(stored.blob.byteLength), 12)
  assert.ok(Number(stored.generation_id) > 0)
})

// ── 5. 只认自己的 active 记忆 ──

test('searchSimilar 只看这个人的 active 记忆', async () => {
  const mine = insertMemory(OWNER, '鱼缸该换水了')
  const other = insertMemory('user:vec_b', '别人家的鱼缸')
  const gone = insertMemory(OWNER, '删掉的旧事', 'archived')
  assert.equal(vec.storeVector(mine, Float32Array.of(1, 0, 0)), true)
  assert.equal(vec.storeVector(other, Float32Array.of(1, 0, 0)), true)
  assert.equal(vec.storeVector(gone, Float32Array.of(1, 0, 0)), true)

  fetchImpl = async () => okEmbedding([1, 0, 0])
  const ids = (await vec.searchSimilar(OWNER, '鱼缸', 20)).map((r) => r.id)
  assert.ok(ids.includes(mine), '自己的 active 记忆要能查到')
  assert.ok(!ids.includes(other), '别人名下的不该出来')
  assert.ok(!ids.includes(gone), '已归档的不该出来')
})

// ── 6. 状态 ──

test('vecStatus：开关、模型、维度、条数、兼容性', () => {
  const st = vec.vecStatus()
  assert.equal(st.enabled, true)
  assert.equal(st.model, 'fake-embed')
  assert.equal(st.dim, 3)
  assert.equal(st.count, vecRows().length)
  assert.equal(st.compatible, true, '这时库里全是 3 维，应该算兼容')
})

// ── 7. 维度不一致 ──

test('维度不一致的向量跳过，vecStatus 报不兼容', async () => {
  const bad = insertMemory(OWNER, '只存了一半的旧向量')
  // 换模型 / 换维度留下的旧数据：维度不同的 model_id 天然不会被查询命中
  assert.equal(vec.storeVector(bad, Float32Array.of(0.5, 0.5)), true)
  assert.ok(vecRows().some((r) => r.model_id === 'fake-embed:2'))

  fetchImpl = async () => okEmbedding([1, 0, 0])
  const ids = (await vec.searchSimilar(OWNER, '旧向量', 20)).map((r) => r.id)
  assert.ok(!ids.includes(bad), '维度对不上的不该参与排序')
  assert.equal(vec.vecStatus().compatible, false)

  // 还有更脏的：model_id 写着 3 维、blob 里只有 2 个 float
  const dirty = insertMemory(OWNER, '写坏的向量')
  const raw = new DatabaseSync(DB)
  try {
    raw.prepare('INSERT INTO vec (memory_id, model_id, dim, generation_id, blob) VALUES (?, ?, 3, 1, ?)')
      .run(dirty, 'fake-embed:3', Buffer.from(Float32Array.of(1, 0).buffer))
  } finally { raw.close() }
  const ids2 = (await vec.searchSimilar(OWNER, '写坏', 20)).map((r) => r.id)
  assert.ok(!ids2.includes(dirty), 'blob 长度跟查询维度对不上要跳过')
})

// ── 8. 融合分 ──

test('hybridScore：关键词权重高于向量，没给向量分就不加分', () => {
  // 权重钉在这里：关键词 0.75、向量 0.25
  assert.ok(Math.abs(vec.hybridScore({ keywordScore: 1 }) - 0.75) < 1e-9)
  assert.ok(Math.abs(vec.hybridScore({ vecScore: 1 }) - 0.25) < 1e-9)
  assert.equal(vec.hybridScore({ vecScore: -1 }), 0)
  // 关键词更强的必须压过只有向量像的
  assert.ok(vec.hybridScore({ keywordScore: 1, vecScore: 0 }) > vec.hybridScore({ keywordScore: 0, vecScore: 1 }))
  // 关键词分高一档就够顶过向量满分
  assert.ok(vec.hybridScore({ keywordScore: 3 }) > vec.hybridScore({ keywordScore: 2, vecScore: 1 }))
  // 没给 vecScore 时向量部分算 0，而不是「余弦 0」折算出的 +0.125
  assert.equal(vec.hybridScore({ keywordScore: 2 }), 1.5)
  assert.equal(vec.hybridScore({}), 0)
  assert.equal(vec.hybridScore(null), 0)
})

// ── 9. 补算 ──

test('rebuildVectors：补算缺向量的记忆，坏文本跳过不算成功', async () => {
  const owner = 'user:vec_rebuild'
  insertMemory(owner, '喜欢在雨天听歌')
  insertMemory(owner, '答应过周三一起去钓鱼')
  insertMemory(owner, '   ') // 空内容：不该浪费一次请求
  insertMemory(owner, '这条算不出来')

  const called = []
  const fake = async (text) => {
    called.push(text)
    if (text.includes('算不出来')) throw new Error('故意失败')
    return Float32Array.of(text.length, 0.5, 0.5)
  }
  const res = await vec.rebuildVectors({ ownerId: owner, embed: fake, batchSize: 2, pauseMs: 0 })
  assert.deepEqual(res, { built: 2, skipped: 1, failed: 1 })
  assert.equal(called.length, 3, '空内容不该触发 embed')
  assert.equal(vecCountFor(owner), 2, '两条成功的要真的落库')
})

test('rebuildVectors 可中断：signal 已取消就一条不算，shouldStop 喊停就提前收手', async () => {
  const owner = 'user:vec_stop'
  insertMemory(owner, '第一条')
  insertMemory(owner, '第二条')
  insertMemory(owner, '第三条')

  let calls = 0
  const fake = async () => { calls++; return Float32Array.of(1, 0, 0) }

  const aborted = await vec.rebuildVectors({ ownerId: owner, embed: fake, signal: AbortSignal.abort(), pauseMs: 0 })
  assert.deepEqual(aborted, { built: 0, skipped: 0, failed: 0 })
  assert.equal(calls, 0)

  // 算到第二条就喊停：剩下的不碰
  const part = await vec.rebuildVectors({ ownerId: owner, embed: fake, pauseMs: 0, shouldStop: () => calls >= 2 })
  assert.equal(part.built, 2)
  assert.equal(calls, 2)
  assert.equal(vecCountFor(owner), 2)
})

// ── 10. 体积上限 ──

test('storeVector 拒绝超过 VEC_MAX_BYTES 的向量', () => {
  const id = insertMemory(OWNER, '大向量')
  // VEC_MAX_BYTES=48 → 12 个 float，13 个就该拒
  assert.equal(vec.storeVector(id, new Float32Array(13)), false)
  assert.equal(vec.storeVector(id, new Float32Array(12)), true)
  assert.equal(vec.storeVector(id, Float32Array.of()), false)
  assert.equal(vec.storeVector(0, Float32Array.of(1, 2, 3)), false)
})
