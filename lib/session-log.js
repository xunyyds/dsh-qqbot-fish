// 会话日志：读官方插件建的 QQ 会话日志，给工具和面板供数。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { alog } from './stack.js'

const QQ_CWD = '/root/.dsh/fish-soul/workspace'
const SESSIONS_DIR = '/root/.dsh/sessions/--root-.dsh-fish-soul-workspace--'

let cache = { at: 0, groups: null }
const CACHE_TTL = 15000

function decode(file) {
  try {
    return execFileSync('zstdcat', [file], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 8000 })
  } catch { return '' }
}

/** 列出全部 QQ 会话（按更新时间倒序），解析标题里的群/私聊信息。 */
export function listQQSessions() {
  if (cache.groups && Date.now() - cache.at < CACHE_TTL) return cache.groups
  let rows = []
  try {
    const now = Date.now()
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
      .slice(0, 60)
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
                  const m = /\[(.+?) \(([0-9A-F]{32})\)\]/g.exec(String(c.text || ''))
                  if (m) peers.add(m[2])
                }
                break
              }
  }
            if (title && peers.size > 0) break
          } catch {}
        }
        return { id: r.id, title, peers: [...peers], mtime: r.mtime, isGroup: title.startsWith('QQ群') }
      })
  } catch (e) {
    alog('listQQSessions 失败: ' + String((e && e.message) || e).slice(0, 80))
  }
  cache = { at: Date.now(), groups: rows }
  return rows
}

const LINE_RE = /^\[(.+?) \(([0-9A-F]{32})\)\] (.*)$/

/** 读某个会话最近的聊天行（昵称 + 正文）。 */
export function readChatLog(sessionId, count = 30) {
  const dir = join(SESSIONS_DIR, String(sessionId))
  const f = join(dir, 'session.v4.jsonl.zstd')
  if (!existsSync(f)) return []
  const lines = decode(f).split('\n')
  const out = []
  for (let i = lines.length - 1; i >= 0 && out.length < count; i--) {
    if (!lines[i].trim()) continue
    try {
      const j = JSON.parse(lines[i])
      if (j.type !== 'user/message') continue
      const blocks = j.data && j.data.content
      if (!Array.isArray(blocks)) continue
      const text = String((blocks.find((b) => b.type === 'text') || {}).text || '')
      // 系统注入块（AGENTS/runtime context）跳过
      if (text.startsWith('<system-reminder') || text.startsWith('Current runtime context')) continue
      const m = LINE_RE.exec(text.split('\n')[0])
      if (m) out.unshift({ who: m[1], openid: m[2], text: m[3].slice(0, 300), at: j.time })
      else {
        const plain = text.split('\n').slice(0, 2).join(' ').slice(0, 120)
        out.unshift({ who: '', openid: '', text: plain, at: j.time })
      }
    } catch {}
  }
  return out
}

/** 会话群名/标题。 */
export function sessionTitle(sessionId) {
  const s = listQQSessions().find((x) => x.id === String(sessionId))
  return s ? s.title : ''
}
