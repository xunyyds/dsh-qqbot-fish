import { existsSync, mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DSH_HOME, FISH_WORKSPACE, SESSIONS_DIR, setWorkspace } from './config.js'
import { MINUTE_MS } from './constants.js'
import { readLocalConfig, writeLocalConfig } from './local-config.js'

export let pickerAvailable = false

export function setPickerAvailable(v) {
  pickerAvailable = !!v
}

function shortPath(p) {
  const s = String(p || '')
  const base = DSH_HOME.replace(/[\\/]+$/, '')
  if (s === base) return '~'
  if (s.startsWith(base + '/') || s.startsWith(base + '\\')) return '~' + s.slice(base.length)
  return s
}

export function buildWorkspaceData() {
  return {
    current: shortPath(FISH_WORKSPACE),
    sessionsDir: SESSIONS_DIR.split(/[\\/]/).pop() || SESSIONS_DIR,
    exists: existsSync(FISH_WORKSPACE),
    edit: { path: shortPath(FISH_WORKSPACE) },
  }
}

export function initWorkspace() {
  try {
    const saved = String(readLocalConfig().workspace || '')
    if (saved) setWorkspace(saved)
  } catch {}
}

export function saveWorkspaceInput(raw) {
  const input = raw && typeof raw === 'object' ? raw : { path: raw }
  let p = String(input.path ?? '').trim().replace(/^["']|["']$/g, '')
  if (p && !isAbsolute(p)) p = join(DSH_HOME, p)
  if (p.includes('\0')) return { toast: '路径不合法' }
  if (p) {
    try {
      mkdirSync(p, { recursive: true })
    } catch (e) {
      return { toast: '文件夹建不了：' + String((e && e.message) || e).slice(0, 24) }
    }
  }
  try {
    writeLocalConfig({ workspace: p })
  } catch {}
  if (!setWorkspace(p)) return { toast: '工作区没变', refresh: true }
  return { toast: '工作区已切换：' + (p ? shortPath(p) : '默认'), refresh: true }
}

export function pickWorkspaceDir(ctx) {
  return new Promise((resolve, reject) => {
    let done = false
    const fail = (e) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(e)
    }
    const timer = setTimeout(() => fail(new Error('选择超时')), MINUTE_MS)
    try {
      ctx.inject(['directoryPicker'], (c) => {
        const picker = c && (c.directoryPicker || (typeof c.get === 'function' ? c.get('directoryPicker') : null))
        if (!picker || typeof picker.pick !== 'function') {
          fail(new Error('no-picker'))
          return
        }
        Promise.resolve(picker.pick())
          .then((r) => {
            if (done) return
            const p = typeof r === 'string' ? r : (r && (r.path || r.directory || r.dir))
            if (!p) return fail(new Error('没选到文件夹'))
            done = true
            clearTimeout(timer)
            resolve(String(p))
          })
          .catch(fail)
      })
    } catch (e) {
      fail(e)
    }
  })
}