// 会话日志：读官方插件建的 QQ 会话日志，给工具和面板供数。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { alog } from './stack.js'
import {
  SESSIONS_DIR, SPEAKER_LINE_RE, GROUP_TITLE_PREFIX, SESSION_CACHE_MS,
  SESSION_SCAN_MAX, CHAT_LOG_SKIP_PREFIXES,
} from './config.js'

let cache = { at: 0, groups: null }

// 解压一次约 50ms（手机 proot 上还要 spawn zstdcat），而门禁每调一次工具都要读日志，
// 这里按 (文件, mtime) 缓存尾部若干行，同一轮里反复调用只解压一次。
const tailCache = new Map()
const TAIL_LINES = 400
const TAIL_CACHE_MAX = 8

function decode(file) {
  try {
    return execFileSync('zstdcat', [file], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 8000 })
  } catch { return '' }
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
    rows = readdirSync(SESSIONS_DIR)
      .filter((d) => d.startsWith('session-'))
      .map((d) => {
        const dir = join(SESSIONS_DIR, d)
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
  const f = join(SESSIONS_DIR, String(sessionId), 'session.v4.jsonl.zstd')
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
