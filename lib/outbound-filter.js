import { MAX_MESSAGE_LEN, SPLIT_MARKERS, SILENT_MARKERS } from './config.js'

const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const SPLIT_RE = new RegExp(
  SPLIT_MARKERS.map((m) => `\\s*${escape(m)}\\s*`).join('|'),
  'g',
)
const SPLIT_TEST_RE = new RegExp(SPLIT_RE.source)

const SILENT_RE = new RegExp(
  `^\\s*\\[(${SILENT_MARKERS.map(escape).join('|')})\\][\\s。（）()]*$`,
  'i',
)

const SENTENCE_END = /[。！？!?…]/g
const MIN_FILL = 0.4

function lastBreak(win) {
  const multi = win.lastIndexOf('\n\n')
  if (multi > win.length * MIN_FILL) return multi + 2
  const nl = win.lastIndexOf('\n')
  if (nl > win.length * MIN_FILL) return nl + 1
  SENTENCE_END.lastIndex = 0
  let idx = -1
  let m
  while ((m = SENTENCE_END.exec(win))) idx = m.index + m[0].length
  if (idx > win.length * MIN_FILL) return idx
  const soft = Math.max(win.lastIndexOf('，'), win.lastIndexOf('、'), win.lastIndexOf('；'), win.lastIndexOf(' '))
  if (soft > win.length * MIN_FILL) return soft + 1
  return win.length
}

function avoidCutInsideTag(win, cut) {
  if (cut <= 0) return cut
  const limit = Math.min(cut, win.length)
  const lt = win.lastIndexOf('<', limit - 1)
  if (lt === -1) return cut
  const gt = win.indexOf('>', lt)
  if (gt === -1 || gt >= limit) return lt > 0 ? lt : cut
  return cut
}

function hardSplit(s, maxLen) {
  const out = []
  let rest = s
  while (rest.length > maxLen) {
    const win = rest.slice(0, maxLen)
    const cut = Math.max(1, avoidCutInsideTag(win, lastBreak(win)))
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) out.push(rest)
  return out
}

function splitByBytes(s, maxBytes) {
  const buf = Buffer.from(s, 'utf8')
  if (buf.length <= maxBytes) return [s]
  const out = []
  let start = 0
  while (start < buf.length) {
    let end = Math.min(start + maxBytes, buf.length)
    while (end > start && end < buf.length && (buf[end] & 0xc0) === 0x80) end--
    out.push(buf.subarray(start, end).toString('utf8'))
    start = end
  }
  return out
}

export function splitReply(text, maxLen = MAX_MESSAGE_LEN, maxBytes = 0) {
  const s = String(text || '')
  const marked = SPLIT_TEST_RE.test(s) ? s.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean) : []
  const out = []
  for (const p of marked.length ? marked : [s]) {
    let pieces = hardSplit(p, maxLen)
    if (maxBytes > 0) pieces = pieces.flatMap((x) => splitByBytes(x, maxBytes))
    out.push(...pieces)
  }
  return out.length ? out : [s]
}

export function isSilentReply(text) {
  return SILENT_RE.test(String(text || ''))
}

export function processOutbound(text, opts) {
  if (isSilentReply(text)) return null
  const maxLen = (opts && opts.maxLen) || MAX_MESSAGE_LEN
  const maxBytes = (opts && opts.maxBytes) || 0
  return splitReply(text, maxLen, maxBytes)
}
