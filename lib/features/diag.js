// 诊断数据：凭据、官方接口连通性、版本、能力矩阵、计数摘要、最近错误与脱敏日志尾部。
// 供面板「诊断」页与一键报障包共用；返回结构对老调用方保持兼容（rows / logRows / errorText）。
import { tailLog, lastError, STACK_LOG } from '../stack.js'
import { readCredentials, accessToken } from '../official-api.js'
import { DIAG_CACHE_MS, DIAG_ERROR_KEEP } from '../config.js'
import { memoryStats } from '../soul.js'
import {
  buildReport, hostVersion, platformText, pluginVersion, sanitizeText, timeText,
} from './diag-report.js'

// 报障包也从这个模块导出：面板动作接 data/features 两边都方便
export { buildReport }

const LOG_LINES = 10
const LOG_LINE_MAX = 400
const ERROR_ROW_MAX = 5

let diagCache = { at: 0, value: null }
let lastFeatureState = null

const short = (e) => String((e && e.message) || e || '').slice(0, 80)

/** 只认真正像宿主上下文的参数；面板 caps（locale/theme）不算。 */
function asCtx(arg) {
  if (!arg || typeof arg !== 'object') return undefined
  if (arg.ctx && typeof arg.ctx === 'object') return arg.ctx
  return (arg.tools || arg.dshGo || typeof arg.inject === 'function') ? arg : undefined
}

/**
 * 能力矩阵：来自 compat.compatRows()。
 * 优先用传进来的宿主上下文现场探测；没有上下文时用入口里存的 compatSnapshot()
 * （index.js 启动时探测过一次，面板与诊断共用），两者都没有就留空并注明。
 * 另一个子代理的模块可能还没装上，所以动态 import + try/catch 兜底。
 */
async function probeFeatures(ctx) {
  try {
    const compat = await import('../compat.js')
    const rows = typeof compat.compatRows === 'function' ? compat.compatRows : null
    if (!rows) return { rows: [], note: '兼容层没有 compatRows，能力矩阵这次跳过' }
    let state = lastFeatureState
    if (ctx) {
      const detect = typeof compat.detectCached === 'function'
        ? compat.detectCached
        : (typeof compat.detectFeatures === 'function' ? compat.detectFeatures : null)
      if (detect) {
        try {
          const fresh = await detect(ctx)
          if (fresh) { state = fresh; lastFeatureState = fresh }
        } catch {}
      }
    }
    if (!state) {
      const shared = await sharedFeatureState()
      if (shared) { state = shared; lastFeatureState = shared }
    }
    if (!state) return { rows: [], note: '这次没拿到宿主上下文，能力矩阵没探测到' }
    const list = rows(state)
    return { rows: Array.isArray(list) ? list.filter((r) => r && typeof r === 'object') : [], note: '' }
  } catch (e) {
    return { rows: [], note: '能力探测不可用：' + short(e) }
  }
}

/** 入口里存着最近一次能力探测结果（index.js 的 compatSnapshot）；拿不到返回 null。 */
async function sharedFeatureState() {
  try {
    const entry = await import('../index.js')
    if (entry && typeof entry.compatSnapshot === 'function') return entry.compatSnapshot() || null
  } catch {}
  return null
}

/** 最近错误：来自 error-codes.recentErrors(DIAG_ERROR_KEEP)，字段全部脱敏。 */
async function probeErrors(appId) {
  try {
    const ec = await import('../error-codes.js')
    if (typeof ec.recentErrors !== 'function') return []
    const list = ec.recentErrors(DIAG_ERROR_KEEP)
    if (!Array.isArray(list)) return []
    return list.map((r) => {
      const row = (r && typeof r === 'object') ? r : {}
      return {
        at: Number(row.at) || 0,
        where: sanitizeText(row.where, appId).slice(0, 40),
        code: Number(row.code) || 0,
        zh: sanitizeText(row.zh, appId).slice(0, 120),
        hint: sanitizeText(row.hint, appId).slice(0, 160),
        retryable: !!row.retryable,
      }
    })
  } catch { return [] }
}

/** 记忆计数摘要：只要条数与「按人条数」，绝不带原文。 */
function memorySummary() {
  let stats = null
  try { stats = memoryStats() } catch {}
  if (!stats) return { ok: false, total: 0, people: 0, top: [] }
  const top = (Array.isArray(stats.rows) ? stats.rows : []).slice(0, 3).map((r) => ({
    owner: sanitizeText(r && r.owner),
    count: Number(r && r.count) || 0,
  }))
  return {
    ok: true,
    total: Number(stats.totalCount) || 0,
    people: Number(stats.peopleCount) || 0,
    top,
  }
}

/** 提醒计数摘要：reminders.js 的 reminderStats 就是给面板与诊断用的。 */
async function reminderSummary() {
  try {
    const m = await import('../reminders.js')
    if (typeof m.reminderStats !== 'function') return { ok: false, pending: 0, due: 0, nextAt: 0 }
    const s = m.reminderStats() || {}
    return {
      ok: true,
      pending: Number(s.pending) || 0,
      due: Number(s.due) || 0,
      nextAt: Number(s.nextAt) || 0,
    }
  } catch { return { ok: false, pending: 0, due: 0, nextAt: 0 } }
}

