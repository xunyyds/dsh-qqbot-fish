// 记忆与人设：原生模块，数据沿用 soul.db / persona.json，围绕官方 QQbot。
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  SOUL_DB, PERSONA_FILE, PERSONA_BACKUP, CHARACTER_ID, RECALL_LIMIT_MAX,
  MEMORY_ROW_MAX, MASTER_OPENID,
} from './config.js'
import { readLocalConfig } from './local-config.js'

const CHARACTER = CHARACTER_ID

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

// ── 人设（character-card v2：字段都在 data 下，anchor 在 data.extensions.fish_soul） ──

/** 卡片里属于 data 顶层的文本字段。 */
const CARD_FIELDS = [
  'name', 'description', 'personality', 'scenario', 'system_prompt',
  'first_mes', 'mes_example', 'post_history_instructions',
]

function readCard() {
  try {
    const raw = JSON.parse(readFileSync(PERSONA_FILE, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch { return null }
}

/** 一天里的时段，用来把作息接上当前时间。 */
export function timeLabel(date = new Date()) {
  const h = date.getHours()
  if (h < 5) return '凌晨'
  if (h < 9) return '早上'
  if (h < 11) return '上午'
  if (h < 13) return '中午'
  if (h < 18) return '下午'
  if (h < 23) return '晚上'
  return '深夜'
}

function fishes(raw) {
  const ext = raw && raw.data && raw.data.extensions
  return (ext && ext.fish_soul && typeof ext.fish_soul === 'object') ? ext.fish_soul : {}
}

/**
 * 读角色卡（只读 data 与 extensions.fish_soul，其它键交给 writePersona 原样保留）。
 * 读不到或不是 v2 卡时返回 null，调用方按「没人设」处理。
 */
export function readPersona() {
  const raw = readCard()
  if (!raw || !raw.data || typeof raw.data !== 'object') return null
  const d = raw.data
  const fish = fishes(raw)
  const out = { name: '鱼', anchor: String(fish.anchor || ''), spec: String(raw.spec || '') }
  for (const k of CARD_FIELDS) out[k] = String(d[k] || '')
  if (!out.name) out.name = '鱼'
  // 鱼魂卡里的三样扩展：看事情的方式、作息、不同心情下怎么说话
  out.perspective = Array.isArray(fish.perspective) ? fish.perspective.map(String).filter(Boolean) : []
  out.routine = String(fish.routine || '')
  out.moods = fish.moods && typeof fish.moods === 'object' ? fish.moods : {}
  return out
}

/** 角色卡是否真的有人设内容（空卡不注入，面板也显示未启用）。 */
export function personaReady() {
  const p = readPersona()
  return !!(p && (p.description || p.personality || p.anchor))
}

/**
 * 写角色卡：保持 character-card v2 结构，只改传入的字段，其它键（含 character_book、
 * 未认识的扩展）原样保留；写前备份 .bak，避免把用户的卡写坏。
 * patch 里的 anchor 落到 data.extensions.fish_soul.anchor。
 */
export function writePersona(patch) {
  const raw = readCard() || { spec: 'chara_card_v2', spec_version: '2.0', data: {} }
  const src = (raw.data && typeof raw.data === 'object') ? raw.data : {}
  const data = { ...src }

  for (const k of CARD_FIELDS) {
    const v = patch && patch[k]
    if (v !== undefined && v !== null) data[k] = String(v).trim()
  }

  if (patch && patch.anchor !== undefined && patch.anchor !== null) {
    const ext = (data.extensions && typeof data.extensions === 'object') ? { ...data.extensions } : {}
    const fish = (ext.fish_soul && typeof ext.fish_soul === 'object') ? { ...ext.fish_soul } : {}
    fish.anchor = String(patch.anchor).trim()
    ext.fish_soul = fish
    data.extensions = ext
  }

  const next = { ...raw, data }
  if (!next.spec) next.spec = 'chara_card_v2'
  if (!next.spec_version) next.spec_version = '2.0'

  mkdirSync(dirname(PERSONA_FILE), { recursive: true })
  try { copyFileSync(PERSONA_FILE, PERSONA_BACKUP) } catch { /* 首次写入时还没有旧卡 */ }
  writeFileSync(PERSONA_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8')
  return readPersona()
}

/** 角色卡 → 系统提示词段落（只在 QQ 会话注入，见 memory.js）。 */
export function personaStatic(now = new Date()) {
  const p = readPersona()
  if (!p) return ''
  const parts = []
  if (p.anchor) parts.push(p.anchor)
  if (p.routine) parts.push(`现在是${timeLabel(now)}。你的作息：${p.routine}`)
  if (p.description) parts.push(`你是${p.name}。${p.description}`)
  if (p.system_prompt) parts.push(p.system_prompt)
  if (p.personality) parts.push(`性格：${p.personality}`)
  if (p.scenario) parts.push(`背景：${p.scenario}`)
  if (p.first_mes) parts.push(`初次见面语参考：${p.first_mes}`)
  if (p.mes_example) parts.push(`对话风格示例：\n${p.mes_example}`)
  if (p.perspective && p.perspective.length) parts.push('你看事情的方式：\n' + p.perspective.map((x) => '- ' + x).join('\n'))
  const moods = Object.entries(p.moods || {})
  if (moods.length) parts.push('不同心情下怎么说话：\n' + moods.map(([k, v]) => `- ${k}：${v}`).join('\n'))
  if (p.post_history_instructions) parts.push(p.post_history_instructions)
  return parts.join('\n\n')
}

// ── 关系 ──

/** 关系阶段 → 中文。person.relation_stage 由鱼魂的演进规则写，这里只读。 */
export const STAGE_LABEL = {
  stranger: '陌生人', acquaintance: '认识', familiar: '熟',
  close: '亲近', close_friend: '很熟', enemy: '不对付',
}

export function personStageLabel(row) {
  return STAGE_LABEL[row && row.relation_stage] || '陌生人'
}

// 同一轮里每调一次工具都会认一次说话人，互动次数不能跟着工具数涨
const TOUCH_DEBOUNCE_MS = 3 * 60 * 1000

/** 记一次「这个人又来了」：last_seen_at 往前挪，3 分钟内重复调用不重复计数。 */
function touchPerson(row) {
  const now = Date.now()
  const last = Number(row.last_seen_at) || 0
  if (now - last < TOUCH_DEBOUNCE_MS) return row
  const w = openWriteDb()
  if (!w) return row
  try {
    w.prepare('UPDATE person SET interaction_count = interaction_count + 1, prev_seen_at = last_seen_at, last_seen_at = ? WHERE qq_uin = ? AND deleted_at IS NULL')
      .run(now, String(row.qq_uin))
    const fresh = openDb()?.prepare('SELECT * FROM person WHERE qq_uin = ? AND deleted_at IS NULL').get(String(row.qq_uin))
    return fresh || row
  } catch { return row }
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
    return row ? touchPerson(row) : null
  } catch { return null }
}

// ── 记忆读写（与鱼魂同库，互不冲突） ──

export function remember({ ownerId, channel, channelId, content, kind, importance, emotion, sourceSession, visibility }) {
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
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`)
      .run(CHARACTER, String(ownerId), String(channel || 'qq'), String(channelId || ''), ['fact','event','feeling'].includes(kind) ? kind : 'fact',
        String(content), tokenize(content), Math.max(1, Math.min(5, Number(importance) || 1)),
        Math.max(-2, Math.min(2, Number(emotion) || 0)), String(sourceSession || ''), now, now, '',
        visibility === 'private' ? 'private' : 'normal')
    return { id: Number(r.lastInsertRowid), deduped: false }
  } catch (e) { return null }
}

function tokenize(s) {
  const raw = String(s).toLowerCase().split(/[\s,，。！!？?、；;:：]+/).filter(Boolean)
  // 中文单字查询（「猫」「鱼」）也要能检索：没有长词时退回落单字
  const words = raw.filter((w) => w.length > 1)
  const picked = words.length ? words : raw.filter((w) => w.length === 1)
  return picked.slice(0, 24).join(' ')
}

/**
 * 记忆打分：重要度高（>=3）的不衰减，其余按 30 天半衰。
 * 这样老的低重要度闲聊会慢慢沉下去，但「答应过的事」一直在。
 */
export function scoreMemory(row, now = Date.now()) {
  const importance = Math.max(1, Math.min(5, Number(row.importance) || 1))
  const ageDays = Math.max(0, (now - Number(row.created_at || now)) / 86400000)
  const decay = importance >= 3 ? 1 : Math.pow(0.5, ageDays / 30)
  return importance * decay
}

/** 关键词检索：先按 LIKE 粗筛，再按「重要度 × 时间衰减」排序；群聊可以排除私聊标记的记忆。 */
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
        AND (${clauses})${excludePrivate ? " AND (visibility IS NULL OR visibility != 'private')" : ''}
      LIMIT ?`).all(CHARACTER, String(ownerId), ...params, Math.max(1, Math.min(RECALL_LIMIT_MAX, limit)) * 4)
    const now = Date.now()
    return rows
      .map((r) => ({ ...r, score: scoreMemory(r, now) }))
      .sort((a, b) => b.score - a.score || (b.importance - a.importance))
      .slice(0, Math.max(1, Math.min(RECALL_LIMIT_MAX, limit)))
  } catch { return [] }
}

/**
 * 记忆库概览（面板用）：人数、条数、最近一条原文、按人分组的前几条。
 * 只读；返回原始数字与原文，显示格式交给 data.js。
 */
export function memoryStats() {
  const d = openDb()
  if (!d) return null
  try {
    const one = (sql) => d.prepare(sql).get()
    const people = one("SELECT COUNT(DISTINCT owner_id) AS n FROM memory WHERE status = 'active'")
    const total = one("SELECT COUNT(*) AS n FROM memory WHERE status = 'active'")
    const latest = one("SELECT content FROM memory WHERE status = 'active' ORDER BY id DESC LIMIT 1")
    const rows = d.prepare(`SELECT owner_id, COUNT(*) AS n FROM memory WHERE status = 'active'
      GROUP BY owner_id ORDER BY n DESC LIMIT ?`).all(MEMORY_ROW_MAX)
    return {
      peopleCount: Number(people && people.n) || 0,
      totalCount: Number(total && total.n) || 0,
      latestText: latest ? String(latest.content) : '',
      rows: rows.map((r) => ({ owner: String(r.owner_id), count: Number(r.n) || 0 })),
    }
  } catch { return null }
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

/**
 * 老大在官方 bot 里的 openid，按优先级取：
 * 1. 环境变量 QQBOT_MASTER_OPENID
 * 2. 数据目录里的 qqbot-fish.json 的 masterOpenid（改完存盘即生效）
 * 3. soul.db 的 person 表（canonical_id='master'）
 * 统一大写返回，调用方比较时也转大写。
 */
export function masterOpenid() {
  if (MASTER_OPENID) return MASTER_OPENID
  const fromFile = String(readLocalConfig().masterOpenid || '').trim().toUpperCase()
  if (fromFile) return fromFile
  const d = openDb()
  if (!d) return ''
  try {
    const row = d.prepare("SELECT qq_uin FROM person WHERE canonical_id = 'master' AND deleted_at IS NULL LIMIT 1").get()
    return row && row.qq_uin ? String(row.qq_uin).toUpperCase() : ''
  } catch { return '' }
}
