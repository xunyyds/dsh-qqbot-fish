import { alog } from './stack.js'
import { DIAG_ERROR_KEEP } from './config.js'

const HTTP_RE = /\bHTTP\s*(\d{3})\b/i
const CODE_RE = /\b(?:err_?)?code["']?\s*[=:]\s*["']?(\d{1,10})\b/gi
const BARE_RE = /(?:^|\D)(\d{5,8})(?!\d)/g
const BIZ_PREFIX_RE = /^(?:11|22|30|40)/
const HTTP_MIN = 100
const HTTP_MAX = 599
const BIZ_MIN = 10_000

export const RETRY_STATUS = new Set([429, 500, 502, 503, 504])
export const RETRY_CODES = new Set([22009, 304082, 304083])
export const DEDUP_CODES = new Set([40054005])

const HTTP_CODES = new Map([
  [400, { zh: '请求格式不对', hint: '消息内容或参数缺失，改一下再发', retryable: false }],
  [401, { zh: '鉴权失败，appId/appSecret 没通过', hint: '检查 appId/appSecret 有没有填对，重新保存后再试', retryable: false }],
  [403, { zh: '没有权限', hint: '确认机器人已获授权、群白名单已开，并且还在这个群里', retryable: false }],
  [404, { zh: '会话或群不存在', hint: '确认群 / 用户的 OpenID 没写错，机器人还在群里', retryable: false }],
  [408, { zh: '请求超时', hint: '网络慢，过一会儿再试；发消息时先确认上一条是不是已经到了', retryable: true }],
  [429, { zh: '被平台限频', hint: '发得太快了，等几秒再试', retryable: true }],
])

const BIZ_CODES = new Map([
  [40054007, { zh: '正文太长，平台拒收', hint: '把内容缩短一些（约 4000 字以内），或者拆成两条发', retryable: false }],
  [40054005, { zh: '重复消息，这条之前已经发过', hint: '不用重发，上一条其实已经送达', retryable: false }],
  [22009, { zh: '触发平台频控（超频）', hint: '等几秒再发，别连着刷', retryable: true }],
  [304082, { zh: '富媒体拉取失败', hint: '重新上传一次文件，或换一张图再试', retryable: true }],
  [304083, { zh: '富媒体拉取失败', hint: '重新上传一次文件，或换一张图再试', retryable: true }],
  [40034003, { zh: '请求参数不对', hint: '检查消息内容、文件是不是空的，格式对不对', retryable: false }],
  [11244, { zh: '频道 / 权限类错误', hint: '确认机器人被拉进该频道，并且开了发言权限', retryable: false }],
  [11245, { zh: '频道 / 权限类错误', hint: '确认机器人被拉进该频道，并且开了发言权限', retryable: false }],
])

const FALLBACK = Object.freeze({ code: 0, zh: '其它平台错误', hint: '看日志里的原始报错，拿不准就先别重复操作', retryable: false })

const num = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v == null ? '' : v).trim())
  return Number.isInteger(n) && n > 0 ? n : 0
}

function toText(err) {
  if (err == null) return ''
  if (typeof err === 'string') return err
  if (typeof err === 'number' || typeof err === 'boolean') return String(err)
  if (typeof err !== 'object') return ''
  const out = []
  for (const key of ['name', 'message', 'msg', 'error_description', 'description']) {
    const v = err[key]
    if (typeof v === 'string' && v) out.push(v)
  }
  const cause = err.cause
  if (cause && typeof cause === 'object' && cause !== err) {
    for (const key of ['name', 'message', 'code']) {
      const v = cause[key]
      if (typeof v === 'string' && v) out.push(v)
    }
  }
  return out.join('｜')
}

