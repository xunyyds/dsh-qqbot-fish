// 记忆与人设：原生模块，数据沿用 soul.db / persona.json，围绕官方 QQbot。
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  SOUL_DB, PERSONA_FILE, PERSONA_BACKUP, CHARACTER_ID, RECALL_LIMIT_MAX,
  MEMORY_ROW_MAX, MASTER_OPENID, RECALL_CANDIDATE_FACTOR,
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
  'creator_notes', 'character_version',
]

/** 卡片里属于 data 顶层的数组字段：读成字符串数组，写回时也按数组写。 */
const CARD_LIST_FIELDS = ['tags', 'alternate_greetings']

/** 任意值 → 去掉空白的字符串数组；不是数组就当空。 */
function asList(v) {
  if (!Array.isArray(v)) return []
  return v.map((x) => (x === null || x === undefined ? '' : String(x).trim())).filter(Boolean)
}

/** 写回数组字段：认数组，也容忍单个字符串（省得调用方写错就整个丢掉）。 */
function patchList(v) {
  if (Array.isArray(v)) return asList(v)
  const one = String(v === null || v === undefined ? '' : v).trim()
  return one ? [one] : []
}

/** data.extensions.depth_prompt 统一成 { prompt, depth }，坏数据按空处理。 */
function depthPromptOf(d) {
  const ext = d && typeof d === 'object' ? d.extensions : null
  const dp = ext && typeof ext === 'object' ? ext.depth_prompt : null
  if (!dp || typeof dp !== 'object') return { prompt: '', depth: 0 }
  const depth = Number(dp.depth)
  return { prompt: String(dp.prompt || '').trim(), depth: Number.isFinite(depth) ? depth : 0 }
}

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
  // 数组字段原样读：备用开场白只在没有 first_mes 时取第一条，标签不进提示词
  for (const k of CARD_LIST_FIELDS) out[k] = asList(d[k])
  // v2 卡把「深度提示」放在 data.extensions.depth_prompt，注入时追加在末尾
  out.depth_prompt = depthPromptOf(d)
  if (!out.name) out.name = '鱼'
  // 鱼魂卡里的三样扩展：看事情的方式、作息、不同心情下怎么说话
  out.perspective = Array.isArray(fish.perspective) ? fish.perspective.map(String).filter(Boolean) : []
  out.routine = String(fish.routine || '')
  out.moods = fish.moods && typeof fish.moods === 'object' ? fish.moods : {}
  // 世界书原样带出：命中哪条、占多少字数预算由注入方决定，这里不改也不裁剪
  out.characterBook = (d.character_book && typeof d.character_book === 'object') ? d.character_book : null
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

  // 数组字段：alternate_greetings / tags 传了就整体替换，没传保持原样
  for (const k of CARD_LIST_FIELDS) {
    const v = patch && patch[k]
    if (v !== undefined && v !== null) data[k] = patchList(v)
  }

  if (patch && patch.anchor !== undefined && patch.anchor !== null) {
    const ext = (data.extensions && typeof data.extensions === 'object') ? { ...data.extensions } : {}
    const fish = (ext.fish_soul && typeof ext.fish_soul === 'object') ? { ...ext.fish_soul } : {}
    fish.anchor = String(patch.anchor).trim()
    ext.fish_soul = fish
    data.extensions = ext
  }

  // 深度提示：允许传字符串（只改 prompt）或 { prompt, depth }，其余键原样保留
  if (patch && patch.depth_prompt !== undefined && patch.depth_prompt !== null) {
    const src = typeof patch.depth_prompt === 'string' ? { prompt: patch.depth_prompt } : patch.depth_prompt
    if (src && typeof src === 'object') {
      const ext = (data.extensions && typeof data.extensions === 'object') ? { ...data.extensions } : {}
      const prev = (ext.depth_prompt && typeof ext.depth_prompt === 'object') ? ext.depth_prompt : {}
      const next = { ...prev }
      if (src.prompt !== undefined && src.prompt !== null) next.prompt = String(src.prompt).trim()
      if (src.depth !== undefined && src.depth !== null && Number.isFinite(Number(src.depth))) next.depth = Number(src.depth)
      ext.depth_prompt = next
      data.extensions = ext
    }
  }

  const next = { ...raw, data }
  if (!next.spec) next.spec = 'chara_card_v2'
  if (!next.spec_version) next.spec_version = '2.0'

  mkdirSync(dirname(PERSONA_FILE), { recursive: true })
  try { copyFileSync(PERSONA_FILE, PERSONA_BACKUP) } catch { /* 首次写入时还没有旧卡 */ }
  writeFileSync(PERSONA_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8')
  return readPersona()
}

/**
 * 角色卡宏：{{char}} / {{Char}} / {{charName}} / {{name}} / {{persona}} → 卡片名字，
 * {{user}}（{{username}}）→ 当前说话人，{{time}} / {{date}} / {{weekday}} → 当前时刻。
 * 只扫一遍（replacer 回调）：名字里本身带 {{char}} 也不会被二次替换。
 */
