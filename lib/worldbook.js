// 世界书：角色卡的 character_book 按关键词命中，选几条拼进系统提示词。
// 纯函数，不读磁盘、不看会话，方便单测；预算来自 config 的 WORLDBOOK_MAX_CHARS。
import { WORLDBOOK_MAX_CHARS } from './config.js'

/** 取条目数组：容忍 { entries: [...] }、直接给数组、以及各种坏结构。 */
function entriesOf(characterBook) {
  if (Array.isArray(characterBook)) return characterBook
  if (!characterBook || typeof characterBook !== 'object') return []
  return Array.isArray(characterBook.entries) ? characterBook.entries : []
}

/** 关键词列表：keys 不是数组就当没关键词，空串也丢掉。 */
function keysOf(entry) {
  if (!entry || !Array.isArray(entry.keys)) return []
  return entry.keys.map((k) => String(k ?? '').trim()).filter(Boolean)
}

/** 这条要不要选：关掉的、没正文的都不要；constant 必出；其余任一关键词出现在文本里就出。 */
function hit(entry, text, lower) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.enabled === false) return false
  if (!String(entry.content ?? '').trim()) return false
  if (entry.constant === true) return true
  const keys = keysOf(entry)
  if (keys.length === 0 || !text) return false
  // 英文关键词忽略大小写，中文直接 includes（toLowerCase 对中文无影响）
  return keys.some((k) => lower.includes(k.toLowerCase()))
}

/** 排序用的插入顺序，缺失或非数字按 0 算。 */
function orderOf(entry) {
  const n = Number(entry && entry.insertion_order)
  return Number.isFinite(n) ? n : 0
}

/** 一条条目渲染成 markdown 列表项；多行正文缩进对齐，读起来不散。 */
function render(entry) {
  const lines = String((entry && entry.content) || '').trim().split('\n').map((s) => s.trim()).filter(Boolean)
  if (lines.length === 0) return ''
  return '- ' + lines.join('\n  ')
}

/** 预算：opts.maxChars 优先，没给或给坏了就用 config 的默认值。 */
function budgetOf(opts) {
  const n = Number(opts && opts.maxChars)
  if (Number.isFinite(n) && n > 0) return Math.floor(n)
  return WORLDBOOK_MAX_CHARS
}

/**
 * 按关键词从世界书里选条目，拼成一段 markdown 列表。
 * @param {object|Array} characterBook 角色卡的 character_book（{ entries: [...] }）
 * @param {string} text 触发文本（当前说话人 + 最近几句聊天）
 * @param {{ maxChars?: number }} [opts] 字数预算，默认 WORLDBOOK_MAX_CHARS
 * @returns {string} 命中的条目（按 insertion_order 升序），没命中返回 ''
 */
export function selectWorldbook(characterBook, text, opts = {}) {
  const entries = entriesOf(characterBook)
  if (entries.length === 0) return ''
  const trigger = text == null ? '' : String(text)
  const lower = trigger.toLowerCase()
  const max = budgetOf(opts)

  // 按 insertion_order 升序；相同（或拿不到顺序）时按原下标，保证稳定排序
  const picked = entries
    .map((entry, i) => ({ entry, i }))
    .filter((x) => hit(x.entry, trigger, lower))
    .sort((a, b) => (orderOf(a.entry) - orderOf(b.entry)) || (a.i - b.i))
    .map((x) => render(x.entry))
    .filter(Boolean)

  // 按顺序能塞多少塞多少，塞不下的跳过（后面更短的还有机会）
  const out = []
  let used = 0
  for (const block of picked) {
    const add = used === 0 ? block.length : block.length + 1 // +1 是换行
    if (used + add > max) continue
    out.push(block)
    used += add
  }
  return out.join('\n')
}
