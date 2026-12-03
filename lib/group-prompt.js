import { GROUP_PROMPT_FILE } from './config.js'
import { readJsonCached } from './local-config.js'

const GROUP_SEG_RE = /:group:([0-9a-f]{32})(?![0-9a-f])/i

function normKey(v) {
  return String(v ?? '').trim().toUpperCase()
}

export function selectGroupPrompt(map, groupOpenid) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return ''
  const want = normKey(groupOpenid)
  if (!want) return ''
  for (const key of Object.keys(map)) {
    if (normKey(key) !== want) continue
    const value = map[key]
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text) return text
  }
  return ''
}

export function groupOpenidOf(sessionId) {
  if (sessionId == null) return ''
  const sid = String(sessionId)
  if (!sid) return ''
  const m = GROUP_SEG_RE.exec(sid)
  return m ? m[1].toUpperCase() : ''
}

export function loadGroupPrompts() {
  const raw = readJsonCached(GROUP_PROMPT_FILE)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw
}
