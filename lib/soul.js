// 记忆与人设：原生模块，数据沿用 soul.db / persona.json，围绕官方 QQbot。
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, statSync } from 'node:fs'

const SOUL_DB = '/root/.dsh/fish-soul/soul.db'
const PERSONA_FILE = '/root/.dsh/fish-soul/persona.json'
const CHARACTER = 'feiyu'
const STAGE_LABEL = { stranger: '陌生人', acquaintance: '认识', familiar: '熟', close: '亲近', close_friend: '很熟', enemy: '不对付' }
const MEM_HINT = '（这些是长期记忆，自然提起就行，别像念档案）'

let db = null
let writeDb = null
let stamp = ''

function openDb() {
  try {
    const st = String(statSync(SOUL_DB).mtimeMs)
    if (db && stamp === st) return db
    db = new DatabaseSync(SOUL_DB, { readOnly: true })
    stamp = st
    return db
  } catch { return null }
}

function openWriteDb() {
  try {
    if (writeDb) return writeDb
    writeDb = new DatabaseSync(SOUL_DB)
    return writeDb
  } catch { return null }
}

// ── 人设 ──

export function readPersona() {
  try {
    const raw = JSON.parse(readFileSync(PERSONA_FILE, 'utf8'))
    const f = raw.data || raw.fields || {}
    return {
      name: String(f.name || '鱼'),
      description: String(f.description || ''),
      personality: String(f.personality || ''),
      scenario: String(f.scenario || ''),
      first_mes: String(f.first_mes || ''),
      mes_example: String(f.mes_example || ''),
      post_history_instructions: String(f.post_history_instructions || ''),
      anchor: String(f.anchor || ''),
      enabled: raw.enabled !== false,
    }
  } catch { return null }
}

export function personaStatic() {
  const p = readPersona()
  if (!p || !p.enabled) return ''
  const parts = []
  if (p.description) parts.push(`你是${p.name}。${p.description}`)
  if (p.personality) parts.push(`性格：${p.personality}`)
  if (p.scenario) parts.push(`背景：${p.scenario}`)
  if (p.first_mes) parts.push(`初次见面语参考：${p.first_mes}`)
  if (p.mes_example) parts.push(`对话风格示例：\n${p.mes_example}`)
  if (p.post_history_instructions) parts.push(p.post_history_instructions)
  return parts.join('\n\n')
}

// ── 说话人识别 ──

/**
 * 从会话日志行解析说话人，落到 person 表（按 openid/昵称）。
 * 官方插件的消息行格式：[昵称 (openid)] 正文。
 */
export function resolveSpeaker(openid, nickname) {
  const d = openDb()
  if (!d || !openid) return null
  try {
    let row = d.prepare('SELECT * FROM person WHERE qq_uin = ? AND deleted_at IS NULL').get(String(openid))
    if (!row) {
      const w = openWriteDb()
      if (!w) return row || null
      try {
        const r = w.prepare("INSERT INTO person (canonical_id, qq_uin, display_name, aliases, relation_stage, interaction_count, first_seen_at, last_seen_at, deleted_at) VALUES (?, ?, ?, '[]', 'stranger', 0, ?, ?, NULL)")
          .run('p_' + Math.random().toString(36).slice(2, 10), String(openid), String(nickname || ''), Date.now(), Date.now())
        row = d.prepare('SELECT * FROM person WHERE rowid = ?').get(Number(r.lastInsertRowid))
      } catch { /* 并发写入冲突时放弃登记，不影响本轮 */ }
    }
    return row
  } catch { return null }
}

// ── 记忆读写（与鱼魂同库，互不冲突） ──

export function remember({ ownerId, channel, channelId, content, kind, importance, emotion, sourceSession }) {
  const d = openDb()
  const w = openWriteDb()
  if (!d || !w || !ownerId || !content) return null
  const now = Date.now()
  try {
    const dup = d.prepare("SELECT id FROM memory WHERE character_id = ? AND owner_id = ? AND content = ? AND status = 'active' LIMIT 1")
      .get(CHARACTER, String(ownerId), String(content))
    if (dup) {
      w.prepare('UPDATE memory SET updated_at = MAX(updated_at, ?), importance = MAX(importance, ?) WHERE id = ?')
        .run(now, Math.max(1, Number(importance) || 1), dup.id)
      return { id: dup.id, deduped: true }
    }
    const r = w.prepare(`INSERT INTO memory (character_id, owner_id, channel, channel_id, kind, content, keywords, importance, emotion, source_session, created_at, updated_at, status, evidence, visibility)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 'normal')`)
      .run(CHARACTER, String(ownerId), String(channel || 'qq'), String(channelId || ''), ['fact','event','feeling'].includes(kind) ? kind : 'fact',
        String(content), tokenize(content), Math.max(1, Math.min(5, Number(importance) || 1)),
        Math.max(-2, Math.min(2, Number(emotion) || 0)), String(sourceSession || ''), now, now, '')
    return { id: Number(r.lastInsertRowid), deduped: false }
  } catch (e) { return null }
}

function tokenize(s) {
  return String(s).toLowerCase().split(/[\s,，。！!？?、；;:：]+/).filter((w) => w.length > 1).slice(0, 24).join(' ')
}

/** BM25-ish 关键词检索（复用鱼魂同库，不需要向量）。 */
export function recall({ ownerId, query, limit = 5, excludePrivate }) {
  const d = openDb()
  if (!d || !ownerId) return []
  const words = tokenize(query)
  if (!words) return []
  const clauses = words.split(' ').slice(0, 8).map(() => 'content LIKE ?').join(' OR ')
  const params = words.split(' ').slice(0, 8).map((w) => '%' + w + '%')
  try {
    const rows = d.prepare(`SELECT id, content, kind, importance, created_at FROM memory
      WHERE character_id = ? AND owner_id = ? AND status = 'active' AND valid_to IS NULL
        AND (${clauses})
      ORDER BY importance DESC, updated_at DESC LIMIT ?`).all(CHARACTER, String(ownerId), ...params, Math.max(1, Math.min(20, limit)))
    return rows
  } catch { return [] }
}

/** 关系阶段标签。 */
export function personStageLabel(personRow) {
  return STAGE_LABEL[personRow && personRow.relation_stage] || '陌生人'
}

/** 删除一条记忆：只能删自己的（master 可删任何人的）。 */
export function forgetMemory({ id, requesterOwnerId, isMaster }) {
  const d = openDb()
  const w = openWriteDb()
  if (!d || !w || !Number.isInteger(id)) return `没有找到记忆 #${id}。`
  try {
    const row = d.prepare("SELECT owner_id FROM memory WHERE id = ? AND status = 'active'").get(id)
    if (!row) return `没有找到记忆 #${id}。`
    if (!isMaster && row.owner_id !== requesterOwnerId) return `记忆 #${id} 不属于当前说话人，不能删除。`
    const now = Date.now()
    w.prepare("UPDATE memory SET status = 'archived', valid_to = ?, updated_at = ? WHERE id = ?").run(now, now, id)
    w.prepare('DELETE FROM vec WHERE memory_id = ?').run(id)
    return `已删除记忆 #${id}。`
  } catch (e) {
    return '删除失败（记忆库忙），稍后再试。'
  }
}

/** 老大在官方 bot 里的 openid（person 表 canonical_id='master'）。 */
export function masterOpenid() {
  const d = openDb()
  if (!d) return ''
  try {
    const row = d.prepare("SELECT qq_uin FROM person WHERE canonical_id = 'master' AND deleted_at IS NULL LIMIT 1").get()
    return row && row.qq_uin ? String(row.qq_uin) : ''
  } catch { return '' }
}
