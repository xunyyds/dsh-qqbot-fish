// 会话日志：读官方插件建的 QQ 会话日志，给工具和面板供数。
// 解压优先用 Node 内置的 zstd（22.15+ / 24 有），没有才退到外部 zstdcat，
// 这样 Windows 桌面、干净容器里也不至于连门禁都认不出人。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { zstdDecompressSync } from 'node:zlib'
import { alog } from './stack.js'
import {
  SESSIONS_DIR, DSH_HOME, SPEAKER_LINE_RE, GROUP_TITLE_PREFIX, SESSION_CACHE_MS,
  SESSION_SCAN_MAX, CHAT_LOG_SKIP_PREFIXES,
} from './config.js'

/**
 * 会话目录解析：默认用 config 里按 DSH 命名规则推导的那个。
 * 但不同平台 / 不同宿主版本的命名规则可能有出入（尤其 Windows 盘符），
 * 推导出来的目录不存在时，就去 $DSH_HOME/sessions 下找一个真装着会话的目录顶上，
 * 找不到再退回推导值（工具照常返回空，不会崩）。
 */
let resolvedDir = ''
function sessionsDir() {
  if (resolvedDir) return resolvedDir
  if (existsSync(SESSIONS_DIR)) { resolvedDir = SESSIONS_DIR; return resolvedDir }
  try {
    const base = join(DSH_HOME, 'sessions')
    const cands = readdirSync(base).filter((d) => d.startsWith('--'))
    // 优先挑含「fish-soul」的目录，其次挑第一个有 session.v4.jsonl 的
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

// 解压一次约 50ms（手机 proot 上还要 spawn zstdcat），而门禁每调一次工具都要读日志，
// 这里按 (文件, mtime) 缓存尾部若干行，同一轮里反复调用只解压一次。
const tailCache = new Map()
const TAIL_LINES = 400
const TAIL_CACHE_MAX = 8

/** 超过这个体积就不再整个解压：只取文件尾部一段再试。 */
const DECOMPRESS_FULL_MAX = 8 * 1024 * 1024
/** 读尾部时先取多少字节（zstd 帧可能跨块，取不到就再退整体解压）。 */
const TAIL_SLICE_BYTES = 2 * 1024 * 1024

/** 内置 zstd 能用就用，不能用返回 undefined（不是 null，好区分「失败」）。 */
function inflateBuiltin(buf) {
  try {
    return zstdDecompressSync(buf).toString('utf8')
  } catch { return undefined }
}

/** 外部 zstdcat 兜底：老的 Node、或内置实现解不动的帧。 */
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

/**
 * 解压一个会话日志文件。
 * 小文件整体解压；大文件只读尾部一段（解出来的行不够就整体解压一次）。
 * 内置 zstd 与 zstdcat 都不可用时返回空串，并且只记一次日志（不刷屏）。
 */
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

  // 大文件：先试尾部切片，解出来可能是断裂的首行，调用方按需丢掉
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

/** 会话日志的尾部行（含缓存）。文件没变就直接给缓存。 */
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

/** 列出全部 QQ 会话（按更新时间倒序），解析标题里的群/私聊信息。 */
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

/** 读某个会话最近的聊天行（昵称 + 正文）。 */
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
      // 宿主注入的上下文块不算聊天内容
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

/** 会话日志文件的 (mtime:size) 戳，用来判断「还是不是同一份」。 */
export function sessionLogStamp(sessionId) {
  try {
    const st = statSync(join(sessionsDir(), String(sessionId), 'session.v4.jsonl.zstd'))
    return st.mtimeMs + ':' + st.size
  } catch { return '0:0' }
}

export { sessionsDir }

/** 清掉进程内缓存（测试与「立即刷新」用）。 */
export function resetSessionCache() {
  cache = { at: 0, groups: null }
  tailCache.clear()
  resolvedDir = ''
}
