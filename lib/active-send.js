// 主动发消息通道：官方 bot 支持不带 msg_id 直接发（旧的「主动推送已停用」说法是错的）。
// 这里只做三件事：统一入参与长度裁剪、把平台错误翻译成人话、群发时串行限速。
// 铁律：任何情况都不 throw 到调用方，一律返回 { ok, ... } 结果对象。
import {
  ACTIVE_SEND_ENABLED,
  ACTIVE_SEND_TIMEOUT_MS,
  MAX_MESSAGE_LEN,
  SEND_MIN_INTERVAL_MS,
} from './config.js'
import { resolveTarget, sendText } from './official-api.js'
import { alog } from './stack.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 归一 target：group:<openid> / private:<openid>，与 resolveTarget 的 scope 对应。 */
function normalizeTarget(scope, targetId) {
  return (scope === 'group' ? 'group:' : 'private:') + targetId
}

// ── 错误翻译 ──

/** 常见平台错误码的人话（没有 error-codes.js 时的兜底）。 */
const CODE_ZH = new Map([
  [22009, '发得太快，被平台限频了'],
  [304082, '平台没拉到图片/文件，重新上传再发'],
  [304083, '平台没拉到图片/文件，重新上传再发'],
  [40054005, '这条消息之前已经送达过，平台按重复消息拒收了'],
  [40054007, '正文超出平台长度上限，被拒收了'],
])

/** 从错误对象里挖错误码：优先看 code，其次解析 official-api 拼进 message 的 code=NNNN。 */
function codeOf(err) {
  const raw = err && (err.code ?? err.err_code)
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? String(n) : String(raw)
  }
  const m = /code=(\d+)/.exec(String((err && err.message) || err || ''))
  return m ? m[1] : ''
}

/** 兜底文案：error-codes.js 还没就位（或它自己崩了）时用，保证调用方永远拿到能看的话。 */
function fallbackExplain(err) {
  const code = codeOf(err)
  const msg = String((err && err.message) || err || '未知错误')
  const n = Number(code)
  const error = CODE_ZH.get(n) || msg
  let hint = '稍后再试；还不行就带上 opts.msgId 走被动回复'
  if (/凭据/.test(msg)) hint = '先在设置里绑定官方 bot（appId/appSecret），再试主动发送'
  else if (n === 22009) hint = '降低发送频率，或调大 QQBOT_SEND_MIN_INTERVAL_MS'
  else if (n === 40054007) hint = '把正文裁剪到 MAX_MESSAGE_LEN 以内再发'
  else if (n === 40054005) hint = '别再重发同一条；换个 msg_seq 或直接当已送达处理'
  else if (err && err.code === 'TIMEOUT') hint = '对端可能已经收到，别急着重发；确认后再补发'
  return { code: code || 'SEND_FAILED', error, hint }
}

// undefined = 还没试过；函数 = 可用；null = 用不了（模块未就位或加载失败）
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

/** 统一翻译：先问 error-codes.js，拿不到就用自己的兜底文案。绝不 throw。 */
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

// ── 超时 ──

/** 给发送加个外层超时（official-api 自己的超时更松，这里按 opts.timeoutMs 收紧）。 */
function withTimeout(promise, ms) {
  if (!(ms > 0)) return promise
  let timer = null
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error('主动发送超时（' + ms + 'ms 没拿到结果）')
      e.name = 'TimeoutError'
      e.code = 'TIMEOUT'
      reject(e)
    }, ms)
    if (timer && typeof timer.unref === 'function') timer.unref()
  })
  // 超时后底层请求还在跑，迟到结果直接吞掉，别变成未处理拒绝
  promise.catch(() => {})
  return Promise.race([promise, guard]).finally(() => { if (timer) clearTimeout(timer) })
}

// ── 对外接口 ──

/** 主动发送总开关（只看 config，不看网络）。 */
export function isActiveSendAvailable() {
  return !!ACTIVE_SEND_ENABLED
}

/** 给面板/诊断用的一句话状态。 */
export function describeActiveSend() {
  const enabled = isActiveSendAvailable()
  return {
    enabled,
    // 官方 bot 支持不带 msg_id 主动发；能不能真送到，还要看对方是否与机器人有会话
    supported: true,
    note: enabled
      ? '主动发送可用：不带 msg_id 直接发，平台拒收时返回错误码和处理建议'
      : '主动发送已关闭（QQBOT_ACTIVE_SEND=0），只走被动回复',
  }
}

/** 总开关关掉时的统一返回。 */
function disabledResult() {
  return {
    ok: false,
    error: '主动发送已关闭（QQBOT_ACTIVE_SEND=0）',
    code: 'ACTIVE_SEND_DISABLED',
    hint: '把 QQBOT_ACTIVE_SEND 设成 1（或删掉这个变量）再重启；也可以传 opts.msgId 走被动回复',
  }
}

/**
 * 主动发一条文本。
 * target 语法与 official-api.resolveTarget 完全一致（group:/private:/c2c:/纯 QQ 号查 opts.map）。
 * opts = { map, msgId, timeoutMs, dryRun }：带 msgId 就是被动回复，不带就是主动发送。
 * dryRun 只做解析与长度校验，不发网络请求（测试与诊断用）。
 */
export async function sendActive(target, text, opts) {
  const o = opts || {}
  if (!isActiveSendAvailable()) return disabledResult()

  const raw = text === undefined || text === null ? '' : String(text)
  if (!raw.trim()) {
    return { ok: false, error: 'text 不能为空', code: 'EMPTY_TEXT', hint: '发一条非空文本；纯空白也按空处理' }
  }
  // 长度按配置裁剪，超长不报错（官方对超长会直接拒收）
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
    // 传 opts.msgId 就是被动回复，不传就是主动发送 —— 两条路都走同一个 sendText
    const res = await withTimeout(sendText(target, content, o.map, { msgId: o.msgId }), timeoutMs)
    const id = String((res && (res.id || res.message_id)) || '')
    return { ok: true, message_id: id }
  } catch (e) {
    const info = await explain(e)
    try { alog('主动发送失败 ' + normalized + ' code=' + info.code + ' ' + String(info.error).slice(0, 80)) } catch {}
    return { ok: false, error: info.error, code: info.code, hint: info.hint }
  }
}

/**
 * 群发：串行发，每条之间隔 SEND_MIN_INTERVAL_MS（配 0 就不等）。
 * 一条失败不影响后面，返回与 targets 一一对应的结果数组。
 */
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