function fieldsOf(err) {
  const text = toText(err)
  const obj = err && typeof err === 'object' ? err : null

  let http = num(HTTP_RE.exec(text)?.[1])
  if (!http && obj) {
    for (const key of ['status', 'statusCode']) {
      const n = num(obj[key])
      if (n >= HTTP_MIN && n <= HTTP_MAX) { http = n; break }
    }
  }

  let biz = 0
  for (const m of text.matchAll(CODE_RE)) {
    const n = num(m[1])
    if (n >= BIZ_MIN) { biz = n; break }
  }
  if (!biz && obj) {
    for (const key of ['code', 'err_code', 'errorCode', 'errcode']) {
      const n = num(obj[key])
      if (n >= BIZ_MIN) { biz = n; break }
      if (n >= HTTP_MIN && n <= HTTP_MAX && !http) http = n
    }
  }
  if (!biz) {
    let candidate = 0
    for (const m of text.matchAll(BARE_RE)) {
      const n = num(m[1])
      if (!n) continue
      const at = m.index + m[0].length - m[1].length
      if (/[A-Fa-f]/.test(text[at - 1] || '') || /[A-Fa-f]/.test(text[at + m[1].length] || '')) continue
      if (BIZ_CODES.has(n)) { candidate = n; break }
      if (!candidate && BIZ_PREFIX_RE.test(String(n))) candidate = n
    }
    biz = candidate
  }

  const name = obj && typeof obj.name === 'string' ? obj.name : ''
  const codeStr = obj && typeof obj.code === 'string' ? obj.code : ''
  const timeout = name === 'TimeoutError' || name === 'AbortError'
    || codeStr === 'ETIMEDOUT' || codeStr === 'UND_ERR_CONNECT_TIMEOUT' || codeStr === 'ABORT_ERR'
    || /超时|timeout|timed out|aborted|abort error/i.test(text)
  const net = !timeout && (codeStr === 'ECONNREFUSED' || codeStr === 'ECONNRESET'
    || codeStr === 'ENOTFOUND' || codeStr === 'EAI_AGAIN' || codeStr === 'ENETUNREACH'
    || /fetch failed|network error|socket hang up/i.test(text))

  return { http, biz, timeout, net }
}

function httpEntry(status) {
  const hit = HTTP_CODES.get(status)
  if (hit) return hit
  if (status >= 500 && status <= 599) {
    return { zh: '平台在抖动', hint: '过一会儿重试，连着失败就去看官方状态页', retryable: true }
  }
  return null
}

export function explainError(err) {
  try {
    const f = fieldsOf(err)
    if (f.timeout) {
      return { code: f.biz || 0, zh: '请求超时', hint: '消息可能已经发出去了，别急着重发，过一会儿先确认一下', retryable: true }
    }
    if (f.net) {
      return { code: 0, zh: '网络连不上', hint: '检查这台机器的网络或代理，通了再试', retryable: true }
    }
    const biz = f.biz ? BIZ_CODES.get(f.biz) : null
    if (biz) return { code: f.biz, zh: biz.zh, hint: biz.hint, retryable: !!biz.retryable }
    const http = f.http ? httpEntry(f.http) : null
    if (f.biz) {
      return {
        code: f.biz,
        zh: '其它平台错误',
        hint: (http ? http.hint + '；' : '') + '报障时把错误码和当时在做的事一起贴上',
        retryable: !!(http && http.retryable),
      }
    }
    if (http) return { code: f.http, zh: http.zh, hint: http.hint, retryable: !!http.retryable }
    return { ...FALLBACK }
  } catch {
    return { ...FALLBACK }
  }
}

function scrub(text) {
  return String(text == null ? '' : text)
    .replace(/file:\/\/\S+/gi, '')
    .replace(/\b(app_?id|app_?secret|secret|access_token|token)\s*[=:]\s*[^\s，。；]+/gi, '$1=***')
    .replace(/[A-Za-z]:\\[^\s，。；、）)]*/g, '')
    .replace(/(?:\/[A-Za-z._][\w.@+-]*){2,}\/?/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function cap(text, max = 200) {
  const s = String(text == null ? '' : text)
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const trimDot = (s) => String(s || '').replace(/[。；;]+$/, '')

export function formatErrorForUser(err) {
  try {
    const info = explainError(err)
    const zh = trimDot(scrub(info.zh))
    const hint = trimDot(scrub(info.hint))
    const codePart = info.code > 0 ? '（错误码 ' + info.code + '）' : ''
    const head = zh ? '出了点问题：' + zh + codePart : '出了点问题' + codePart
    const tail = hint ? '。' + hint : ''
    return cap(head + tail + '。')
  } catch {
    return '这次没成功，过一会儿再试。'
  }
}

const RING = []

function keepLimit() {
  const n = Math.floor(Number(DIAG_ERROR_KEEP))
  return Number.isFinite(n) && n > 0 ? n : 20
}

function brief(err) {
  return cap(scrub(toText(err)), 120)
}

export function recordError(err, where) {
  try {
    const info = explainError(err)
    const row = {
      at: Date.now(),
      where: cap(String(where == null ? '' : where), 60),
      code: Number(info.code) || 0,
      zh: cap(String(info.zh || ''), 60),
    }
    RING.push(row)
    const limit = keepLimit()
    while (RING.length > limit) RING.shift()
    alog('[错误] ' + (row.where || '未知位置') + ' code=' + row.code + ' ' + row.zh + '｜' + brief(err))
  } catch {}
}

export function recentErrors(n) {
  try {
    const want = Math.floor(Number(n))
    const take = Number.isFinite(want) && want > 0 ? want : keepLimit()
    return RING.slice(-take).reverse().map((row) => ({ ...row }))
  } catch { return [] }
}

export function clearErrors() {
  try { RING.length = 0 } catch {}
}
