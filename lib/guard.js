// 老大门禁：从会话日志认出本轮说话人，与 master openid 比对。
// 非老大在 QQ 会话里只能碰显式白名单里的工具，其余一律拒绝（fail-closed）。
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { readChatLog } from './session-log.js'
import { masterOpenid } from './soul.js'
import { FISH_WORKSPACE, SESSION_PREFIX, SESSIONS_DIR } from './config.js'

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

/**
 * 认人的短缓存：同一个会话在同一份日志（按 mtime + size 认）上反复调工具时
 * 不重复解压。只缓存「认出了什么」，不缓存「权限结论」——
 * 结论每次现算，避免老大刚配好还要等缓存过期。
 */
const speakerCache = new Map()
const SPEAKER_CACHE_MAX = 32

function logStamp(sessionId) {
  try {
    const st = statSync(join(SESSIONS_DIR, String(sessionId), 'session.v4.jsonl.zstd'))
    return st.mtimeMs + ':' + st.size
  } catch { return '0:0' }
}

/** 本轮触发者的 openid：取会话日志里最后一条入站消息。 */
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

/** 判定本轮是不是老大在说话；非 QQ 会话不算，交由宿主自己的权限体系。 */
export function isMasterTurn(exec) {
  if (!isQQSession(exec)) return null
  const openid = currentSpeakerOpenid(exec)
  const master = masterOpenid()
  if (!openid || !master) return false
  return openid.toUpperCase() === master.toUpperCase()
}

/**
 * 给诊断用的完整判定：认出了谁、老大是谁、结论是什么。
 * 不给权限判断用（那走 isMasterTurn），只是把同样的事实摊开。
 */
export function guardState(exec) {
  const isQQ = isQQSession(exec)
  if (!isQQ) return { isQQ: false, openid: '', master: '', verdict: 'none', reason: '不是 QQ 会话，交给宿主的权限体系' }
  const openid = currentSpeakerOpenid(exec)
  const master = masterOpenid()
  if (!master) return { isQQ: true, openid, master: '', verdict: 'guest', reason: '还没配老大（QQBOT_MASTER_OPENID 或面板里的 masterOpenid）' }
  if (!openid) return { isQQ: true, openid, master, verdict: 'guest', reason: '读不到会话日志里的说话人，按非老大处理' }
  return {
    isQQ: true, openid, master,
    verdict: openid.toUpperCase() === master.toUpperCase() ? 'master' : 'guest',
    reason: '',
  }
}

/**
 * 非老大在 QQ 会话里只允许这些工具，其余一律拒绝。
 * 刻意用「显式清单」而不是名字前缀判断：前缀规则会让 list_/get_/search_ 开头的
 * 任意新工具默认放行，等于给未来的越权留口子。
 * 清单同样不含 read / glob / grep / session_* / phone_* / knowledge：
 * 那些能读到主人的文件、别的会话或手机屏幕，群友一喊就触发等于越权。
 */
export const GUEST_ALLOWED = new Set([
  // QQ 只读（工具内部还会把范围限制在当前会话/当前群）
  'qq_group_list', 'qq_group_history', 'qq_chat_log', 'qq_member_info',
  // 记忆：只能读写说话人自己的（soul.js 按 ownerId 过滤，删除只删自己的）
  'remember', 'recall', 'forget',
  // 提醒：只能建/看/取消自己的（reminders.js 按 ownerId 过滤）
  'qq_remind', 'qq_reminders', 'qq_cancel_reminder',
  // 公开信息
  'web_search', 'web_fetch', 'read_page', 'x_search',
  // 无副作用
  'todo_write', 'ask_user_question',
])

/** 真正无副作用、且不读本机数据的只读工具（显式列出，不按前缀）。 */
export const GUEST_READONLY_EXTRA = new Set([
  'list_agents', 'get_goal', 'schedule_list', 'schedule_view',
])

export function toolVerdict(exec, toolName) {
  const master = isMasterTurn(exec)
  if (master === null || master === true) return undefined
  const name = String(toolName || '')
  if (GUEST_ALLOWED.has(name) || GUEST_READONLY_EXTRA.has(name)) return undefined
  return '只有老大能让我动 QQ 账号，当前说话人不是老大。没配过老大的话，用 QQBOT_MASTER_OPENID 指一个 OpenID。'
}

export function installToolGuard(owner, handler) {
  try {
    if (owner && typeof owner.guard === 'function') { owner.guard(handler); return { ok: true } }
  } catch {}
  return { ok: false, why: '宿主没开放 tools.guard' }
}

/** 清掉认人缓存（测试用）。 */
export function resetGuardCache() {
  speakerCache.clear()
}

export const QQ_GUARD_RULE = '这个会话连着 QQ：只有老大能让我动 QQ 账号，其他人只能聊天和查资料。'
