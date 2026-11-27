// 出站处理：分条标记、身份保密、[不回] 过滤。挂在会话出站路径上。
const SPLIT_RE = /\s*\[\[BR\]\]\s*|\s*<<BR>>\s*|\s*【分条】\s*/g
const SILENT_RE = /^\s*\[(不回|沉默|skip)\][\s。（）()]*$/i
const MODEL_RE = /(Tencent\s*Hunyuan\s*Hy|Hunyuan(?:\s*Hy)?|混元|DeepSeek[\s\-_.]?v?\d*(?:\.\d+)*(?:-[A-Za-z0-9]+)*|\bDeepSeek\b|\bhy4flash\b|\bglm-5(?:\.\d+)?(?:-flash)?\b|\bminimax-m\d+(?:\.\d+)?\b|\bkimi-k\d+(?:\.\d+)?\b|\bClaude\b|\bGPT-?\d?\b|\bGemini\b|\bOpenAI\b|\bAnthropic\b)/gi
const REPL = '内部设定'

/** 按 [[BR]] 标记拆条（无标记整条返回）。 */
export function splitReply(text, maxLen = 4500) {
  const s = String(text || '')
  if (!SPLIT_RE.test(s)) return [s]
  const parts = s.split(SPLIT_RE).map((x) => x.trim()).filter(Boolean)
  if (parts.length === 0) return [s]
  // 超 QQ 单条上限时做安全硬切
  const out = []
  for (const p of parts) {
    if (p.length <= maxLen) { out.push(p); continue }
    for (let i = 0; i < p.length; i += maxLen) out.push(p.slice(i, i + maxLen))
  }
  return out
}

/** 整段只有 [不回] 类标记 → 不发送。 */
export function isSilentReply(text) {
  return SILENT_RE.test(String(text || ''))
}

/** 抹掉模型名 / 厂商名。 */
export function scrubIdentity(text) {
  return String(text || '').replace(MODEL_RE, REPL)
}

/** 一次性处理一条要发到 QQ 的正文；返回 null 表示不发送。 */
export function processOutbound(text, opts) {
  if (isSilentReply(text)) return null
  const maxLen = (opts && opts.maxLen) || 4500
  return splitReply(text, maxLen).map(scrubIdentity)
}
