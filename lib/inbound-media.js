import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import {
  SDK_PATHS, PREFS_FILE, INBOUND_MEDIA_ENABLED, INBOUND_MEDIA_DIR,
  INBOUND_MEDIA_MAX_BYTES, API_TIMEOUT_MS,
} from './config.js'
import { readJsonCached } from './local-config.js'
import { alog } from './stack.js'

const NOOP = () => {}

const INDEX_NAME = 'index.jsonl'

const INDEX_SCAN_MAX = 20000

const RECENT_MAX = 50

const TYPE_DIR = { image: 'images', voice: 'voices', video: 'files', file: 'files' }

const TYPE_WORD = { image: '一张图', voice: '一段语音', video: '一段视频', file: '一个文件' }
const TYPE_SET = new Set(Object.keys(TYPE_DIR))

const DEFAULT_EXT = { image: 'jpg', voice: 'wav', video: 'mp4', file: 'bin' }

const MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/amr': 'amr',
  'audio/silk': 'silk',
  'video/mp4': 'mp4',
}

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'])
const VOICE_EXT = new Set(['wav', 'mp3', 'amr', 'silk', 'ogg', 'm4a', 'opus'])
const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'mkv'])

let activeDir = ''

const state = { stop: null }

function dirNow() {
  return activeDir || INBOUND_MEDIA_DIR
}

function indexFile(dir) {
  return join(dir || dirNow(), INDEX_NAME)
}

