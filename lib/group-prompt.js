// 每群额外设定：qqbot-groups.json 里按群 OpenID 配的提示词，只在群会话里注入。
// 纯函数为主（selectGroupPrompt / groupOpenidOf），方便单测；读盘只走 loadGroupPrompts。
import { GROUP_PROMPT_FILE } from './config.js'
import { readJsonCached } from './local-config.js'

/** 群会话 id 里的群开关段：qqbot:1906461805:group:<32 位 hex>。 */
const GROUP_SEG_RE = /:group:([0-9a-f]{32})(?![0-9a-f])/i

/** 键统一成大写再比：QQ 的 OpenID 是 hex，大小写只是书写习惯。 */
function normKey(v) {
  return String(v ?? '').trim().toUpperCase()
}

/**
 * 从配置里挑这个群的额外提示词。
 * @param {Record<string, string>} map 形如 { "<群OpenID>": "这个群的额外提示词" }
 * @param {string} groupOpenid 群 OpenID（大小写不敏感）
 * @returns {string} 去掉首尾空白后的提示词；没配、空值、参数坏掉都返回 ''
 */
export function selectGroupPrompt(map, groupOpenid) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return ''
  const want = normKey(groupOpenid)
  if (!want) return ''
  for (const key of Object.keys(map)) {
    if (normKey(key) !== want) continue
    const value = map[key]
    // 只认字符串：数字 / 对象这类坏值当没配，别把 JSON 片段当提示词塞进去
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text) return text
  }
  return ''
}

/**
 * 从会话 id 取群 OpenID。群会话形如 qqbot:1906461805:group:<32 位 hex>，
 * 私聊是 :c2c:，取不到就返回 ''。
 * @param {string} sessionId 会话 id
 * @returns {string} 32 位大写 hex；不是群会话或串不对返回 ''
 */
export function groupOpenidOf(sessionId) {
  if (sessionId == null) return ''
  const sid = String(sessionId)
  if (!sid) return ''
  const m = GROUP_SEG_RE.exec(sid)
  return m ? m[1].toUpperCase() : ''
}

/**
 * 读每群设定文件（按 mtime 缓存，改完存盘即生效，不用重启引擎）。
 * @returns {Record<string, string>} 文件不存在、读不出或不是对象时返回 {}
 */
export function loadGroupPrompts() {
  const raw = readJsonCached(GROUP_PROMPT_FILE)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw
}
