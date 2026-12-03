import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { zstdDecompressSync } from 'node:zlib'
import { alog } from './stack.js'
import {
  SESSIONS_DIR, DSH_HOME, SPEAKER_LINE_RE, GROUP_TITLE_PREFIX, SESSION_CACHE_MS,
  SESSION_SCAN_MAX, CHAT_LOG_SKIP_PREFIXES,
} from './config.js'

let resolvedDir = ''
function sessionsDir() {
  if (resolvedDir) return resolvedDir
  if (existsSync(SESSIONS_DIR)) { resolvedDir = SESSIONS_DIR; return resolvedDir }
  try {
    const base = join(DSH_HOME, 'sessions')
    const cands = readdirSync(base).filter((d) => d.startsWith('--'))
    const ranked = cands.sort((a, b) => Number(b.includes('fish-soul')) - Number(a.includes('fish-soul')))
    for (const d of ranked) {
      const dir = join(base, d)
      try {
        const inner = readdirSync(dir).slice(0, 20)
        if (inner.some((x) => existsSync(join(dir, x, 'session.v4.jsonl')))) {
          resolvedDir = dir
          alog('会话目录改用它：' + d + '（推导值 ' + SESSIONS_DIR + ' 不存在）')
          return resolvedDir
        }
      } catch {}
    }
  } catch {}
  resolvedDir = SESSIONS_DIR
  return resolvedDir
}

let cache = { at: 0, groups: null }

const tailCache = new Map()
const TAIL_LINES = 400
const TAIL_CACHE_MAX = 8

const DECOMPRESS_FULL_MAX = 8 * 1024 * 1024

const TAIL_SLICE_BYTES = 2 * 1024 * 1024

function inflateBuiltin(buf) {
  try {
    return zstdDecompressSync(buf).toString('utf8')
  } catch { return undefined }
}

function inflateExternal(file) {
  try {
    return execFileSync('zstdcat', [file], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 8000,
    })
  } catch { return '' }
}

let warnedNoZstd = false
function warnOnce(msg) {
  if (warnedNoZstd) return
  warnedNoZstd = true
  alog(msg)
}

function decode(file) {
  let size = 0
  try { size = statSync(file).size } catch { return '' }
  if (size === 0) return ''

  if (size <= DECOMPRESS_FULL_MAX) {
    let buf = null
    try { buf = readFileSync(file) } catch { return '' }
    const txt = inflateBuiltin(buf)
    if (txt !== undefined) return txt
    const ext = inflateExternal(file)
    if (ext) return ext
    warnOnce('会话日志解压失败：内置 zstd 与 zstdcat 都不可用，聊天记录工具会返回空')
    return ''
  }

  try {
    const fd = readFileSync(file)
    const slice = fd.subarray(Math.max(0, fd.length - TAIL_SLICE_BYTES))
    const tailTxt = inflateBuiltin(slice)
    if (tailTxt && tailTxt.length > 0) return tailTxt
  } catch {}

  const ext = inflateExternal(file)
  if (ext) return ext
  warnOnce('大会话日志解压失败：只支持内置 zstd 或 zstdcat')
  return ''
}

function tail(file) {
  let mtime = 0
  try { mtime = statSync(file).mtimeMs } catch { return [] }
  const hit = tailCache.get(file)
  if (hit && hit.mtime === mtime) return hit.lines
  const txt = decode(file)
  if (!txt) return []
  const all = txt.split('\n')
  const lines = all.length > TAIL_LINES ? all.slice(-TAIL_LINES) : all
  tailCache.set(file, { mtime, lines })
  if (tailCache.size > TAIL_CACHE_MAX) tailCache.delete(tailCache.keys().next().value)
  return lines
}

export function listQQSessions() {
  if (cache.groups && Date.now() - cache.at < SESSION_CACHE_MS) return cache.groups
  let rows = []
  try {
    rows = readdirSync(sessionsDir())
      .filter((d) => d.startsWith('session-'))
      .map((d) => {
        const dir = join(sessionsDir(), d)
        const f = join(dir, 'session.v4.jsonl.zstd')
        if (!existsSync(f)) return null
        let mtime = 0
        try { mtime = statSync(f).mtimeMs } catch {}
        return { id: d, dir, file: f, mtime }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, SESSION_SCAN_MAX)
      .map((r) => {
        const head = decode(r.file).split('\n').slice(0, 8)
        let title = '', peers = new Set()
        for (const line of head) {
          if (!line.trim()) continue
          try {
            const j = JSON.parse(line)
            if (j.type === 'session/title' && j.data && j.data.title) title = String(j.data.title)
            if (j.type === 'user/message' && j.data && Array.isArray(j.data.content)) {
              for (const c of j.data.content) {
                if (c.type === 'text') {
                  const m = SPEAKER_LINE_RE.exec(String(c.text || ''))
                  if (m) peers.add(m[2])
                }
                break
              }
            }
            if (title && peers.size > 0) break
          } catch {}
        }
        return { id: r.id, title, peers: [...peers], mtime: r.mtime, isGroup: title.startsWith(GROUP_TITLE_PREFIX) }
      })
  } catch (e) {
    alog('listQQSessions 失败: ' + String((e && e.message) || e).slice(0, 80))
  }
  cache = { at: Date.now(), groups: rows }
  return rows
}

export function readChatLog(sessionId, count = 30) {
  const f = join(sessionsDir(), String(sessionId), 'session.v4.jsonl.zstd')
  if (!existsSync(f)) return []
  const lines = tail(f)
  const out = []
  for (let i = lines.length - 1; i >= 0 && out.length < count; i--) {
    if (!lines[i].trim()) continue
    try {
      const j = JSON.parse(lines[i])
      if (j.type !== 'user/message') continue
      const blocks = j.data && j.data.content
      if (!Array.isArray(blocks)) continue
      const text = String((blocks.find((b) => b.type === 'text') || {}).text || '')
      if (CHAT_LOG_SKIP_PREFIXES.some((p) => text.startsWith(p))) continue
      const m = SPEAKER_LINE_RE.exec(text.split('\n')[0])
      if (m) out.unshift({ who: m[1], openid: m[2], text: m[3].slice(0, 300), at: j.time })
      else {
        const plain = text.split('\n').slice(0, 2).join(' ').slice(0, 120)
        out.unshift({ who: '', openid: '', text: plain, at: j.time })
      }
    } catch {}
  }
  return out
}

export function sessionLogStamp(sessionId) {
  try {
    const st = statSync(join(sessionsDir(), String(sessionId), 'session.v4.jsonl.zstd'))
    return st.mtimeMs + ':' + st.size
  } catch { return '0:0' }
}

export { sessionsDir }

export function resetSessionCache() {
  cache = { at: 0, groups: null }
  tailCache.clear()
  resolvedDir = ''
}
