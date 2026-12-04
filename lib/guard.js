import { readChatLog, sessionLogStamp } from './session-log.js'
import { masterOpenid } from './soul.js'
import { FISH_WORKSPACE, SESSION_PREFIX } from './config.js'
import * as copy from './copy.js'

export function sessionIdOf(exec) {
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header
  return (h && h.id) || (exec && exec.sessionId) || ''
}

function cwdOf(exec) {
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header
  return (h && h.cwd) || ''
}

export function isQQSession(exec) {
  return cwdOf(exec) === FISH_WORKSPACE || String(sessionIdOf(exec)).startsWith(SESSION_PREFIX)
}

const speakerCache = new Map()
const SPEAKER_CACHE_MAX = 32

const logStamp = (sessionId) => sessionLogStamp(sessionId)

function currentSpeakerOpenid(exec) {
  const sid = sessionIdOf(exec)
  if (!sid) return ''
  const stamp = logStamp(sid)
  const hit = speakerCache.get(sid)
  if (hit && hit.stamp === stamp) return hit.openid
  const rows = readChatLog(sid, 8)
  let openid = ''
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].openid) { openid = rows[i].openid; break }
  }
  speakerCache.set(sid, { stamp, openid })
  if (speakerCache.size > SPEAKER_CACHE_MAX) speakerCache.delete(speakerCache.keys().next().value)
  return openid
}

export function isMasterTurn(exec) {
  if (!isQQSession(exec)) return null
  const openid = currentSpeakerOpenid(exec)
  const master = masterOpenid()
  if (!openid || !master) return false
  return openid.toUpperCase() === master.toUpperCase()
}

export function guardState(exec) {
  const isQQ = isQQSession(exec)
  if (!isQQ) return { isQQ: false, openid: '', master: '', verdict: 'none', reason: '不是 QQ 会话，交给宿主的权限体系' }
  const openid = currentSpeakerOpenid(exec)
  const master = masterOpenid()
  if (!master) return { isQQ: true, openid, master: '', verdict: 'guest', reason: '还没有配置管理员' }
  if (!openid) return { isQQ: true, openid, master, verdict: 'guest', reason: '读不到会话日志里的说话人，按普通用户处理' }
  return {
    isQQ: true, openid, master,
    verdict: openid.toUpperCase() === master.toUpperCase() ? 'master' : 'guest',
    reason: '',
  }
}

export const GUEST_ALLOWED = new Set([
  'qq_group_list', 'qq_group_history', 'qq_chat_log', 'qq_member_info',
  'remember', 'recall', 'forget',
  'qq_remind', 'qq_reminders', 'qq_cancel_reminder',
  'web_search', 'web_fetch', 'read_page', 'x_search',
  'todo_write', 'ask_user_question',
])

export const GUEST_READONLY_EXTRA = new Set([
  'list_agents', 'get_goal', 'schedule_list', 'schedule_view',
])

export function toolVerdict(exec, toolName) {
  const master = isMasterTurn(exec)
  if (master === null || master === true) return undefined
  const name = String(toolName || '')
  if (GUEST_ALLOWED.has(name) || GUEST_READONLY_EXTRA.has(name)) return undefined
  return '无权限。该操作仅管理员可用。'
}

export function installToolGuard(owner, handler) {
  try {
    if (owner && typeof owner.guard === 'function') { owner.guard(handler); return { ok: true } }
  } catch {}
  return { ok: false, why: '宿主没开放 tools.guard' }
}

export function resetGuardCache() {
  speakerCache.clear()
}

export const QQ_GUARD_RULE = copy.QQ_GUARD_RULE
