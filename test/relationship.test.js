// 关系感知：person 表里的阶段 / 互动次数 / 上次见面，以及防重复计数。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DIR = mkdtempSync(join(tmpdir(), 'fish-rel-'))
const DB = join(DIR, 'soul.db')
process.env.FISH_SOUL_DB = DB
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')

// 建一个和鱼魂同形的 person 表（只建本插件会用到的列）
const db = new DatabaseSync(DB)
db.exec(`CREATE TABLE person (
  canonical_id TEXT, qq_uin TEXT, display_name TEXT, aliases TEXT,
  relation_stage TEXT, interaction_count INTEGER,
  first_seen_at INTEGER, last_seen_at INTEGER, prev_seen_at INTEGER,
  stage_locked INTEGER, deleted_at INTEGER
)`)
const OPENID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
db.prepare(`INSERT INTO person VALUES ('p_1', ?, '老鱼', '[]', 'close', 17, 1000, ?, NULL, 0, NULL)`)
  .run(OPENID, Date.now() - 10 * 60 * 1000)
db.close()

const soul = await import('../lib/soul.js')
const { describeRelation } = await import('../lib/memory.js')

test('关系阶段翻成中文', () => {
  assert.equal(soul.personStageLabel({ relation_stage: 'close' }), '亲近')
  assert.equal(soul.personStageLabel({ relation_stage: 'close_friend' }), '很熟')
  assert.equal(soul.personStageLabel({ relation_stage: 'enemy' }), '不对付')
  assert.equal(soul.personStageLabel(null), '陌生人')
})

test('上一轮隔得久了算新的一次互动', () => {
  const row = soul.resolveSpeaker(OPENID, '老鱼')
  assert.equal(row.interaction_count, 18)
  const again = soul.resolveSpeaker(OPENID, '老鱼')
  assert.equal(again.interaction_count, 18) // 3 分钟内不重复计数
})

test('describeRelation 说清关系、次数和上次见面', () => {
  const now = Date.now()
  const text = describeRelation({ relation_stage: 'close', interaction_count: 17, last_seen_at: now - 86400000 }, now)
  assert.equal(text, '关系：亲近，聊过 17 次，上次 昨天')
  assert.equal(describeRelation({ relation_stage: 'stranger' }), '关系：陌生人')
  assert.equal(describeRelation(null), '')
})

test('没见过的 openid 会登记成陌生人', () => {
  const fresh = 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF'
  const row = soul.resolveSpeaker(fresh, '新朋友')
  assert.equal(row.relation_stage, 'stranger')
  assert.equal(row.display_name, '新朋友')
})
