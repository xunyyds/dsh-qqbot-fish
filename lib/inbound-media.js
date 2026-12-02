// 入站媒体：群里发来的图、语音、文件先落到本地，再留给后续轮次和工具查。
// 官方插件只把文字交给模型，附件在入站这一步就丢了；这里包住 SDK 的 handleInboundMessage：
// 先照原样走完中间件链（回复速度不受影响），再用 setImmediate 在后台下载、落盘、写索引。
// 与其它模块的包装共存：永远调用上一版包装，不替换掉别人的；stop() 只把自己变成透明的一层。
// 开关：QQBOT_INBOUND_MEDIA=0 时整块不装。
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

/** 没装成时返回的空 stop，调用方不用判空。 */
const NOOP = () => {}

/** 媒体索引文件名（放在 INBOUND_MEDIA_DIR 下，即 …/media/index.jsonl）。 */
const INDEX_NAME = 'index.jsonl'
/** 索引最多倒着读多少行：文件只追加，久了会很大，统计和查询都只看尾巴。 */
const INDEX_SCAN_MAX = 20000
/** recentMediaFor 一次最多给多少条。 */
const RECENT_MAX = 50

/** 附件类型 → 子目录。视频归到 files，按任务约定只分三个目录。 */
const TYPE_DIR = { image: 'images', voice: 'voices', video: 'files', file: 'files' }
/** 附件类型 → 中文量词（拼注入文本用）。 */
const TYPE_WORD = { image: '一张图', voice: '一段语音', video: '一段视频', file: '一个文件' }
const TYPE_SET = new Set(Object.keys(TYPE_DIR))
/** 认不出扩展名时的兜底。 */
const DEFAULT_EXT = { image: 'jpg', voice: 'wav', video: 'mp4', file: 'bin' }
/** content_type → 扩展名（URL 和文件名都没带扩展名时用）。 */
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
/** 没有 content_type 时靠扩展名猜类型。 */
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'])
const VOICE_EXT = new Set(['wav', 'mp3', 'amr', 'silk', 'ogg', 'm4a', 'opus'])
const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'mkv'])

/** 当前生效的媒体目录：installOn 传了就用它，否则用配置里的 INBOUND_MEDIA_DIR。 */
let activeDir = ''
/** 全局只装一层：重复调用 installInboundMedia 直接拿回同一个 stop。 */
const state = { stop: null }

function dirNow() {
  return activeDir || INBOUND_MEDIA_DIR
}

function indexFile(dir) {
  return join(dir || dirNow(), INDEX_NAME)
}

/** 从 URL 里抠文件名：去掉 query 和 hash，解码一次，失败就原样返回。 */
function nameFromUrl(url) {
  const s = String(url || '').split(/[?#]/)[0]
  const tail = s.slice(s.lastIndexOf('/') + 1)
  try { return decodeURIComponent(tail) } catch { return tail }
}

/** 只认 1~5 位字母数字的扩展名，别的（比如 `.tar.gz`）一律不算。 */
function safeExt(name) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || '').split(/[?#]/)[0].trim())
  return m ? m[1].toLowerCase() : ''
}

/** 按 content_type 判类型；没有就靠文件名 / 语音专有字段猜，猜不出算文件。 */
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

/**
 * 把一个官方附件对象收成统一形状；不像附件（字段全空）就返回 null。
 * 官方结构：{ content_type, url, filename?, size?, width?, height?, voice_wav_url?, asr_refer_text? }
 */
function normalizeAttachment(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const filename = typeof raw.filename === 'string' ? raw.filename.trim() : ''
  const url0 = typeof raw.url === 'string' ? raw.url.trim() : ''
  const wavUrl = typeof raw.voice_wav_url === 'string' ? raw.voice_wav_url.trim() : ''
  const asr = typeof raw.asr_refer_text === 'string' ? raw.asr_refer_text.trim() : ''
  const ct = typeof raw.content_type === 'string' ? raw.content_type.trim() : ''
  // 一个字段都不沾的，多半不是附件（消息结构变了，或塞了别的东西）
  if (!filename && !url0 && !wavUrl && !ct) return null
  const type = typeOf(ct, filename || nameFromUrl(url0 || wavUrl), { wav: wavUrl, asr })
  const name = filename || nameFromUrl(url0 || wavUrl)
  // 语音优先存服务端转好的 wav：silk 那串模型和工具都解不开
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

/**
 * 这条消息里可能有附件的几处地方：
 * - msg.attachments（SDK 归一化后的当前消息附件）
 * - msg.raw.attachments（原始事件的同一份）
 * - msg.msgElements / msg.raw.msg_elements（引用消息时第一段是「被引用的那条」，要跳过）
 */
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
      // 引用片段属于上一条消息，不算这条的附件
      if (refIdx && String(el.msg_idx || '') === refIdx) continue
      lists.push(el.attachments)
    }
  }
  return lists
}

/**
 * 内部版：在 describeAttachments 的四个字段之外，图片再带 width/height，
 * 语音带转写 asr（拼注入文本时用）。结构不认识就返回 []，绝不 throw。
 */
