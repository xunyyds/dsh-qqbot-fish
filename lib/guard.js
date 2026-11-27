// 老大门禁：这轮谁在说话，由官方插件的 turn-sender（共享内存）登记。
import { alog } from './stack.js'

const TS_PATHS = [
  (process.env.DSH_PROFILE_DIR || '/root/.dsh/profiles/web') + '/node_modules/@tencent-connect/dsh-qqbot/lib/features/turn-sender.js',
  '/root/.dsh/profiles/web/node_modules/@tencent-connect/dsh-qqbot/lib/features/turn-sender.js',
]

let tsMod = null
export function warmTurnSender() {
  void (async () => {
    for (const p of TS_PATHS) {
      try { tsMod = await import(p); return } catch {}
    }
    tsMod = false
    alog('dsh-qqbot-fish: 没找到官方插件的 turn-sender，门禁退回软规则')
  })()
}

export function readTurnSender(sessionId) {
  if (!tsMod || !sessionId) return null
  try { return tsMod.readTurnSender(String(sessionId)) } catch { return null }
}

export function sessionIdOf(exec) {
  const a = exec && exec.agent
  const s = a && a.session
  const h = s && s.header
  return (h && h.id) || (exec && exec.sessionId) || ''
}

/** 返回 { deny, reason }；没登记触发者的一律拒绝（fail-closed）。 */
export function ensureMasterGrant(exec) {
  const turn = readTurnSender(sessionIdOf(exec))
  if (turn && turn.isMaster === true) return { deny: false }
  if (turn) return { deny: true, reason: '这轮是 ' + String(turn.name || turn.userId || '别人') + ' 在说话，只有老大能动 QQ 账号。' }
  return { deny: true, reason: '没确认这轮是不是老大在说话，工具先不用。' }
}

let approvalMod = null
const policyDone = new WeakSet()

async function setSessionPolicy(session, policy) {
  if (!session || policyDone.has(session)) return
  try {
    if (!approvalMod) {
      for (const spec of ['@deepseek-ai/dsh-user-approval', '/opt/dsh/node_modules/@deepseek-ai/dsh-user-approval/lib/index.js']) {
        try { const m = await import(spec); if (m && m.setApprovalPolicy) { approvalMod = m; break } } catch {}
      }
    }
    if (approvalMod && approvalMod.setApprovalPolicy) {
      approvalMod.setApprovalPolicy(session, policy)
      policyDone.add(session)
    }
  } catch {}
}

export const relaxApproval = (session) => setSessionPolicy(session, 'never')
export const tightenApproval = (session) => setSessionPolicy(session, 'ask')

export function installToolGuard(owner, handler) {
  try {
    if (owner && typeof owner.guard === 'function') { owner.guard(handler); return { ok: true } }
  } catch {}
  return { ok: false, why: '宿主没开放 tools.guard' }
}

export const QQ_GUARD_RULE = '这个会话连着 QQ：只有老大最近发过消息时才能用工具；其他人说话就只用文字回。'
export const SAFE_TOOLS = new Set(['web_search', 'read_page', 'x_search', 'read_image', 'present', 'todo_write', 'ask_user_question', 'session_search', 'skill', 'qq_group_list', 'qq_group_history', 'qq_member_info'])
