// 老大门禁：从会话日志认出本轮说话人，与 soul.db 的 master openid 比对。
import { readChatLog } from './session-log.js'
import { masterOpenid } from './soul.js'

export function sessionIdOf(exec) {
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header
  return (h && h.id) || (exec && exec.sessionId) || ''
}

function cwdOf(exec) {
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header
  return (h && h.cwd) || ''
}

export function isQQSession(exec) {
  const cwd = cwdOf(exec)
  return cwd === '/root/.dsh/fish-soul/workspace' || String(sessionIdOf(exec)).startsWith('qqbot-')
}

/** 本轮触发者的 openid：取会话日志里最后一条入站消息。 */
function currentSpeakerOpenid(exec) {
  const sid = sessionIdOf(exec)
  if (!sid) return ''
  const rows = readChatLog(sid, 8)
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].openid) return rows[i].openid
  }
  return ''
}

/** 判定本轮是不是老大在说话；非 QQ 会话不算，交由宿主自己的权限体系。 */
export function isMasterTurn(exec) {
  if (!isQQSession(exec)) return null
  const openid = currentSpeakerOpenid(exec)
  const master = masterOpenid()
  if (!openid || !master) return false
  return openid.toUpperCase() === master.toUpperCase()
}

/** 非老大只能动的工具（只读）；其余一律拒绝。 */
const READONLY = new Set([
  'qq_group_list', 'qq_group_history', 'qq_chat_log', 'qq_member_info',
  'recall', 'read', 'glob', 'grep', 'read_image', 'present',
  'web_search', 'web_fetch', 'read_page', 'x_search',
  'knowledge', 'skill', 'todo_write', 'ask_user_question',
  'session_search', 'session_event_search', 'session_event_read',
  'mcp__phone__screen', 'mcp__phone__apps',
])

export function toolVerdict(exec, toolName) {
  const master = isMasterTurn(exec)
  if (master === null || master === true) return undefined
  if (READONLY.has(toolName)) return undefined
  if (String(toolName).startsWith('list_') || String(toolName).startsWith('get_') || String(toolName).startsWith('search_')) return undefined
  return '群里现在说话的不是老大，这个操作不给你用。'
}

export function installToolGuard(owner, handler) {
  try {
    if (owner && typeof owner.guard === 'function') { owner.guard(handler); return { ok: true } }
  } catch {}
  return { ok: false, why: '宿主没开放 tools.guard' }
}

export const QQ_GUARD_RULE = '这个会话连着 QQ：只有老大能让我动 QQ 账号，其他人只能聊天和查资料。'
export const SAFE_TOOLS = READONLY
