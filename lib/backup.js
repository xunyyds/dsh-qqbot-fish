import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { BACKUP_DIR, BACKUP_KEEP, SOUL_DB, PERSONA_FILE, LOCAL_CONFIG_FILE } from './config.js'

const EXTRA_FILES = [
  ['persona.json', PERSONA_FILE],
  ['qqbot-fish.json', LOCAL_CONFIG_FILE],
]

const errText = (e) => String((e && e.message) || e)

const isFile = (path) => {
  try { return statSync(path).isFile() } catch { return false }
}

function stampName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}

const NAME_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/

function snapshotDb(target) {
  let db = null
  try {
    db = new DatabaseSync(SOUL_DB, { readOnly: true })
    db.exec(`VACUUM INTO '${String(target).replaceAll("'", "''")}'`)
    return true
  } catch {
    return false
  } finally {
    try { if (db) db.close() } catch {}
  }
}

function normalizeKeep(keep) {
  const n = Math.floor(Number(keep || BACKUP_KEEP))
  return Number.isFinite(n) && n >= 1 ? n : 7
}

function prune(root, keep) {
  let names = []
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && NAME_RE.test(ent.name))
      .map((ent) => ent.name)
      .sort()
      .reverse()
  } catch { return 0 }
  let removed = 0
  for (const name of names.slice(keep)) {
    try {
      rmSync(join(root, name), { recursive: true, force: true })
      removed += 1
    } catch {}
  }
  return removed
}

export function createBackup(opts = {}) {
  const root = String(opts.dir || BACKUP_DIR)
  const keep = normalizeKeep(opts.keep)
  const dir = join(root, stampName())
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    return { ok: false, error: `建不了备份目录：${errText(e)}` }
  }

  const files = []
  try {
    if (isFile(SOUL_DB)) {
      const dest = join(dir, 'soul.db')
      if (!snapshotDb(dest)) copyFileSync(SOUL_DB, dest)
      files.push('soul.db')
    }
    for (const [name, src] of EXTRA_FILES) {
      if (!isFile(src)) continue
      copyFileSync(src, join(dir, name))
      files.push(name)
    }
  } catch (e) {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
    return { ok: false, error: `复制备份文件失败：${errText(e)}` }
  }

  return { ok: true, dir, files, removed: prune(root, keep) }
}
