// 老大门禁：从会话日志认出本轮说话人，与 soul.db 的 master openid 比对。
import { readChatLog } from './session-log.js'
import { masterOpenid } from './soul.js'
import { FISH_WORKSPACE, SESSION_PREFIX } from './config.js'

export function sessionIdOf(exec) {
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header
  return (h && h.id) || (exec && exec.sessionId) || ''
}

function cwdOf(exec) {
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header
  return (h && h.cwd) || ''
}

/** 是不是 QQ 会话：官方插件固定 cwd，或会话 id 以 qqbot- 前缀开头。 */
export function isQQSession(exec) {
  return cwdOf(exec) === FISH_WORKSPACE || String(sessionIdOf(exec)).startsWith(SESSION_PREFIX)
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

/**
 * 非老大在 QQ 会话里只允许这些工具，其余一律拒绝（认不出说话人也按非老大算，fail-closed）。
 * 刻意不含 read / glob / grep / session_* / phone_* / knowledge：
 * 那些能读到主人的文件、别的会话或手机屏幕，群友一喊就触发等于越权。
 */
const READONLY = new Set([
  // QQ 只读（工具内部还会把范围限制在当前会话/当前群）
  'qq_group_list', 'qq_group_history', 'qq_chat_log', 'qq_member_info',
  // 记忆：只能读写说话人自己的（soul.js 按 ownerId 过滤，删除只删自己的）
  'remember', 'recall', 'forget',
  // 公开信息
  'web_search', 'web_fetch', 'read_page', 'x_search',
  // 无副作用
  'todo_write', 'ask_user_question',
])

export function toolVerdict(exec, toolName) {
  const master = isMasterTurn(exec)
  if (master === null || master === true) return undefined
  if (READONLY.has(toolName)) return undefined
  if (String(toolName).startsWith('list_') || String(toolName).startsWith('get_') || String(toolName).startsWith('search_')) return undefined
  return '只有老大能让我动 QQ 账号，当前说话人不是老大。没配过老大的话，用 QQBOT_MASTER_OPENID 指一个 OpenID。'
}

export function installToolGuard(owner, handler) {
  try {
    if (owner && typeof owner.guard === 'function') { owner.guard(handler); return { ok: true } }
  } catch {}
  return { ok: false, why: '宿主没开放 tools.guard' }
}

export const QQ_GUARD_RULE = '这个会话连着 QQ：只有老大能让我动 QQ 账号，其他人只能聊天和查资料。'
