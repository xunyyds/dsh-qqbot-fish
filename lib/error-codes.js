// 官方 QQ 开放平台错误码 → 中文排障提示，外加一个进程内错误环形缓冲（诊断 / 报障用）。
// 三条规矩：
//   1. 只写能确认含义的码。文档没写死的只说大类，查不到的一律落到「其它平台错误」，绝不编造。
//   2. 所有导出失败安全：入参再怪也只返回兜底文案，不 throw 到调用方。
//   3. 对外文案不带本机路径、不带密钥，可以直接发给 QQ 用户。
import { alog } from './stack.js'
import { DIAG_ERROR_KEEP } from './config.js'

// 官方日志里实际会出现的几种形态（见 lib/official-api.js）：
//   '官方接口调用失败 /v2/...：HTTP 403 code=40034003 无权限'
//   '官方 QQ 机器人鉴权失败（HTTP 401），检查 appId/appSecret'
//   '官方接口请求失败 /v2/...：超时'（fetch 的 TimeoutError 被转成了普通 Error）
const HTTP_RE = /\bHTTP\s*(\d{3})\b/i
// code=40054007 / "code": 40054007 / err_code=22009
const CODE_RE = /\b(?:err_?)?code["']?\s*[=:]\s*["']?(\d{1,10})\b/gi
// 裸的业务码是 5~8 位数字（22009 / 304082 / 40054007）。前后都卡死，
// 免得把 13 位时间戳、长 msg_id、32 位 OpenID 里的片段当成错误码。
const BARE_RE = /(?:^|\D)(\d{5,8})(?!\d)/g
// 已知官方业务码号段：11xxx（频道）、22xxx（频控）、30xxxx（富媒体）、40xxxxx（参数 / 消息）。
const BIZ_PREFIX_RE = /^(?:11|22|30|40)/
// 3 位的是 HTTP 状态，业务码至少 5 位；两者分开判，绝不当成一个东西。
const HTTP_MIN = 100
const HTTP_MAX = 599
const BIZ_MIN = 10_000

/** HTTP 状态码：标准语义，平台层错误。 */
const HTTP_CODES = new Map([
  [400, { zh: '请求格式不对', hint: '消息内容或参数缺失，改一下再发', retryable: false }],
  [401, { zh: '鉴权失败，appId/appSecret 没通过', hint: '检查 appId/appSecret 有没有填对，重新保存后再试', retryable: false }],
  [403, { zh: '没有权限', hint: '确认机器人已获授权、群白名单已开，并且还在这个群里', retryable: false }],
  [404, { zh: '会话或群不存在', hint: '确认群 / 用户的 OpenID 没写错，机器人还在群里', retryable: false }],
  [408, { zh: '请求超时', hint: '网络慢，过一会儿再试；发消息时先确认上一条是不是已经到了', retryable: true }],
  [429, { zh: '被平台限频', hint: '发得太快了，等几秒再试', retryable: true }],
])

// 官方业务码：每一条都要有出处，查不到含义就别往这里加。
// 11244 / 11245 只确认到「频道 / 权限」大类，没有逐码释义，所以文案只说大类。
/** 业务码表：官方开放平台返回的 code，含义已确认。 */
const BIZ_CODES = new Map([
  // 消息内容
  [40054007, { zh: '正文太长，平台拒收', hint: '把内容缩短一些（约 4000 字以内），或者拆成两条发', retryable: false }],
  [40054005, { zh: '重复消息，这条之前已经发过', hint: '不用重发，上一条其实已经送达', retryable: false }],
  // 频控
  [22009, { zh: '触发平台频控（超频）', hint: '等几秒再发，别连着刷', retryable: true }],
  // 富媒体（图片 / 语音 / 文件拉取失败）
  [304082, { zh: '富媒体拉取失败', hint: '重新上传一次文件，或换一张图再试', retryable: true }],
  [304083, { zh: '富媒体拉取失败', hint: '重新上传一次文件，或换一张图再试', retryable: true }],
  // 参数
  [40034003, { zh: '请求参数不对', hint: '检查消息内容、文件是不是空的，格式对不对', retryable: false }],
  // 频道 / 权限（只到「大类」这一层，不编具体含义）
  [11244, { zh: '频道 / 权限类错误', hint: '确认机器人被拉进该频道，并且开了发言权限', retryable: false }],
  [11245, { zh: '频道 / 权限类错误', hint: '确认机器人被拉进该频道，并且开了发言权限', retryable: false }],
])

/** 兜底文案：没收录的码只描述现状，不猜含义。 */
const FALLBACK = Object.freeze({ code: 0, zh: '其它平台错误', hint: '看日志里的原始报错，拿不准就先别重复操作', retryable: false })

const num = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v == null ? '' : v).trim())
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** 把 Error / 字符串 / 官方返回对象统一压成一段可搜的文本；不递归，避免循环引用。 */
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

