import {
  ACTIVE_SEND_ENABLED,
  ACTIVE_SEND_TIMEOUT_MS,
  MAX_MESSAGE_LEN,
  SEND_MIN_INTERVAL_MS,
} from './config.js'
import { resolveTarget, sendText } from './official-api.js'
import { alog } from './stack.js'
import * as copy from './copy.js'
import { DEDUP_CODES } from './error-codes.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function normalizeTarget(scope, targetId) {
  return (scope === 'group' ? 'group:' : 'private:') + targetId
}

const CODE_ZH = new Map([
  [22009, '发得太快，被平台限频了'],
  [304082, '平台没拉到图片/文件，重新上传再发'],
  [304083, '平台没拉到图片/文件，重新上传再发'],
  [40054005, '这条消息之前已经送达过，平台按重复消息拒收了'],
  [40054007, '正文超出平台长度上限，被拒收了'],
])

function codeOf(err) {
  const raw = err && (err.code ?? err.err_code)
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? String(n) : String(raw)
  }
  const m = /code=(\d+)/.exec(String((err && err.message) || err || ''))
  return m ? m[1] : ''
}

function fallbackExplain(err) {
  const code = codeOf(err)
  const msg = String((err && err.message) || err || '未知错误')
  const n = Number(code)
  const error = CODE_ZH.get(n) || msg
  let hint = copy.ACTIVE_SEND_HINTS.default
  if (/凭据/.test(msg)) hint = copy.ACTIVE_SEND_HINTS.credentials
  else if (n === 22009) hint = copy.ACTIVE_SEND_HINTS.rateLimited
  else if (n === 40054007) hint = copy.ACTIVE_SEND_HINTS.tooLong
  else if (DEDUP_CODES.has(n)) hint = copy.ACTIVE_SEND_HINTS.duplicate
  else if (err && err.code === 'TIMEOUT') hint = copy.ACTIVE_SEND_HINTS.timeout
  return { code: code || 'SEND_FAILED', error, hint }
}

let explainer

async function loadExplainer() {
  if (explainer !== undefined) return explainer
  try {
    const m = await import('./error-codes.js')
    explainer = m && typeof m.explainError === 'function' ? m.explainError : null
  } catch {
    explainer = null
  }
  return explainer
}

async function explain(err) {
  const fn = await loadExplainer()
  if (fn) {
    try {
      const r = await fn(err)
      if (r && typeof r === 'object') {
        const zh = String(r.zh || r.message || '')
        if (zh) {
          return {
            code: String(r.code || codeOf(err) || 'SEND_FAILED'),
            error: zh,
            hint: String(r.hint || ''),
          }
        }
      }
    } catch {}
  }
  return fallbackExplain(err)
}

function withTimeout(promise, ms) {
  if (!(ms > 0)) return promise
  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(copy.activeSendTimeout(ms))
      e.name = 'TimeoutError'
      e.code = 'TIMEOUT'
      reject(e)
    }, ms)
    if (timer && typeof timer.unref === 'function') timer.unref()
  })
  promise.catch(() => {})
  return Promise.race([promise, guard]).finally(() => { if (timer) clearTimeout(timer) })
}

export function isActiveSendAvailable() {
  return !!ACTIVE_SEND_ENABLED
}

export function describeActiveSend() {
  const enabled = isActiveSendAvailable()
  return {
    enabled,
    supported: true,
    note: copy.activeSendNote(enabled),
  }
}

function disabledResult() {
  return {
    ok: false,
    error: copy.ACTIVE_SEND_HINTS.disabled,
    code: 'ACTIVE_SEND_DISABLED',
    hint: copy.ACTIVE_SEND_HINTS.enableHint,
  }
}

export async function sendActive(target, text, opts) {
  const o = opts || {}
  if (!isActiveSendAvailable()) return disabledResult()

  const raw = text === undefined || text === null ? '' : String(text)
  if (!raw.trim()) {
    return { ok: false, error: 'text 不能为空', code: 'EMPTY_TEXT', hint: '发一条非空文本；纯空白也按空处理' }
  }
  const content = raw.slice(0, MAX_MESSAGE_LEN)

  let scope = ''
  let targetId = ''
  try {
    const parsed = resolveTarget(target, o.map)
    scope = parsed.scope
    targetId = parsed.targetId
  } catch (e) {
    return {
      ok: false,
      error: String((e && e.message) || e || 'target 解析失败'),
      code: 'BAD_TARGET',
      hint: 'target 写 group:<群OpenID> 或 private:<用户OpenID>；纯 QQ 号要先配 qqToOpenid 映射',
    }
  }

  const normalized = normalizeTarget(scope, targetId)
  if (o.dryRun) {
    return { ok: true, dryRun: true, target: normalized, scope, targetId, length: content.length }
  }

  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : ACTIVE_SEND_TIMEOUT_MS
  try {
    const res = await withTimeout(sendText(target, content, o.map, { msgId: o.msgId }), timeoutMs)
    const id = String((res && (res.id || res.message_id)) || '')
    return { ok: true, message_id: id }
  } catch (e) {
    const info = await explain(e)
    try { alog('主动发送失败 ' + normalized + ' code=' + info.code + ' ' + String(info.error).slice(0, 80)) } catch {}
    return { ok: false, error: info.error, code: info.code, hint: info.hint }
  }
}

export async function sendMany(targets, text, opts) {
  const list = Array.isArray(targets) ? targets : []
  const gap = Number(SEND_MIN_INTERVAL_MS) > 0 ? Number(SEND_MIN_INTERVAL_MS) : 0
  const out = []
  for (let i = 0; i < list.length; i++) {
    if (i > 0 && gap > 0) await sleep(gap)
    const res = await sendActive(list[i], text, opts)
    out.push({ target: String(list[i] === undefined || list[i] === null ? '' : list[i]), ...res })
  }
  return out
}