/** 兜底结构：任何一步意外失败时也保证视图拿得到全部字段。 */
function emptyDiag(note) {
  const why = note || '这次没读到诊断数据'
  return {
    rows: [{ title: '诊断', subtitle: why, tone: 'warn' }],
    logRows: [],
    errorText: why,
    errorTone: 'warn',
    version: { plugin: '', node: '', host: '', platform: '' },
    versionText: '版本未知',
    features: [],
    featuresNote: why,
    featureRows: [{ title: '能力矩阵', subtitle: why, tone: 'muted' }],
    reminders: { ok: false, pending: 0, due: 0, nextAt: 0 },
    memory: { ok: false, total: 0, people: 0, top: [] },
    config: {
      configured: false, appIdPrefix: '', secretConfigured: false,
      apiOk: false, apiNote: '', memoryDb: false, reminderDb: false,
    },
    errors: [],
    errorRows: [],
    logTail: [],
  }
}

/**
 * 收集诊断数据。可选传入宿主上下文（cordis ctx）做能力探测；不传也能跑。
 * 也收 { ctx, fresh }：fresh=true 时跳过缓存（报障包要拿当下这一份）。
 * 结果缓存 DIAG_CACHE_MS，失败不 throw。
 */
export async function collectDiag(capsOrCtx) {
  const fresh = !!(capsOrCtx && typeof capsOrCtx === 'object' && capsOrCtx.fresh)
  if (!fresh && diagCache.value && Date.now() - diagCache.at < DIAG_CACHE_MS) return diagCache.value
  const ctx = asCtx(capsOrCtx)
  try {
    let creds = null
    try { creds = readCredentials() } catch {}
    const appId = creds && creds.appId ? String(creds.appId) : ''
    const appSecret = creds && creds.appSecret ? String(creds.appSecret) : ''
    const hasCreds = !!(appId && appSecret)

    // 官方接口连通性：有凭据才试一次 token（SDK 内部有缓存，不会每次真打）
    let apiOk = false
    let apiNote = ''
    if (hasCreds) {
      try {
        await accessToken()
        apiOk = true
      } catch (e) {
        apiNote = sanitizeText(short(e), appId)
      }
    }

    const version = {
      plugin: pluginVersion(),
      node: String(process.version || ''),
      host: hostVersion(),
      platform: platformText(),
    }
    const versionText = [
      version.plugin ? '插件 v' + version.plugin : '插件版本未知',
      'Node ' + (version.node || '未知'),
      version.host ? '宿主 ' + version.host : '宿主未知',
    ].join(' · ')

    // 先看记忆库再看提醒库：提醒模块会顺手建 pending 表，顺序反了会把「库缺失」盖掉
    const memory = memorySummary()
    const reminders = await reminderSummary()
    const feat = await probeFeatures(ctx)
    const errors = await probeErrors(appId)

    const errorRows = errors.slice(-ERROR_ROW_MAX).reverse().map((e) => ({
      title: (e.code ? 'code=' + e.code + ' ' : '') + String(e.zh || '未知错误').slice(0, 60),
      subtitle: [timeText(e.at), e.where, e.hint].filter(Boolean).join(' · ').slice(0, 120),
      tone: e.retryable ? 'warn' : 'bad',
    }))

    let rawLines = []
    try { rawLines = tailLog(STACK_LOG, LOG_LINES) } catch {}
    const logTail = rawLines.map((l) => sanitizeText(l, appId).slice(0, LOG_LINE_MAX))
    const logRows = logTail.map((l) => ({ title: l.slice(0, 80), subtitle: '' }))

    let errLine = ''
    try { errLine = lastError(STACK_LOG) } catch {}
    const errorText = errLine ? '日志最近一条错误：' + sanitizeText(errLine, appId).slice(0, 60) : ''

    const rows = [
      hasCreds
        ? { title: '凭据', subtitle: '已绑定 appId ' + appId.slice(0, 4) + '****', tone: 'good' }
        : { title: '凭据', subtitle: '没绑定，去 App 设置页连接官方 bot', tone: 'warn' },
      hasCreds
        ? (apiOk
          ? { title: '官方接口', subtitle: '连通', tone: 'good' }
          : { title: '官方接口', subtitle: '连不上：' + apiNote, tone: 'bad' })
        : { title: '官方接口', subtitle: '等凭据', tone: 'muted' },
    ]

    const featureRows = feat.rows.length
      ? feat.rows
      : [{ title: '能力矩阵', subtitle: feat.note || '这次没探测到', tone: 'muted' }]

    const value = {
      // ── 老字段（data.js 直接塞进面板，保持兼容） ──
      rows,
      logRows,
      errorText,
      errorTone: errLine ? 'bad' : 'good',
      // ── 新增字段 ──
      version,
      versionText,
      features: feat.rows,
      featuresNote: feat.note,
      featureRows,
      reminders,
      memory,
      config: {
        configured: hasCreds,
        appIdPrefix: hasCreds ? appId.slice(0, 4) : '',
        secretConfigured: !!appSecret,
        apiOk,
        apiNote,
        memoryDb: memory.ok,
        reminderDb: reminders.ok,
      },
      errors,
      errorRows,
      logTail,
    }
    diagCache = { at: Date.now(), value }
    return value
  } catch (e) {
    const value = emptyDiag(short(e))
    diagCache = { at: Date.now(), value }
    return value
  }
}