const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const pad2 = (n) => String(n).padStart(2, '0')

/** 时间参数认 Date / 时间戳 / 可解析字符串；坏值退回当下，绝不 throw。 */
function toDate(v) {
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? new Date() : d
}

function fillMacros(text, charName, userName, now = new Date()) {
  if (typeof text !== 'string' || !text) return ''
  const who = String(userName == null ? '' : userName).trim() || '你'
  const name = String(charName == null ? '' : charName).trim() || '你'
  const d = toDate(now)
  const hhmm = pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  return text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, rawKey) => {
    const key = String(rawKey).toLowerCase()
    // char 的常见别名：不同角色卡作者写法不一样
    if (key === 'char' || key === 'charname' || key === 'name' || key === 'persona') return name
    if (key === 'user' || key === 'username') return who
    if (key === 'time') return hhmm
    if (key === 'date') return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
    if (key === 'weekday') return WEEKDAY_ZH[d.getDay()]
    return m // 不认识的宏原样留着，别吞掉用户的内容
  })
}

/**
 * 角色卡 → 系统提示词段落（只在 QQ 会话注入，见 memory.js）。
 * memory.js 之后用 personaFor(context) 走带说话人的版本；老调用方只传 now 也不受影响。
 * 卡片坏掉、字段缺失都只返回空串，不 throw 到调用方。
 */
export function personaStatic(now = new Date(), userName = '') {
  try {
    const p = readPersona()
    if (!p) return ''
    const parts = []
    if (p.anchor) parts.push(p.anchor)
    if (p.routine) parts.push(`现在是${timeLabel(toDate(now))}。你的作息：${p.routine}`)
    if (p.description) parts.push(`你是${p.name}。${p.description}`)
    if (p.system_prompt) parts.push(p.system_prompt)
    if (p.personality) parts.push(`性格：${p.personality}`)
    if (p.scenario) parts.push(`背景：${p.scenario}`)
    // 开场白只取一条：没有 first_mes 才用 alternate_greetings 的第一条，
    // 全塞进提示词会把上下文撑爆，而且多条开场白互相打架
    if (p.first_mes) parts.push(`初次见面语参考：${p.first_mes}`)
    else if (p.alternate_greetings && p.alternate_greetings.length) parts.push(`初次见面语参考：${p.alternate_greetings[0]}`)
    if (p.mes_example) parts.push(`对话风格示例：\n${p.mes_example}`)
    if (p.perspective && p.perspective.length) parts.push('你看事情的方式：\n' + p.perspective.map((x) => '- ' + x).join('\n'))
    const moods = Object.entries(p.moods || {})
    if (moods.length) parts.push('不同心情下怎么说话：\n' + moods.map(([k, v]) => `- ${k}：${v}`).join('\n'))
    if (p.post_history_instructions) parts.push(p.post_history_instructions)
    // 深度提示（data.extensions.depth_prompt）追加在最后：越靠后影响力越大，
    // 这里只取 prompt 一条，并注明它是深度提示，免得模型把它当成正文
    if (p.depth_prompt && p.depth_prompt.prompt) {
      parts.push(`深度提示（回答时按这个把握分寸）：\n${p.depth_prompt.prompt}`)
    }
    // 拼完整段再替换宏：散落在各字段里的 {{char}} / {{user}} 都能照顾到
    return fillMacros(parts.join('\n\n'), p.name, userName, now)
  } catch { return '' }
}

/** 名字过滤：openid、会话 id、群标题都不是说话人的名字。 */
function cleanSpeakerName(v) {
  if (typeof v !== 'string') return ''
  const s = v.trim()
  if (!s || s.length > 32) return ''
  if (/[\r\n]/.test(s)) return ''
  if (/^[0-9A-Fa-f]{32}$/.test(s)) return ''   // openid
  if (/^qqbot-/i.test(s)) return ''            // 会话 id
  if (/^QQ群/.test(s)) return ''               // 群标题
  return s
}

/**
 * 从上下文里尽力找当前说话人的名字：先看明确带名字的字段，再退到会话头。
 * 会话头里多半只有 id / 标题（昵称不可靠），所以认不准就返回空串，
 * 宁可让 {{user}} 渲染成「你」，也别把会话 id 当成群友名字。
 */
function speakerNameOf(context) {
  try {
    const c = (context && typeof context === 'object') ? context : {}
    const header = (c.agent && c.agent.session && c.agent.session.header) || {}
    const fields = [
      c.speakerName, c.userName, c.speaker, c.nickname,
      header.speakerName, header.userName, header.speaker, header.nickname, header.displayName,
    ]
    for (const v of fields) {
      const name = cleanSpeakerName(v)
      if (name) return name
    }
    return ''
  } catch { return '' }
}

/**
 * 只给「当前上下文」用的入口：把说话人名字一并接上，免得调用方忘了传
 * 导致 {{user}} 永远渲染成「你」。
 * 明确的 speakerName（工具入参、消息署名）优先，其次才从 context 里认；
 * 都没有就退回空串（fillMacros 会填「你」）。context.now 传 Date 可固定时间。
 */
