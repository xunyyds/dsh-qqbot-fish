import { tailLog, lastError, STACK_LOG } from '../stack.js'
import { readCredentials, accessToken } from '../official-api.js'
import { DIAG_CACHE_MS, DIAG_ERROR_KEEP } from '../config.js'
import { memoryStats } from '../soul.js'
import {
  buildReport, hostVersion, platformText, pluginVersion, sanitizeText, timeText,
} from './diag-report.js'

export { buildReport }

const LOG_LINES = 10
const LOG_LINE_MAX = 400
const ERROR_ROW_MAX = 5

let diagCache = { at: 0, value: null }
let lastFeatureState = null

const short = (e) => String((e && e.message) || e || '').slice(0, 80)

function asCtx(arg) {
  if (!arg || typeof arg !== 'object') return undefined
  if (arg.ctx && typeof arg.ctx === 'object') return arg.ctx
  return (arg.tools || arg.dshGo || typeof arg.inject === 'function') ? arg : undefined
}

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
    if (!state) return { rows: [], note: '这次没拿到能力探测结果，刷新面板再试' }
    const list = rows(state)
    return { rows: Array.isArray(list) ? list.filter((r) => r && typeof r === 'object') : [], note: '' }
  } catch (e) {
    return { rows: [], note: '能力探测不可用：' + short(e) }
  }
}

async function sharedFeatureState() {
  try {
    const entry = await import('../index.js')
    if (entry && typeof entry.compatSnapshot === 'function') return entry.compatSnapshot() || null
  } catch {}
  return null
}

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
      rows,
      logRows,
      errorText,
      errorTone: errLine ? 'bad' : 'good',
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