function extractAttachments(msg) {
  const out = []
  const seen = new Set()
  try {
    for (const list of candidateLists(msg)) {
      for (const item of list) {
        const att = normalizeAttachment(item)
        if (!att) continue
        // 同一份附件常常在 msg.attachments 和 msg.raw.attachments 里各出现一次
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

/**
 * 把消息里的附件抠成 [{ type, url, name, size }]。
 * 结构不认识（没有附件、字段全空、消息不是对象）就返回 []，绝不 throw。
 */
export function describeAttachments(msg) {
  return extractAttachments(msg).map((att) => {
    const out = { type: att.type, url: att.url, name: att.name, size: att.size }
    // 语音：服务端可能已经转好 wav 并给了文字转写，能带上就带上
    if (att.type === 'voice' && att.asr) out.asr = String(att.asr)
    return out
  })
}

/** 本地时间戳：YYYYMMDD-HHmmss。 */
function stamp(d) {
  const t = d || new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}-${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}`
}

/** 扩展名优先级：下载用的 URL → 原始文件名 → content_type → 按类型的兜底。 */
function extOf(usedUrl, att, type) {
  const fromUrl = safeExt(nameFromUrl(usedUrl))
  const fromName = safeExt((att && (att.name || att.filename)) || '')
  const fromMime = MIME_EXT[String((att && att.content_type) || '').toLowerCase()] || ''
  const ext = fromUrl || fromName || fromMime || DEFAULT_EXT[type] || 'bin'
  return safeExt('x.' + ext) || DEFAULT_EXT[type] || 'bin'
}

/** 取字节：file:// 直接读本地（测试和自建镜像用），http(s) 走 fetch。 */
async function fetchBytes(url, opts) {
  const o = opts || {}
  if (/^file:/i.test(url)) return readFileSync(fileURLToPath(url))
  const fetcher = typeof o.fetch === 'function' ? o.fetch : (typeof fetch === 'function' ? fetch : null)
  if (!fetcher) return null
  const timeout = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : API_TIMEOUT_MS
  const resp = await fetcher(url, { signal: AbortSignal.timeout(timeout) })
  if (!resp || resp.ok === false) return null
  // 先看声明的大小，省得把大文件整个拉下来才发现超限
  const declared = Number(resp.headers && typeof resp.headers.get === 'function' ? resp.headers.get('content-length') : 0) || 0
  if (declared > INBOUND_MEDIA_MAX_BYTES) return null
  const buf = await resp.arrayBuffer()
  return Buffer.from(buf)
}

/**
 * 把一个附件下载到 dir 下（默认 INBOUND_MEDIA_DIR），按类型分 images / voices / files。
 * 文件名 YYYYMMDD-HHmmss-<随机6位>.<ext>；超过 INBOUND_MEDIA_MAX_BYTES 不下载、只返回 null。
 * 任何失败都返回 null，不 throw。opts 可注入 { fetch, timeoutMs }（测试用）。
 */
export async function saveAttachment(att, dir, opts) {
  const raw = att && typeof att === 'object' ? att : null
  if (!raw) return null
  const type = TYPE_SET.has(String(raw.type || ''))
    ? String(raw.type)
    : typeOf(raw.content_type, raw.name || raw.filename, { wav: raw.voice_wav_url, asr: raw.asr_refer_text })
  const wav = String(raw.voice_wav_url || '').trim()
  const url = type === 'voice' && wav ? wav : (String(raw.url || '').trim() || wav)
  if (!/^https?:\/\//i.test(url) && !/^file:\/\//i.test(url)) return null
  // 声明的大小已经超限：连请求都不发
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

/** 往索引里追加一行（失败只记日志，不影响消息处理）。 */
function appendIndex(dir, row) {
  try {
    mkdirSync(dir, { recursive: true })
    appendFileSync(indexFile(dir), JSON.stringify(row) + '\n', 'utf8')
  } catch (e) {
    alog('媒体索引写不进去：' + String((e && e.message) || e).slice(0, 80))
  }
}

/** 读索引尾部（坏行跳过），统一成 { at, session_id, type, path, bytes }。 */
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

/** 面板用：本地一共存了多少个附件、多少字节。 */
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

/**
 * 某个聊天最近收到的附件（按时间先后，新的在后面）。
 * 会话日志是宿主的，写不进去，所以退一步：模型下一轮要用图时从这里查。
 */
export function recentMediaFor(sessionId, n) {
  const sid = String(sessionId || '')
  if (!sid) return []
  const limit = Math.max(1, Math.min(RECENT_MAX, Number(n) || 5))
  try {
    return readIndex(dirNow()).filter((r) => r.session_id === sid).slice(-limit)
  } catch { return [] }
}

/**
 * 注入给模型的一行文本，例如「[群里发来一张图 /root/.../media/images/2026...jpg]」。
 * saved 是 saveAttachment 的返回值（单个或数组）；没有附件返回空串。
 */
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

/** 这条消息属于哪个聊天：官方 model-prefs.json 里的 sessionId，查不到给个稳定的临时键。 */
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
  // 官方还没登记这个聊天：先用稳定的临时键，索引照样能按聊天查
  return `qqbot:${kind}:${peer}`
}

/** 后台把这条消息的附件落地，并逐条写索引、记日志。 */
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

/**
 * 把入站钩子装到给定的原型 / 对象上（installInboundMedia 内部用，也方便自定义 SDK）。
 * 返回 stop()；stop 只把自己变成透明的一层，不把原型上的函数换回去，
 * 这样之后装的模块不会因为我们卸载而断链。
 */
export function installOn(proto, options) {
  const opts = options || {}
  if (!proto || typeof proto.handleInboundMessage !== 'function') return null
  const dir = String(opts.dir || '') || dirNow()
  activeDir = dir
  const previous = proto.handleInboundMessage
  let stopped = false
  proto.handleInboundMessage = async function (raw) {
    try {
      // 先照原样走完上一版包装（回复不能等下载）
      return await previous.call(this, raw)
    } finally {
      if (!stopped) {
        // 下一轮事件循环再干活：这条消息的回复该发就发，不被网络拖住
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

/**
 * 装上入站媒体板块：包装 QQBot.prototype.handleInboundMessage。
 * deps: { dir }；返回 stop()（Promise，SDK 要异步找）。开关关着时返回空 stop。
 */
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
