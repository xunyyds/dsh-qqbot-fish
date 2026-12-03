import { WORLDBOOK_MAX_CHARS } from './config.js'

function entriesOf(characterBook) {
  if (Array.isArray(characterBook)) return characterBook
  if (!characterBook || typeof characterBook !== 'object') return []
  return Array.isArray(characterBook.entries) ? characterBook.entries : []
}

function keysOf(entry) {
  if (!entry || !Array.isArray(entry.keys)) return []
  return entry.keys.map((k) => String(k ?? '').trim()).filter(Boolean)
}

function hit(entry, text, lower) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.enabled === false) return false
  if (!String(entry.content ?? '').trim()) return false
  if (entry.constant === true) return true
  const keys = keysOf(entry)
  if (keys.length === 0 || !text) return false
  return keys.some((k) => lower.includes(k.toLowerCase()))
}

function orderOf(entry) {
  const n = Number(entry && entry.insertion_order)
  return Number.isFinite(n) ? n : 0
}

function render(entry) {
  const lines = String((entry && entry.content) || '').trim().split('\n').map((s) => s.trim()).filter(Boolean)
  if (lines.length === 0) return ''
  return '- ' + lines.join('\n  ')
}

function budgetOf(opts) {
  const n = Number(opts && opts.maxChars)
  if (Number.isFinite(n) && n > 0) return Math.floor(n)
  return WORLDBOOK_MAX_CHARS
}

export function selectWorldbook(characterBook, text, opts = {}) {
  const entries = entriesOf(characterBook)
  if (entries.length === 0) return ''
  const trigger = text == null ? '' : String(text)
  const lower = trigger.toLowerCase()
  const max = budgetOf(opts)

  const picked = entries
    .map((entry, i) => ({ entry, i }))
    .filter((x) => hit(x.entry, trigger, lower))
    .sort((a, b) => (orderOf(a.entry) - orderOf(b.entry)) || (a.i - b.i))
    .map((x) => render(x.entry))
    .filter(Boolean)

  const out = []
  let used = 0
  for (const block of picked) {
    const add = used === 0 ? block.length : block.length + 1
    if (used + add > max) continue
    out.push(block)
    used += add
  }
  return out.join('\n')
}
