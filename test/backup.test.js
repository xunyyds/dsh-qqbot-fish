// 备份：临时目录 + 临时 soul.db / persona.json，验证快照、按名保留份数与返回结构。
// config.js 在 import 时读 env，所以路径要先设好再 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DIR = mkdtempSync(join(tmpdir(), 'fish-backup-'))
const DB = join(DIR, 'soul.db')
const CARD = join(DIR, 'persona.json')
const LOCAL = join(DIR, 'qqbot-fish.json')
const BACKUP_ROOT = join(DIR, 'backups')

process.env.FISH_SOUL_DB = DB
process.env.FISH_PERSONA_FILE = CARD
process.env.QQBOT_FISH_CONFIG = LOCAL
process.env.QQBOT_BACKUP_DIR = BACKUP_ROOT
process.env.QQBOT_BACKUP_KEEP = '3'

// 造一个带 memory 表、塞了一行的小库
const seed = new DatabaseSync(DB)
seed.exec(`CREATE TABLE memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT, character_id TEXT, content TEXT
)`)
seed.exec("INSERT INTO memory (character_id, content) VALUES ('feiyu', '我家猫叫团子')")
seed.close()

const { createBackup } = await import('../lib/backup.js')

/** 备份根目录下现有的份数（只数目录）。 */
const listDirs = (root) => readdirSync(root, { withFileTypes: true })
  .filter((ent) => ent.isDirectory())
  .map((ent) => ent.name)

test('备份出目录，soul.db 是能打开、表还在的快照', () => {
  const r = createBackup()
  assert.equal(r.ok, true)
  assert.equal(typeof r.dir, 'string')
  assert.ok(Array.isArray(r.files))
  assert.ok(r.files.every((name) => typeof name === 'string'))
  assert.equal(typeof r.removed, 'number')
  assert.ok(existsSync(r.dir))
  // 目录名：YYYYMMDD-HHmmss + 6 位随机后缀，落在配置的备份根目录下
  assert.match(basename(r.dir), /^\d{8}-\d{6}-[0-9a-f]{6}$/)
  assert.ok(r.dir.startsWith(BACKUP_ROOT), r.dir)
  assert.ok(r.files.includes('soul.db'))

  const snap = new DatabaseSync(join(r.dir, 'soul.db'), { readOnly: true })
  const tables = snap.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory'").all()
  assert.equal(tables.length, 1)
  const rows = snap.prepare('SELECT content FROM memory ORDER BY id').all()
  snap.close()
  assert.deepEqual(rows.map((row) => row.content), ['我家猫叫团子'])
})

test('persona.json 存在时被原样复制', () => {
  const card = { spec: 'chara_card_v2', data: { name: '菲羽', description: '会做饭的鱼' } }
  writeFileSync(CARD, JSON.stringify(card, null, 2))
  const r = createBackup()
  assert.equal(r.ok, true)
  assert.ok(r.files.includes('persona.json'))
  assert.deepEqual(JSON.parse(readFileSync(join(r.dir, 'persona.json'), 'utf8')), card)
})

test('persona.json / qqbot-fish.json 不在时跳过，不算失败', () => {
  rmSync(CARD, { force: true })
  rmSync(LOCAL, { force: true })
  const r = createBackup()
  assert.equal(r.ok, true)
  assert.deepEqual(r.files, ['soul.db'])
})

test('keep=2 时只留最近 2 份，最旧的整个删掉', () => {
  const root = join(DIR, 'keep')
  mkdirSync(join(root, '20200101-000000-aaaaaa'), { recursive: true })
  mkdirSync(join(root, '20200102-000000-bbbbbb'), { recursive: true })
  writeFileSync(join(root, '20200102-000000-bbbbbb', 'soul.db'), '旧备份')

  const r = createBackup({ dir: root, keep: 2 })
  assert.equal(r.ok, true)
  assert.equal(r.removed, 1)
  const left = listDirs(root).sort()
  assert.equal(left.length, 2)
  assert.ok(!left.includes('20200101-000000-aaaaaa'))
  assert.ok(left.includes('20200102-000000-bbbbbb'))
  assert.ok(left.includes(basename(r.dir)))
})

test('默认保留份数取 QQBOT_BACKUP_KEEP', () => {
  const root = join(DIR, 'envkeep')
  for (const name of ['20200101-000000-aaaaaa', '20200102-000000-bbbbbb', '20200103-000000-cccccc']) {
    mkdirSync(join(root, name), { recursive: true })
  }
  const r = createBackup({ dir: root }) // 没传 keep，env 里是 3：4 份留 3 份，删最旧那份
  assert.equal(r.ok, true)
  assert.equal(r.removed, 1)
  const left = listDirs(root).sort()
  assert.equal(left.length, 3)
  assert.ok(!left.includes('20200101-000000-aaaaaa'))
  assert.ok(left.includes('20200102-000000-bbbbbb'))
  assert.ok(left.includes(basename(r.dir)))
})

test('备份根目录建不出来时返回错误对象，不抛异常', () => {
  const notDir = join(DIR, 'not-a-dir')
  writeFileSync(notDir, 'x')
  let r = null
  assert.doesNotThrow(() => { r = createBackup({ dir: notDir }) })
  assert.equal(r.ok, false)
  assert.equal(typeof r.error, 'string')
  assert.ok(r.error.length > 0)
})
