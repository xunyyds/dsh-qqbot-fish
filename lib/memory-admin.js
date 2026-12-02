// 记忆的导出与按人清空：群里的人会问「你记了我什么」「把我忘掉」。
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SOUL_DB, CHARACTER_ID, FISH_DATA_DIR } from './config.js'
import { alog } from './stack.js'

const now = () => Date.now()
const pad2 = (n) => String(n).padStart(2, '0')

/** 内部 ownerId 可能是 user:xxx，也可能是裸 canonical_id，统一成 user: 前缀。 */
export function normalizeOwner(ownerId) {
  const s = String(ownerId || '').trim()
  if (!s) return ''
  return s.startsWith('user:') ? s : 'user:' + s
}

/** 可读名字：user:master → 老大，user:p_xxx → p_xxx。 */
export function personLabel(ownerId) {
  const s = normalizeOwner(ownerId).replace(/^user:/, '')
  return s === 'master' ? '老大' : s
}

function open() {
  try { return new DatabaseSync(SOUL_DB, { readOnly: true }) } catch { return null }
}

function openWrite() {
  try { return new DatabaseSync(SOUL_DB) } catch { return null }
}

/** 该人全部 active 记忆；带前缀和不带前缀都能查。 */
export function memoryOf(ownerId, opts) {
  const d = open()
  const o = opts || {}
  const owner = normalizeOwner(ownerId)
  if (!d || !owner) return []
  const limit = Math.max(1, Math.min(500, Number(o.limit) || 200))
  const offset = Math.max(0, Number(o.offset) || 0)
  try {
    return d.prepare(`SELECT id, content, kind, importance, visibility, created_at, last_recalled_at
      FROM memory WHERE character_id = ? AND owner_id = ? AND status = 'active' AND valid_to IS NULL
      ORDER BY id DESC LIMIT ? OFFSET ?`).all(CHARACTER_ID, owner, limit, offset)
  } catch { return [] }
}

/** 一句人话，给指令和面板用。 */
export function summarizePerson(ownerId) {
  const rows = memoryOf(ownerId, { limit: 500 })
  if (!rows.length) return '还没有记忆'
  const latest = Number(rows[0].created_at) || 0
  const days = latest ? Math.floor((now() - latest) / 86400e3) : -1
  const when = days <= 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`
  return `记了 ${rows.length} 条，最近一条 ${when}`
}

function safeName(ownerId) {
  return String(ownerId || 'unknown').replace(/^user:/, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)
}

/** 导出某个人的记忆：md 给人看，json 给机器读。失败返回 null。 */
export function exportMemory(ownerId, opts) {
  const o = opts || {}
  const owner = normalizeOwner(ownerId)
  if (!owner) return null
  const rows = memoryOf(owner, { limit: o.limit || 1000 })
  if (!rows.length) return null
  const dir = String(o.dir || join(FISH_DATA_DIR, 'exports'))
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
  const format = o.format === 'json' ? 'json' : 'md'
  const file = join(dir, `memory-${safeName(owner)}-${stamp}.${format}`)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const body = format === 'json'
      ? JSON.stringify({ owner, exportedAt: now(), rows }, null, 2)
      : [
        `# ${personLabel(owner)} 的记忆`,
        '',
        `> 共 ${rows.length} 条 · 导出于 ${new Date().toLocaleString('zh-CN')}`,
        '',
        ...rows.map((r) => `- #${r.id} ${String(r.content || '')}`),
        '',
      ].join('\n')
    writeFileSync(file, body, { encoding: 'utf8', mode: 0o600 })
    return { file, count: rows.length }
  } catch (e) {
    alog('记忆导出失败：' + String((e && e.message) || e).slice(0, 80))
    return null
  }
}

/**
 * 软删某个人的全部记忆（status='archived'）。
 * 只软删不 DELETE：删错了还能捞回来，也让「他到底说过什么」有据可查。
 */
export function purgeMemory(ownerId, opts) {
  const o = opts || {}
  const owner = normalizeOwner(ownerId)
  if (!owner) return { archived: 0 }
  const d = openWrite()
  if (!d) return { archived: 0 }
  try {
    const count = Number((d.prepare("SELECT COUNT(*) AS n FROM memory WHERE character_id = ? AND owner_id = ? AND status = 'active'")
      .get(CHARACTER_ID, owner) || {}).n) || 0
    if (o.dryRun) return { archived: count, dryRun: true }
    const t = now()
    d.prepare("UPDATE memory SET status = 'archived', valid_to = ?, updated_at = ? WHERE character_id = ? AND owner_id = ? AND status = 'active'")
      .run(t, t, CHARACTER_ID, owner)
    return { archived: count }
  } catch (e) {
    alog('记忆清空失败：' + String((e && e.message) || e).slice(0, 80))
    return { archived: 0 }
  }
}
