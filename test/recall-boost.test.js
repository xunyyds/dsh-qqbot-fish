// 召回强化：被想起来的记忆下次更容易被想起来（打分加 min(10, recall_count) * 0.1），
// 每次召回顺便记账（recall_count +1、last_recalled_at）。写库走 best-effort，坏了不影响返回。
// config.js 在 import 时读 env：先把路径指到临时目录、把表建好，再动态 import soul.js。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DIR = mkdtempSync(join(tmpdir(), 'fish-recall-boost-'))
const DB = join(DIR, 'soul.db')
process.env.FISH_SOUL_DB = DB
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')

const setup = new DatabaseSync(DB)
// memory 表要带召回两列：库是鱼魂建的，这里按同一套列造一个临时库
setup.exec(`CREATE TABLE memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT, character_id TEXT, owner_id TEXT,
  channel TEXT, channel_id TEXT, kind TEXT, content TEXT, keywords TEXT,
  importance INTEGER, emotion INTEGER, source_session TEXT,
  created_at INTEGER, updated_at INTEGER, valid_to INTEGER, status TEXT,
  evidence TEXT, visibility TEXT, recall_count INTEGER DEFAULT 0, last_recalled_at INTEGER
)`)
setup.exec('CREATE TABLE vec (memory_id INTEGER)')
setup.close()

const { CHARACTER_ID } = await import('../lib/config.js')
const soul = await import('../lib/soul.js')

const OWNER = 'user:p_boost'
const OWNER_BUMP = 'user:p_bump'
const OWNER_CAP = 'user:p_cap'
// 重要度 3 在衰减之外：两条分数只看召回强化，排序结论才稳定
const NOW = Date.now()

/** 直接插行：完全控制 recall_count，不用先写后改（也避开只读连接按 mtime 缓存）。 */
function seed({ ownerId, content, recallCount }) {
  const d = new DatabaseSync(DB)
  try {
    const r = d.prepare(`INSERT INTO memory (character_id, owner_id, channel, channel_id, kind, content, keywords,
      importance, emotion, source_session, created_at, updated_at, valid_to, status, evidence, visibility,
      recall_count, last_recalled_at)
      VALUES (?, ?, 'qq', '', 'fact', ?, '', 3, 0, '', ?, ?, NULL, 'active', '', 'normal', ?, NULL)`)
      .run(CHARACTER_ID, ownerId, content, NOW, NOW, recallCount)
    return Number(r.lastInsertRowid)
  } finally { d.close() }
}

const readRow = (id) => {
  const d = new DatabaseSync(DB, { readOnly: true })
  try { return d.prepare('SELECT recall_count, last_recalled_at FROM memory WHERE id = ?').get(id) } finally { d.close() }
}

// 全部先落库：第一次 recall 之前库就是最终样子，不赌 mtime 刷新
const BOOSTED = seed({ ownerId: OWNER, content: '约定每周三一起去钓鱼', recallCount: 8 })
const PLAIN = seed({ ownerId: OWNER, content: '楼下小店的鱼丸很好吃', recallCount: 0 })
// 专门给记账用的一对：一次都没被召回过（last_recalled_at 是 NULL）
const FRESH_A = seed({ ownerId: OWNER_BUMP, content: '鱼缸该换水了', recallCount: 0 })
const FRESH_B = seed({ ownerId: OWNER_BUMP, content: '鱼食放在柜子第二层', recallCount: 0 })
const CAPPED = seed({ ownerId: OWNER_CAP, content: '钓具清单放在阳台柜子', recallCount: 50 })

test('同重要度时，召回过的排前面（8 次 ≈ +0.8 分）', () => {
  const rows = soul.recall({ ownerId: OWNER, query: '鱼', limit: 5 })
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, BOOSTED, '召回计数高的应该排前面')
  assert.equal(rows[1].id, PLAIN)
  // 返回的是加分前的计数，读库时能看出它当时是几次
  assert.equal(Number(rows[0].recall_count), 8)
  assert.ok(rows[0].score > rows[1].score)
  assert.ok(Math.abs(rows[0].score - rows[1].score - 0.8) < 1e-9, '8 * 0.1 = 0.8')
})

test('每次 recall 都记账：计数 +1、last_recalled_at 从 NULL 写成时间', () => {
  const beforeA = readRow(FRESH_A)
  const beforeB = readRow(FRESH_B)
  assert.equal(Number(beforeA.recall_count), 0)
  assert.equal(Number(beforeB.recall_count), 0)
  assert.equal(beforeA.last_recalled_at, null, '还没被召回时不该有时间戳')
  assert.equal(beforeB.last_recalled_at, null)

  const t0 = Date.now()
  soul.recall({ ownerId: OWNER_BUMP, query: '鱼', limit: 5 })
  soul.recall({ ownerId: OWNER_BUMP, query: '鱼', limit: 5 })

  const afterA = readRow(FRESH_A)
  const afterB = readRow(FRESH_B)
  // 返回的每条都要记账，不是只记第一条
  assert.equal(Number(afterA.recall_count), 2)
  assert.equal(Number(afterB.recall_count), 2)
  assert.ok(Number(afterA.last_recalled_at) >= t0, '记账时间应该是这次召回的时候')
  assert.ok(Number(afterB.last_recalled_at) >= t0)
})

test('加强分封顶 1 分：召回 50 次也只加 1，不会盖过重要度', () => {
  const rows = soul.recall({ ownerId: OWNER_CAP, query: '阳台', limit: 5 })
  assert.equal(rows.length, 1)
  // 重要度 3（不衰减）+ min(10, 50) * 0.1 = 4
  assert.ok(Math.abs(rows[0].score - 4) < 1e-9, 'score 应该是 4，不是 3 + 5')
})

test('别的说话人召不到这些记忆', () => {
  assert.equal(soul.recall({ ownerId: 'user:p_nobody', query: '鱼' }).length, 0)
})
