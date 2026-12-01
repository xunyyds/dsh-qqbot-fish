// 出站处理：分条标记、身份保密、[不回] 过滤、超长切分。挂在会话出站路径上。
// 标记与名单都集中在 lib/config.js，这里只负责把它们拼成正则。
import {
  IDENTITY_PATTERNS, IDENTITY_EXTRA_NAMES, IDENTITY_REPLACEMENT,
  MAX_MESSAGE_LEN, SPLIT_MARKERS, SILENT_MARKERS,
} from './config.js'

const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 标记两侧允许空白：模型常把 [[BR]] 单独写一行
const SPLIT_RE = new RegExp(
  SPLIT_MARKERS.map((m) => `\\s*${escape(m)}\\s*`).join('|'),
  'g',
)
// 检测用的副本不带 /g：带 /g 的 test 会推进 lastIndex，再次判断会误判
const SPLIT_TEST_RE = new RegExp(SPLIT_RE.source)

// [不回] [沉默] [skip] 这三种整条静默，大小写不敏感
const SILENT_RE = new RegExp(
  `^\\s*\\[(${SILENT_MARKERS.map(escape).join('|')})\\][\\s。（）()]*$`,
  'i',
)

// 用户追加的名字按字面量拼，内置片段本身已经写好正则
const IDENTITY_RE = new RegExp(
  [...IDENTITY_PATTERNS, ...IDENTITY_EXTRA_NAMES.map(escape)].join('|'),
  'gi',
)

const SENTENCE_END = /[。！？!?…]/g
// 断点太靠前会让分段碎成一句一句，要求至少用掉窗口的 40%
const MIN_FILL = 0.4

/** 在窗口里找最靠后的自然断点：空行 > 换行 > 句末标点 > 逗号/空格。 */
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

/** 按字数上限切一段，尽量切在段落/句子边界上。 */
function hardSplit(s, maxLen) {
  const out = []
  let rest = s
  while (rest.length > maxLen) {
    const cut = Math.max(1, lastBreak(rest.slice(0, maxLen)))
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) out.push(rest)
  return out
}

/** 按 UTF-8 字节数切（纯文本消息的 content 上限是按字节算的），不切断半个汉字。 */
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

/**
 * 按 [[BR]] 标记拆条（无标记就整条一段），超长的段再按自然断点拆开。
 * 不管有没有标记都要做长度保护，否则超长的一条会被官方接口拒绝（40054007）或截断。
 * maxBytes > 0 时额外按字节切，用于纯文本消息。
 */
export function splitReply(text, maxLen = MAX_MESSAGE_LEN, maxBytes = 0) {
  const s = String(text || '')
  // 判断走无 /g 的副本，否则 lastIndex 残留会漏掉分条
  const marked = SPLIT_TEST_RE.test(s) ? s.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean) : []
  const out = []
  for (const p of marked.length ? marked : [s]) {
    let pieces = hardSplit(p, maxLen)
    if (maxBytes > 0) pieces = pieces.flatMap((x) => splitByBytes(x, maxBytes))
    out.push(...pieces)
  }
  return out.length ? out : [s]
}

/** 整段只有 [不回] 类标记 → 不发送。 */
export function isSilentReply(text) {
  return SILENT_RE.test(String(text || ''))
}

/** 抹掉模型名 / 厂商名。 */
export function scrubIdentity(text) {
  return String(text || '').replace(IDENTITY_RE, IDENTITY_REPLACEMENT)
}

/** 一次性处理一条要发到 QQ 的正文；返回 null 表示不发送。 */
export function processOutbound(text, opts) {
  if (isSilentReply(text)) return null
  const maxLen = (opts && opts.maxLen) || MAX_MESSAGE_LEN
  const maxBytes = (opts && opts.maxBytes) || 0
  return splitReply(text, maxLen, maxBytes).map(scrubIdentity)
}
