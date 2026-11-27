// 工具门禁：QQ 会话放行，权限交给官方插件自带的审批流。
import { alog, STACK_LOG } from './stack.js'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const QQ_CWD = '/root/.dsh/fish-soul/workspace'

function sessionIdOf(exec) {
  const a = exec && exec.agent
  const s = a && a.session
  const h = s && s.header
  return (h && h.id) || (exec && exec.sessionId) || ''
}

function cwdOf(exec) {
  const a = exec && exec.agent
  const s = a && a.session
  const h = s && s.header
  return (h && h.cwd) || ''
}

function isQQSession(exec) {
  return cwdOf(exec) === QQ_CWD || String(sessionIdOf(exec)).startsWith('qqbot-')
}

/** 返回 { deny, reason }：非 QQ 会话放行，QQ 会话交官方审批流。 */
export function ensureMasterGrant(exec) {
  if (isQQSession(exec)) return { deny: false, qq: true }
  return { deny: false, qq: false }
}

export { sessionIdOf, isQQSession }

export function installToolGuard(owner, handler) {
  try {
    if (owner && typeof owner.guard === 'function') { owner.guard(handler); return { ok: true } }
  } catch {}
  return { ok: false, why: '宿主没开放 tools.guard' }
}

export const QQ_GUARD_RULE = '这个会话连着 QQ：工具调用会经过审批；不确定的操作先问再用。'
export const SAFE_TOOLS = new Set(['web_search', 'read_page', 'x_search', 'read_image', 'present', 'todo_write', 'ask_user_question', 'session_search', 'skill', 'qq_group_list', 'qq_group_history', 'qq_member_info'])
