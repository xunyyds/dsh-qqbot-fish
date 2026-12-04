import { PREFS_FILE, BINDING_POLL_MS } from './config.js'
import { readJsonCached } from './local-config.js'
import { alog } from './stack.js'

export function bindingSnapshot() {
  const data = readJsonCached(PREFS_FILE)
  const source = data && typeof data === 'object' ? data.sessionIds : null
  const map = new Map()
  if (source && typeof source === 'object') {
    for (const [key, value] of Object.entries(source)) {
      const sid = String(value || '')
      if (sid) map.set(key, sid)
    }
  }
  return map
}

export function changedBindings(prev, next) {
  const out = []
  const seen = new Set()
  for (const [key, oldValue] of prev) {
    const newValue = next.get(key)
    if (newValue === undefined) continue
    if (newValue === oldValue) continue
    const sid = String(oldValue || '')
    if (sid && !seen.has(sid)) {
      seen.add(sid)
      out.push(sid)
    }
  }
  return out
}

export async function archiveSessionId(registry, sessionId) {
  if (!registry || typeof registry.archiveSession !== 'function') return false
  try {
    await registry.archiveSession(sessionId, { stopActivity: true })
    return true
  } catch (e) {
    alog('归档旧会话失败：' + String((e && e.message) || e).slice(0, 120))
    return false
  }
}

export function installSessionArchive(ctx) {
  let prev = bindingSnapshot()
  const retry = new Set()
  const done = new Set()
  let running = false
  const stop = () => clearInterval(timer)
  const timer = setInterval(() => {
    if (running) return
    running = true
    void tick().finally(() => { running = false })
  }, BINDING_POLL_MS)
  async function tick() {
    try {
      const next = bindingSnapshot()
      let registry = null
      try { registry = ctx.get('workspaceRegistry') } catch {}
      if (!registry || typeof registry.archiveSession !== 'function') return
      const targets = [...retry, ...changedBindings(prev, next).filter((sid) => !done.has(sid))]
      retry.clear()
      if (targets.length === 0) {
        prev = next
        done.clear()
        return
      }
      let failed = false
      for (const sid of targets) {
        if (done.has(sid)) continue
        if (!await archiveSessionId(registry, sid)) {
          retry.add(sid)
          failed = true
        } else {
          done.add(sid)
        }
      }
      if (!failed) {
        prev = next
        done.clear()
      }
    } catch (e) {
      alog('会话归档轮询出错：' + String((e && e.message) || e).slice(0, 120))
    }
  }
  timer.unref?.()
  if (typeof ctx.effect === 'function') ctx.effect(stop)
  else if (typeof ctx.on === 'function') ctx.on('dispose', stop)
}