/** 从入参里抠出 HTTP 状态码、业务码、超时 / 断网特征。 */
function fieldsOf(err) {
  const text = toText(err)
  const obj = err && typeof err === 'object' ? err : null

  // 1) HTTP：先认 'HTTP 403' 这种原文，再看对象上的 status / statusCode
  let http = num(HTTP_RE.exec(text)?.[1])
  if (!http && obj) {
    for (const key of ['status', 'statusCode']) {
      const n = num(obj[key])
      if (n >= HTTP_MIN && n <= HTTP_MAX) { http = n; break }
    }
  }

  // 2) 业务码：code=xxx 最可靠，其次对象字段，最后才扫裸码
  let biz = 0
  for (const m of text.matchAll(CODE_RE)) {
    const n = num(m[1])
    if (n >= BIZ_MIN) { biz = n; break }
  }
  if (!biz && obj) {
    for (const key of ['code', 'err_code', 'errorCode', 'errcode']) {
      const n = num(obj[key])
      if (n >= BIZ_MIN) { biz = n; break }
      // 对象上的 code 也可能是 HTTP 状态（{ code: 403 }），补进 http，不当业务码
      if (n >= HTTP_MIN && n <= HTTP_MAX && !http) http = n
    }
  }
  if (!biz) {
    // 裸码：表里认识的最优先，其次只认已知号段；都不沾就当没抠到
    let candidate = 0
    for (const m of text.matchAll(BARE_RE)) {
      const n = num(m[1])
      if (!n) continue
      // 前后紧挨着十六进制字母的，多半是路径里的 OpenID 片段，不是错误码
      const at = m.index + m[0].length - m[1].length
      if (/[A-Fa-f]/.test(text[at - 1] || '') || /[A-Fa-f]/.test(text[at + m[1].length] || '')) continue
      if (BIZ_CODES.has(n)) { candidate = n; break }
      if (!candidate && BIZ_PREFIX_RE.test(String(n))) candidate = n
    }
    biz = candidate
  }

  // 3) 超时 / 中断、断网：这两类没有平台错误码，靠 name / code / 原文识别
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

/** HTTP 状态码的说明；5xx 统一按「平台抖动」处理，可重试。 */
function httpEntry(status) {
  const hit = HTTP_CODES.get(status)
  if (hit) return hit
  if (status >= 500 && status <= 599) {
    return { zh: '平台在抖动', hint: '过一会儿重试，连着失败就去看官方状态页', retryable: true }
  }
  return null
}

/**
 * 把任意错误翻译成一句说明 + 一句怎么办。
 * 顺序：超时 > 断网 > 已收录业务码 > 未收录业务码（带 HTTP 兜底）> HTTP > 兜底。
 */
export function explainError(err) {
  try {
    const f = fieldsOf(err)
    // 超时 / 主动中断单列：平台没回结果，请求可能已经送达（重发前先确认，别直接补发）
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
      // 没收录的业务码：保留原码方便排查，含义不猜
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

/** 抹掉本机路径、file:// URL、换行；提示语要能直接发给 QQ 用户。 */
function scrub(text) {
  return String(text == null ? '' : text)
    .replace(/file:\/\/\S+/gi, '')
    .replace(/\b(app_?id|app_?secret|secret|access_token|token)\s*[=:]\s*[^\s，。；]+/gi, '$1=***') // 别把密钥写进日志
    .replace(/[A-Za-z]:\\[^\s，。；、）)]*/g, '') // Windows 盘符路径
    .replace(/(?:\/[A-Za-z._][\w.@+-]*){2,}\/?/g, '') // 至少两段的绝对路径（/root/.dsh/...）
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** 截断，避免一条报错把面板撑爆。 */
function cap(text, max = 200) {
  const s = String(text == null ? '' : text)
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const trimDot = (s) => String(s || '').replace(/[。；;]+$/, '')

/**
 * 给 QQ 用户看的一段话：先说清出了什么事，再说该怎么办。
 * 不含本机路径、不含原始堆栈；长度压到 200 字以内。
 */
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

// ── 环形缓冲 ──

const RING = []

/** 缓冲容量：DIAG_ERROR_KEEP，缺省或非法值退回 20（都是正数，别让 slice 出怪结果）。 */
function keepLimit() {
  const n = Math.floor(Number(DIAG_ERROR_KEEP))
  return Number.isFinite(n) && n > 0 ? n : 20
}

/** 日志里那行原始错误：压成一行、截短、抹掉路径。 */
function brief(err) {
  return cap(scrub(toText(err)), 120)
}

/**
 * 记一条错误：内存环形缓冲 + 插件日志各一行。
 * 不写官方日志（alog 落的是 LOG_FILE），也不在这里做任何 IO 重试。
 */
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

/** 最近 n 条错误，最新的在前；不传 n 就取满缓冲。返回副本，调用方改不坏缓冲。 */
export function recentErrors(n) {
  try {
    const want = Math.floor(Number(n))
    const take = Number.isFinite(want) && want > 0 ? want : keepLimit()
    return RING.slice(-take).reverse().map((row) => ({ ...row }))
  } catch { return [] }
}

/** 清空缓冲（面板上「清掉已读」用）。 */
export function clearErrors() {
  try { RING.length = 0 } catch {}
}
