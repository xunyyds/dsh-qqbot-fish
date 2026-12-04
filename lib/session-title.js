import { FISH_WORKSPACE, SESSION_PREFIX, PREFS_FILE, GROUP_TITLE_PREFIX } from './config.js'
import { readJsonCached } from './local-config.js'
import { readChatLog } from './session-log.js'
import { alog } from './stack.js'

export const TITLE_GROUP_PREFIX = GROUP_TITLE_PREFIX
export const TITLE_PRIVATE_PREFIX = '私聊'

const TITLE_MAX_LEN = 40
const GROUP_NAME_OK_MS = 10 * 60 * 1000
const GROUP_NAME_FAIL_MS = 60 * 1000

export function titleFor(scope, name, openid) {
  const oid = String(openid || '').toUpperCase()
  const raw = scope === 'c2c'
    ? TITLE_PRIVATE_PREFIX + (name || ('用户' + oid.slice(-6)))
    : TITLE_GROUP_PREFIX + (name || ('群' + oid.slice(-6)))
  return raw.replace(/[\r\n]+/g, '').slice(0, TITLE_MAX_LEN)
}

export function titleCompliant(title, scope) {
  const prefix = scope === 'c2c' ? TITLE_PRIVATE_PREFIX : TITLE_GROUP_PREFIX
  const t = String(title || '')
  return t.startsWith(prefix) && t.length > prefix.length
}

export function isFishSession(session) {
  if (!session) return false
  if (session.header && session.header.cwd === FISH_WORKSPACE) return true
  return String(session.id || '').startsWith(SESSION_PREFIX)
}

export function bindingOf(sessionId) {
  const sid = String(sessionId || '')
  const prefs = readJsonCached(PREFS_FILE)
  const ids = prefs && typeof prefs.sessionIds === 'object' && prefs.sessionIds ? prefs.sessionIds : {}
  for (const [key, value] of Object.entries(ids)) {
    if (String(value) !== sid) continue
    const m = /^qqbot:[^:]+:(group|c2c):([0-9a-fA-F]{32})$/.exec(String(key))
    if (m) return { scope: m[1], openid: m[2].toUpperCase() }
  }
  const m2 = /:(group|c2c):([0-9a-fA-F]{32})/.exec(sid)
  if (m2) return { scope: m2[1], openid: m2[2].toUpperCase() }
  return null
}

const groupNameCache = new Map()

async function defaultResolveGroupName(openid) {
  const hit = groupNameCache.get(openid)
  if (hit && Date.now() - hit.at < (hit.ok ? GROUP_NAME_OK_MS : GROUP_NAME_FAIL_MS)) return hit.name
  const m = await import('./official-api.js')
  const info = await m.getGroupInfo(openid)
  const name = info && info.group_name ? String(info.group_name) : ''
  groupNameCache.set(openid, { at: Date.now(), ok: !!name, name })
  for (const [key, entry] of groupNameCache) {
    if (Date.now() - entry.at >= GROUP_NAME_OK_MS) groupNameCache.delete(key)
  }
  return name
}

async function defaultResolveSpeakerName(sessionId) {
  const rows = readChatLog(sessionId, 3)
  for (const row of rows) {
    if (row && row.who) return String(row.who)
  }
  return ''
}

export function installSessionTitle(ctx, options = {}) {
  const svc = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : null
  if (!svc || typeof svc.rename !== 'function' || typeof svc.get !== 'function') {
    alog('会话标题服务不可用，标题规范未启用')
    return
  }

  const resolveGroupName = typeof options.resolveGroupName === 'function' ? options.resolveGroupName : defaultResolveGroupName
  const resolveSpeakerName = typeof options.resolveSpeakerName === 'function' ? options.resolveSpeakerName : defaultResolveSpeakerName
  const inflight = new Set()

  const handler = async (session, event) => {
    try {
      if (!event || (event.type !== 'user/message' && event.type !== 'session/title')) return
      if (!isFishSession(session)) return
      const sid = String(session.id || '')
      if (inflight.has(sid)) return
      const b = bindingOf(sid)
      if (!b) return
      inflight.add(sid)
      try {
        const current = typeof svc.get === 'function' ? String(svc.get(session)?.title || '') : ''
        const name = b.scope === 'group' ? await resolveGroupName(b.openid) : await resolveSpeakerName(sid)
        const desired = titleFor(b.scope, name, b.openid)
        if (current === desired) return
        if (!name && titleCompliant(current, b.scope)) return
        await svc.rename(session, desired)
      } finally {
        inflight.delete(sid)
      }
    } catch (e) {
      alog('会话标题处理失败：' + String((e && e.message) || e).slice(0, 80))
    }
  }

  try {
    if (typeof ctx.on === 'function') ctx.on('session/event', handler)
    else alog('宿主不支持会话事件监听，标题规范未启用')
  } catch (e) {
    alog('注册会话标题监听失败：' + String((e && e.message) || e).slice(0, 80))
  }
}