export function personaFor(context, speakerName = '') {
  try {
    const c = (context && typeof context === 'object') ? context : {}
    const who = cleanSpeakerName(speakerName) || speakerNameOf(c)
    const now = c.now instanceof Date ? c.now : new Date()
    return personaStatic(now, who)
  } catch { return '' }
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

/** 召回的最低分：低于这个分数说明只是碰巧命中一个字，宁可不给也不要凑数。 */
const RECALL_MIN_SCORE = 0.3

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

/**
 * 分词：中文没有空格，整句当一个词会被 LIKE 判死（「我爱喝冰美式」永远匹配不到
 * 「她喜欢冰美式」）。这里对中文切 bigram，英文按词，最后保留单字兜底。
 * 结果用空格拼成一个可直接喂给 LIKE 的串。
 */
const CJK_CHAR = /[\u3400-\u9fff]/

export function tokenize(s) {
  const raw = String(s || '')
    .toLowerCase()
    .split(/[\s,，。！!？?、；;:：…~·\-—()（）\[\]【】"'“”‘’「」《》<>]+/)
    .filter(Boolean)
  const out = []
  const seen = new Set()
  const push = (t) => { if (t && !seen.has(t)) { seen.add(t); out.push(t) } }
  for (const w of raw) {
    if (CJK_CHAR.test(w)) {
      if (w.length <= 3) push(w)
      for (let i = 0; i + 2 <= w.length; i++) push(w.slice(i, i + 2))
    } else if (w.length > 1) push(w)
  }
  // 一点都没切出来（比如只输入了「猫」）就退回落单字，保证单字能查
  if (out.length === 0) for (const w of raw) if (w.length === 1) push(w)
  return out.slice(0, 24).join(' ')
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

/**
 * 老版本鱼魂建的 memory 表还没有 recall_count 列：探测一下，
 * 缺了就退化成「不加强」，别让整条召回因为少一列直接查不出东西。
 */
function hasRecallCount(d) {
  try {
    return d.prepare("SELECT name FROM pragma_table_info('memory')").all()
      .some((c) => String(c.name) === 'recall_count')
  } catch { return false }
}

/**
 * 召回记账：被想起来的记忆记一笔（次数 +1、时间戳），下次排序就能吃到强化分。
 * 整段 best-effort——库忙、只读、缺列都只丢这一笔账，不影响这次召回的返回。
 */
function bumpRecall(rows, now) {
  if (!rows.length) return
  const w = openWriteDb()
  if (!w) return
  try {
    const st = w.prepare('UPDATE memory SET recall_count = COALESCE(recall_count, 0) + 1, last_recalled_at = ? WHERE id = ?')
    for (const r of rows) st.run(now, r.id)
  } catch { /* 写不进去就算了，召回结果照常返回 */ }
}

/**
 * 关键词检索：先按 LIKE 粗筛，再按「重要度 × 时间衰减 + 召回强化」排序；
 * 群聊可以排除私聊标记的记忆。
 */
export function recall({ ownerId, query, limit = 5, excludePrivate }) {
  const d = openDb()
  if (!d || !ownerId) return []
  const words = tokenize(query)
  if (!words) return []
  const boost = hasRecallCount(d)
  const terms = words.split(' ').slice(0, 12)
  const clauses = terms.map(() => 'content LIKE ?').join(' OR ')
  const params = terms.map((w) => '%' + w + '%')
  try {
    // 多发 N 倍候选，排序后再截到 limit：强化分可能把原本靠后的记忆顶上来
    const factor = Math.max(1, Number(RECALL_CANDIDATE_FACTOR) || 4)
    const rows = d.prepare(`SELECT id, content, kind, importance, created_at${boost ? ', recall_count' : ''} FROM memory
      WHERE character_id = ? AND owner_id = ? AND status = 'active' AND valid_to IS NULL
        AND (${clauses})${excludePrivate ? " AND (visibility IS NULL OR visibility != 'private')" : ''}
      LIMIT ?`).all(CHARACTER, String(ownerId), ...params, Math.max(1, Math.min(RECALL_LIMIT_MAX, limit)) * factor)
    const now = Date.now()
    const picked = rows
      // 强化分按次封顶 1 分：常被想起来的稍微靠前，但不能盖过重要度
      .map((r) => ({ ...r, score: scoreMemory(r, now) + Math.min(10, Number(r.recall_count) || 0) * 0.1 }))
      // 命中词越多的越可能是真的相关：bigram 只碰到一个字的那种压下去
      .map((r) => ({ ...r, hits: terms.filter((w) => String(r.content).toLowerCase().includes(w)).length }))
      .filter((r) => r.hits > 0 && r.score >= RECALL_MIN_SCORE)
      .sort((a, b) => (b.hits - a.hits) || (b.score - a.score) || (b.importance - a.importance))
      .slice(0, Math.max(1, Math.min(RECALL_LIMIT_MAX, limit)))
    bumpRecall(picked, now)
    return picked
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