function nameFromUrl(url) {
  const s = String(url || '').split(/[?#]/)[0]
  const tail = s.slice(s.lastIndexOf('/') + 1)
  try { return decodeURIComponent(tail) } catch { return tail }
}

function safeExt(name) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || '').split(/[?#]/)[0].trim())
  return m ? m[1].toLowerCase() : ''
}

function typeOf(contentType, name, extra) {
  const ct = String(contentType || '').toLowerCase().trim()
  if (ct.startsWith('image/')) return 'image'
  if (ct.startsWith('audio/') || ct === 'voice' || ct === 'silk' || ct === 'amr' || ct === 'speech') return 'voice'
  if (ct.startsWith('video/')) return 'video'
  if (ct) return 'file'
  if (extra && (extra.wav || extra.asr)) return 'voice'
  const ext = safeExt(name)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (VOICE_EXT.has(ext)) return 'voice'
  if (VIDEO_EXT.has(ext)) return 'video'
  return 'file'
}

function normalizeAttachment(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const filename = typeof raw.filename === 'string' ? raw.filename.trim() : ''
  const url0 = typeof raw.url === 'string' ? raw.url.trim() : ''
  const wavUrl = typeof raw.voice_wav_url === 'string' ? raw.voice_wav_url.trim() : ''
  const asr = typeof raw.asr_refer_text === 'string' ? raw.asr_refer_text.trim() : ''
  const ct = typeof raw.content_type === 'string' ? raw.content_type.trim() : ''
  if (!filename && !url0 && !wavUrl && !ct) return null
  const type = typeOf(ct, filename || nameFromUrl(url0 || wavUrl), { wav: wavUrl, asr })
  const name = filename || nameFromUrl(url0 || wavUrl)
  const url = type === 'voice' && wavUrl ? wavUrl : (url0 || wavUrl)
  const size = Number(raw.size) > 0 ? Math.round(Number(raw.size)) : 0
  const out = { type, url, name, size }
  const width = Number(raw.width) > 0 ? Math.round(Number(raw.width)) : 0
  const height = Number(raw.height) > 0 ? Math.round(Number(raw.height)) : 0
  if (width) out.width = width
  if (height) out.height = height
  if (asr) out.asr = asr
  return out
}

function candidateLists(msg) {
  const m = msg && typeof msg === 'object' ? msg : {}
  const raw = m.raw && typeof m.raw === 'object' ? m.raw : {}
  const lists = []
  if (Array.isArray(m.attachments)) lists.push(m.attachments)
  if (Array.isArray(raw.attachments)) lists.push(raw.attachments)
  const refIdx = String(m.refMsgIdx || '')
  for (const els of [m.msgElements, raw.msg_elements]) {
    if (!Array.isArray(els)) continue
    for (const el of els) {
      if (!el || typeof el !== 'object' || !Array.isArray(el.attachments)) continue
      if (refIdx && String(el.msg_idx || '') === refIdx) continue
      lists.push(el.attachments)
    }
  }
  return lists
}

function extractAttachments(msg) {
  const out = []
  const seen = new Set()
  try {
    for (const list of candidateLists(msg)) {
      for (const item of list) {
        const att = normalizeAttachment(item)
        if (!att) continue
        const key = att.url || `${att.type}|${att.name}|${att.size}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push(att)
      }
    }
  } catch (e) {
    alog('解析入站附件失败：' + String((e && e.message) || e).slice(0, 80))
    return []
  }
  return out
}

export function describeAttachments(msg) {
  return extractAttachments(msg).map((att) => {
    const out = { type: att.type, url: att.url, name: att.name, size: att.size }
    if (att.type === 'voice' && att.asr) out.asr = String(att.asr)
    return out
  })
}

function stamp(d) {
  const t = d || new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`
}

function extOf(usedUrl, att, type) {
  const fromUrl = safeExt(nameFromUrl(usedUrl))
  const fromName = safeExt((att && (att.name || att.filename)) || '')
  const fromMime = MIME_EXT[String((att && att.content_type) || '').toLowerCase()] || ''
  const ext = fromUrl || fromName || fromMime || DEFAULT_EXT[type] || 'bin'
  return safeExt('x.' + ext) || DEFAULT_EXT[type] || 'bin'
}

async function fetchBytes(url, opts) {
  const o = opts || {}
  if (/^file:/i.test(url)) return readFileSync(fileURLToPath(url))
  const fetcher = typeof o.fetch === 'function' ? o.fetch : (typeof fetch === 'function' ? fetch : null)
  if (!fetcher) return null
  const timeout = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : API_TIMEOUT_MS
  const resp = await fetcher(url, { signal: AbortSignal.timeout(timeout) })
  if (!resp || resp.ok === false) return null
  const declared = Number(resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-length') : 0) || 0
  if (declared > INBOUND_MEDIA_MAX_BYTES) return null
  const buf = await resp.arrayBuffer()
  return Buffer.from(buf)
}

export async function saveAttachment(att, dir, opts) {
  const raw = att && typeof att === 'object' ? att : null
  if (!raw) return null
  const type = TYPE_SET.has(String(raw.type || ''))
    ? String(raw.type)
    : typeOf(raw.content_type, raw.name || raw.filename, { wav: raw.voice_wav_url, asr: raw.asr_refer_text })
  const wav = String(raw.voice_wav_url || '').trim()
  const url = type === 'voice' && wav ? wav : (String(raw.url || '').trim() || wav)
  if (!/^https?:\/\//i.test(url) && !/^file:\/\//i.test(url)) return null
  const declared = Number(raw.size) > 0 ? Number(raw.size) : 0
  if (declared > INBOUND_MEDIA_MAX_BYTES) {
    alog(`入站附件太大（${declared} 字节），只记元信息不下载`)
    return null
  }
  const base = String(dir || '') || dirNow()
  const folder = join(base, TYPE_DIR[type] || 'files')
  const path = join(folder, `${stamp()}-${randomBytes(3).toString('hex')}.${extOf(url, raw, type)}`)
  try {
    const buf = await fetchBytes(url, opts)
    if (!buf || buf.length === 0) return null
    if (buf.length > INBOUND_MEDIA_MAX_BYTES) {
      alog(`入站附件太大（${buf.length} 字节），已丢弃`)
      return null
    }
    mkdirSync(folder, { recursive: true })
    writeFileSync(path, buf)
    return { path, type, bytes: buf.length }
  } catch (e) {
    alog('入站附件没下下来：' + String((e && e.message) || e).slice(0, 80))
    return null
  }
}

function appendIndex(dir, row) {
  try {
    mkdirSync(dir, { recursive: true })
    appendFileSync(indexFile(dir), JSON.stringify(row) + '\n', 'utf8')
  } catch (e) {
    alog('媒体索引写不进去：' + String((e && e.message) || e).slice(0, 80))
  }
}

function readIndex(dir) {
  let txt = ''
  try {
    txt = readFileSync(indexFile(dir), 'utf8')
  } catch { return [] }
  const lines = txt.split('\n')
  const start = Math.max(0, lines.length - INDEX_SCAN_MAX)
  const rows = []
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      const j = JSON.parse(line)
      if (!j || typeof j !== 'object') continue
      const path = String(j.path || '')
      if (!path) continue
      rows.push({
        at: String(j.at || ''),
        session_id: String(j.session_id || ''),
        type: TYPE_SET.has(String(j.type || '')) ? String(j.type) : 'file',
        path,
        bytes: Number(j.bytes) > 0 ? Math.round(Number(j.bytes)) : 0,
      })
    } catch {}
  }
  return rows
}

export function mediaStats() {
  try {
    const rows = readIndex(dirNow())
    let bytes = 0
    for (const r of rows) bytes += r.bytes
    return { count: rows.length, bytes }
  } catch {
    return { count: 0, bytes: 0 }
  }
}

export function recentMediaFor(sessionId, n) {
  const sid = String(sessionId || '')
  if (!sid) return []
  const limit = Math.max(1, Math.min(RECENT_MAX, Number(n) || 5))
  try {
    return readIndex(dirNow()).filter((r) => r.session_id === sid).slice(-limit)
  } catch { return [] }
}

export function mediaNoteFor(msg, saved) {
  const list = Array.isArray(saved) ? saved.filter(Boolean) : (saved ? [saved] : [])
  if (list.length === 0) return ''
  const kind = String((msg && typeof msg === 'object' && msg.kind) || '')
  const who = kind === 'group' ? '群里' : (kind === 'c2c' || kind === 'guild' || kind === 'dm') ? '对方' : '有人'
  const atts = extractAttachments(msg)
  const lines = []
  for (let i = 0; i < list.length; i++) {
    const one = list[i]
    const path = String((one && one.path) || '')
    if (!path) continue
    const att = atts[i] || {}
    const type = TYPE_SET.has(String((one && one.type) || ''))
      ? String(one.type)
      : (TYPE_SET.has(att.type) ? att.type : 'file')
    let line = `[${who}发来${TYPE_WORD[type] || TYPE_WORD.file} ${path}]`
    if (att.asr) line += `（语音转写：${String(att.asr).slice(0, 80)}）`
    lines.push(line)
  }
  return lines.join('\n')
}

function peerOf(msg) {
  const m = msg || {}
  if (m.kind === 'group') return String(m.groupOpenid || '')
  if (m.kind === 'c2c') return String(m.userOpenid || m.senderId || '')
  return ''
}

function sessionIdOf(msg, bot) {
  const m = msg && typeof msg === 'object' ? msg : {}
  const kind = String(m.kind || '')
  if (kind !== 'group' && kind !== 'c2c') return ''
  const peer = peerOf(m)
  if (!peer) return ''
  let ids = {}
  try {
    const prefs = readJsonCached(PREFS_FILE).sessionIds
    if (prefs && typeof prefs === 'object') ids = prefs
  } catch {}
  const appId = String((bot && bot.appId) || '')
  const exact = appId ? ids[`qqbot:${appId}:${kind}:${peer}`] : ''
  if (exact) return String(exact)
  const tail = `:${kind}:${peer}`.toLowerCase()
  for (const [key, sid] of Object.entries(ids)) {
    if (sid && String(key).toLowerCase().endsWith(tail)) return String(sid)
  }
  return `qqbot:${kind}:${peer}`
}

async function persist(bot, msg, dir) {
  const atts = extractAttachments(msg)
  if (atts.length === 0) return
  const sid = sessionIdOf(msg, bot)
  for (const att of atts) {
    const saved = await saveAttachment(att, dir)
    if (!saved) continue
    appendIndex(dir, {
      at: new Date().toISOString(),
      session_id: sid,
      type: saved.type,
      path: saved.path,
      bytes: saved.bytes,
    })
    alog('入站附件已落地：' + saved.path)
  }
}

export function installOn(proto, options) {
  const opts = options || {}
  if (!proto || typeof proto.handleInboundMessage !== 'function') return null
  const dir = String(opts.dir || '') || dirNow()
  activeDir = dir
  const previous = proto.handleInboundMessage
  let stopped = false
  proto.handleInboundMessage = async function (raw) {
    try {
      return await previous.call(this, raw)
    } finally {
      if (!stopped) {
        setImmediate(() => {
          if (stopped) return
          persist(this, raw, dir).catch((e) => {
            alog('入站附件处理失败：' + String((e && e.message) || e).slice(0, 80))
          })
        })
      }
    }
  }
  return () => { stopped = true }
}

export async function installInboundMedia(deps) {
  const opts = deps || {}
  if (!INBOUND_MEDIA_ENABLED) {
    alog('入站媒体板块没装：开关关着（QQBOT_INBOUND_MEDIA=0）')
    return NOOP
  }
  if (state.stop) return state.stop
  let QQBot = null
  for (const p of SDK_PATHS) {
    try { const m = await import(p); if (m && m.QQBot) { QQBot = m.QQBot; break } } catch {}
  }
  if (!QQBot) {
    alog('入站媒体板块没装：找不到 qqbot-nodejs SDK')
    return NOOP
  }
  const stop = installOn(QQBot.prototype, { dir: opts.dir })
  if (!stop) {
    alog('入站媒体板块没装：SDK 没有 handleInboundMessage')
    return NOOP
  }
  state.stop = stop
  alog('入站媒体板块已装：图片 / 语音 / 文件落到本地 ' + dirNow())
  return () => {
    if (!state.stop) return
    state.stop = null
    stop()
    alog('入站媒体板块已停：不再往本地落附件')
  }
}
