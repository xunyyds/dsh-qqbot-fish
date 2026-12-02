// 记忆隐私：私聊里记下的标 private，群里召回不带；衰减打分排序也在这测。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DIR = mkdtempSync(join(tmpdir(), 'fish-mem-'))
const DB = join(DIR, 'soul.db')
process.env.FISH_SOUL_DB = DB
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')

const db = new DatabaseSync(DB)
db.exec(`CREATE TABLE memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT, character_id TEXT, owner_id TEXT,
  channel TEXT, channel_id TEXT, kind TEXT, content TEXT, keywords TEXT,
  importance INTEGER, emotion INTEGER, source_session TEXT,
  created_at INTEGER, updated_at INTEGER, valid_to INTEGER, status TEXT,
  evidence TEXT, visibility TEXT
)`)
db.exec('CREATE TABLE vec (memory_id INTEGER)')
db.close()

const soul = await import('../lib/soul.js')
const OWNER = 'user:p_1'

test('私聊记忆存成 private，群聊存成 normal', () => {
  const a = soul.remember({ ownerId: OWNER, content: '我家猫叫团子', kind: 'fact', visibility: 'private' })
  const b = soul.remember({ ownerId: OWNER, content: '群里爱吃的白饭', kind: 'fact', visibility: 'normal' })
  assert.ok(a && a.id)
  assert.ok(b && b.id)
  const rows = new DatabaseSync(DB, { readOnly: true })
    .prepare('SELECT content, visibility FROM memory ORDER BY id').all()
  assert.deepEqual(rows.map((r) => r.visibility), ['private', 'normal'])
})

test('群里召回不带私聊记忆，私聊召回才带', () => {
  const inGroup = soul.recall({ ownerId: OWNER, query: '猫', excludePrivate: true })
  assert.equal(inGroup.length, 0)
  const inPrivate = soul.recall({ ownerId: OWNER, query: '猫' })
  assert.equal(inPrivate.length, 1)
  assert.equal(inPrivate[0].content, '我家猫叫团子')
})

test('召回按重要度×衰减排序，重要度高的排前面', () => {
  soul.remember({ ownerId: OWNER, content: '随口说的一句闲话', kind: 'fact', importance: 1 })
  soul.remember({ ownerId: OWNER, content: '答应过要办的事', kind: 'event', importance: 5 })
  const rows = soul.recall({ ownerId: OWNER, query: '的', limit: 5 })
  assert.ok(rows.length >= 2)
  assert.equal(rows[0].content, '答应过要办的事')
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].score >= rows[i].score)
})

test('别人的记忆查不到', () => {
  assert.equal(soul.recall({ ownerId: 'user:p_other', query: '猫' }).length, 0)
})
