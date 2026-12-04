import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SESSION_MANAGER_PATHS, FISH_WORKSPACE, SESSIONS_DIR } from './config.js'
import { SESSION_FILE } from './constants.js'
import { alog } from './stack.js'

const state = { done: false, ok: false, sessionsRoot: '' }

export function __setTestSessionsRoot(dir) {
  state.sessionsRoot = String(dir || '')
}

function onDisk(sessionId) {
  const root = state.sessionsRoot || SESSIONS_DIR
  return existsSync(join(root, String(sessionId || ''), SESSION_FILE))
}

export function patchSessionManager(proto) {
  if (!proto || proto.__fishGuard) return false
  if (typeof proto.getOrCreate !== 'function') return false
  proto.__fishGuard = true

  const rawGet = proto.getOrCreate
  proto.getOrCreate = function (...args) {
    try {
      if (this.config && this.config.cwd !== FISH_WORKSPACE) this.config.cwd = FISH_WORKSPACE
    } catch {}
    return rawGet.apply(this, args)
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
      try {
        const latest = this.modelResolver.getSessionId(key)
        if (latest && String(latest) === String(sessionId) && !onDisk(latest)) {
          this.modelResolver.clearSessionId(key)
          alog('指向的会话已不在盘上，重置映射让下一条消息新建：' + key)
          return true
        }
      } catch {}
      return verdict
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