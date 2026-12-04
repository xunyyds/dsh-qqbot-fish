import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SESSION_MANAGER_PATHS, FISH_WORKSPACE, SESSIONS_DIR } from './config.js'
import { SESSION_FILE } from './constants.js'
import { alog } from './stack.js'

const state = { done: false, ok: false, sessionsRoot: '' }

export function __setTestSessionsRoot(dir) {
  state.sessionsRoot = String(dir || '')
}

function sessionsRoot() {
  return state.sessionsRoot || SESSIONS_DIR
}

function onDisk(sessionId) {
  const id = String(sessionId || '')
  if (!id) return false
  const dir = join(sessionsRoot(), id)
  if (existsSync(join(dir, SESSION_FILE))) return true
  try {
    return readdirSync(dir).some((n) => n.startsWith('session.v4.jsonl'))
  } catch {
    return false
  }
}

function keyOf(manager, scope, peerId) {
  try {
    if (manager && typeof manager.sessionKey === 'function') return String(manager.sessionKey(scope, peerId) || '')
  } catch {}
  return ''
}

function clearStale(manager, key) {
  if (!key) return ''
  try {
    const latest = manager.modelResolver.getSessionId(key)
    if (!latest) return ''
    manager.modelResolver.clearSessionId(key)
    return String(latest)
  } catch {
    return ''
  }
}

export function patchSessionManager(proto) {
  if (!proto || proto.__fishGuard) return false
  if (typeof proto.getOrCreate !== 'function') return false
  proto.__fishGuard = true

  const rawGet = proto.getOrCreate
  proto.getOrCreate = async function (...args) {
    try {
      if (this.config && this.config.cwd !== FISH_WORKSPACE) this.config.cwd = FISH_WORKSPACE
    } catch {}
    try {
      return await rawGet.apply(this, args)
    } catch (err) {
      const key = keyOf(this, args[0], args[1])
      const stale = clearStale(this, key)
      if (!key || !stale) throw err
      alog('会话打不开，清掉旧映射重试：' + key + '（' + stale + '）')
      return await rawGet.apply(this, args)
    }
  }

  if (typeof proto.workspaceDir === 'function') {
    proto.workspaceDir = function () {
      try { mkdirSync(FISH_WORKSPACE, { recursive: true }) } catch {}
      return FISH_WORKSPACE
    }
  }

  if (typeof proto.mayCreateAfterResumeFailure === 'function') {
    const rawMay = proto.mayCreateAfterResumeFailure
    proto.mayCreateAfterResumeFailure = async function (key, sessionId, resumeError) {
      const verdict = await rawMay.call(this, key, sessionId, resumeError)
      if (verdict) return verdict
      if (onDisk(sessionId)) return verdict
      try {
        this.modelResolver.clearSessionId(key)
      } catch {}
      alog('会话只剩空壳，重置映射让新建：' + key)
      return true
    }
  }
  return true
}

export async function installSessionGuard() {
  if (state.done) return state.ok
  state.done = true
  for (const p of SESSION_MANAGER_PATHS) {
    try {
      const mod = await import(/^[a-zA-Z]:[\\/]/.test(p) ? pathToFileURL(p).href : p)
      const Ctor = mod && (mod.SessionManager || (mod.default && mod.default.SessionManager))
      if (Ctor && patchSessionManager(Ctor.prototype)) {
        state.ok = true
        alog('会话守卫已装：工作区固定 + 失效会话自愈')
        return true
      }
    } catch {}
  }
  alog('会话守卫没装上：找不到官方会话管理器')
  return false
}
