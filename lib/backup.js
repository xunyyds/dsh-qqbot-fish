// 备份：把记忆库（soul.db）、角色卡、本地小配置复制进一个带时间戳的目录，
// 每次新开一份，只留最近 N 份。任何一步失败都走返回值，不往上抛。
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { BACKUP_DIR, BACKUP_KEEP, SOUL_DB, PERSONA_FILE, LOCAL_CONFIG_FILE } from './config.js'

/** 除记忆库之外要一起带走的文件：备份目录里的名字 → 源文件。 */
const EXTRA_FILES = [
  ['persona.json', PERSONA_FILE],
  ['qqbot-fish.json', LOCAL_CONFIG_FILE],
]

const errText = (e) => String((e && e.message) || e)

const isFile = (path) => {
  try { return statSync(path).isFile() } catch { return false }
}

/** 备份目录名：YYYYMMDD-HHmmss + 6 位随机 hex；同一秒里备份两次也不会互相覆盖。 */
function stampName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}

/** 只认自己生成的目录名：用户往备份目录里手放的东西，不归我们删。 */
const NAME_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/

/**
 * 用 SQLite 自己的 VACUUM INTO 复制一份一致性快照（WAL 里还没落盘的记录也能带上）。
 * 只读连接就够了：VACUUM INTO 只写目标文件，不动原库。返回是否成功。
 */
function snapshotDb(target) {
  let db = null
  try {
    db = new DatabaseSync(SOUL_DB, { readOnly: true })
    // INTO 后面是 SQL 字符串字面量，路径里的单引号要写成两个
    db.exec(`VACUUM INTO '${String(target).replaceAll("'", "''")}'`)
    return true
  } catch {
    return false
  } finally {
    try { if (db) db.close() } catch {}
  }
}

/** 保留份数：opts.keep || BACKUP_KEEP；非法值按 7 份，至少留 1 份（别把刚备的也删了）。 */
function normalizeKeep(keep) {
  const n = Math.floor(Number(keep || BACKUP_KEEP))
  return Number.isFinite(n) && n >= 1 ? n : 7
}

/** 按名字倒序留最近 keep 份，多出来的整个删掉；返回删了几份。 */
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
    } catch { /* 删不掉就留着，下次备份再试 */ }
  }
  return removed
}

/**
 * 备份一次。
 * opts.dir 换备份根目录，opts.keep 换保留份数（默认取配置）。
 * 文件不存在就跳过（第一次装还没角色卡也是正常情况）。
 * @param {{ dir?: string, keep?: number }} [opts]
 * @returns {{ ok: true, dir: string, files: string[], removed: number } | { ok: false, error: string }}
 */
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
      // 先试一致性快照；失败（库坏了 / 只读权限不够）退回整文件复制，缺点是要停写才干净
      if (!snapshotDb(dest)) copyFileSync(SOUL_DB, dest)
      files.push('soul.db')
    }
    for (const [name, src] of EXTRA_FILES) {
      if (!isFile(src)) continue
      copyFileSync(src, join(dir, name))
      files.push(name)
    }
  } catch (e) {
    // 半截的备份留着没用，删掉再报错
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
    return { ok: false, error: `复制备份文件失败：${errText(e)}` }
  }

  return { ok: true, dir, files, removed: prune(root, keep) }
}
