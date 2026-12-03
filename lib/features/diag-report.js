import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DIAG_ERROR_KEEP, DIAG_REPORT_FILE, DSH_TOOLS_PATHS, LOG_FILE, PROFILE_DIR } from '../config.js'

export { DIAG_ERROR_KEEP, LOG_FILE }

const obj = (v) => (v && typeof v === 'object' ? v : {})

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

const oneLine = (s) => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ')

const clip = (s, n) => {
  const t = oneLine(s)
  return t.length > n ? t.slice(0, n) + '…' : t
}

const pad2 = (n) => String(n).padStart(2, '0')

export function timeText(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return ''
  const d = new Date(n)
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function readVersion(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    return String((j && j.version) || '')
  } catch { return '' }
}

function readHostVersion(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    const dep = j && j.dependencies ? j.dependencies['@deepseek-ai/dsh'] : ''
    const raw = String((j && j.version) || dep || '')
    return raw.replace(/^[^0-9]*/, '')
  } catch { return '' }
}

export function pluginVersion() {
  try { return readVersion(new URL('../../package.json', import.meta.url)) } catch { return '' }
}

export function hostVersion() {
  const fromEnv = String(process.env.DSH_VERSION || '').trim()
  if (fromEnv) return fromEnv
  for (const p of DSH_TOOLS_PATHS) {
    const s = String(p || '')
    const at = s.indexOf('/node_modules/')
    if (at <= 0) continue
    const v = readHostVersion(join(s.slice(0, at), 'package.json'))
    if (v) return v
  }
  return readVersion(join(PROFILE_DIR, 'package.json'))
}

export function platformText() {
  try { return String(process.platform || '') + ' ' + String(process.arch || '') } catch { return '' }
}

const OPENID_RE = /(?<![0-9A-Fa-f])[0-9A-Fa-f]{32}(?![0-9A-Fa-f])/g

export function maskOpenid(id) {
  const s = String(id == null ? '' : id).trim()
  return /^[0-9A-Fa-f]{32}$/.test(s) ? s.slice(0, 6) + '…' : s
}

export function maskOpenids(text) {
  return String(text == null ? '' : text).replace(OPENID_RE, (m) => m.slice(0, 6) + '…')
}

const SECRET_RE = /(\b(?:appId|appSecret|clientSecret|appKey|password|passwd|access_token|refresh_token|token|authorization)\b["']?\s*[:：=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;&|}\]]+)/gi
const BEARER_RE = /\b(Bearer|QQBot)\s+([A-Za-z0-9._~+/=-]{8,})/g

export function maskSecrets(text) {
  return String(text == null ? '' : text)
    .replace(BEARER_RE, (m, key) => key + ' ***')
    .replace(SECRET_RE, (m, prefix) => prefix + '***')
}

export function maskAppId(text, appId) {
  const s = String(text == null ? '' : text)
  const id = String(appId == null ? '' : appId).trim()
  if (id.length <= 4) return s
  return s.split(id).join(id.slice(0, 4) + '****')
}

const HOME_RES = [
  /(?<![A-Za-z0-9._-])\/home\/[A-Za-z0-9._-]+/g,
  /(?<![A-Za-z0-9._-])\/Users\/[A-Za-z0-9._-]+/g,
  /(?<![A-Za-z0-9._-])\/root(?![A-Za-z0-9._-])/g,
  /[A-Za-z]:\\Users\\[^\\\s]+/g,
]

export function tildify(text) {
  let s = String(text == null ? '' : text)
  for (const re of HOME_RES) s = s.replace(re, '~')
  return s
}

export function sanitizeText(text, appId) {
  let s = String(text == null ? '' : text)
  s = maskSecrets(s)
  s = maskAppId(s, appId)
  s = tildify(s)
  return maskOpenids(s)
}

export function sanitizeLines(lines, appId) {
  return (Array.isArray(lines) ? lines : []).map((l) => sanitizeText(l, appId))
}

const ERROR_MAX = 20
const LOG_MAX = 10

export function renderReport(data) {
  const d = obj(data)
  const v = obj(d.version)
  const cfg = obj(d.config)
  const mem = obj(d.memory)
  const rem = obj(d.reminders)
  const note = oneLine(d.featuresNote)
  const features = Array.isArray(d.features) ? d.features.filter((x) => x && typeof x === 'object') : []
  const errors = Array.isArray(d.errors) ? d.errors.filter((x) => x && typeof x === 'object') : []
  const logs = Array.isArray(d.logTail) ? d.logTail : []

  const plugin = oneLine(v.plugin) || pluginVersion()
  const node = oneLine(v.node) || oneLine(process.version)
  const host = oneLine(v.host) || hostVersion()
  const platform = oneLine(v.platform) || platformText()

  const out = []
  out.push('# QQ 机器人报障包', '')
  out.push('生成时间：' + (timeText(Date.now()) || '未知'), '')

  out.push('## 环境', '')
  out.push('- 插件版本：' + (plugin || '未知'))
  out.push('- Node：' + (node || '未知'))
  out.push('- 宿主 DSH：' + (host || '未知'))
  out.push('- 平台：' + (platform || '未知'))
  out.push('')

  out.push('## 能力矩阵', '')
  if (features.length) {
    for (const f of features) {
      out.push('- ' + clip(f.title, 40) + '：' + (clip(f.subtitle, 120) || '未知'))
    }
  } else {
    out.push('- 这次没探测到能力矩阵' + (note ? '（' + clip(note, 120) + '）' : ''))
  }
  out.push('')

  const configured = !!cfg.configured
  const apiText = !configured
    ? '等凭据'
    : (cfg.apiOk ? '已连通' : '连不上' + (cfg.apiNote ? '（' + clip(cfg.apiNote, 80) + '）' : ''))
  out.push('## 配置摘要', '')
  out.push('- 官方 bot 凭据：' + (configured ? '已配置' : '未配置'))
  out.push('- appId：' + (configured && cfg.appIdPrefix ? String(cfg.appIdPrefix).slice(0, 4) + '****' : '未配置'))
  out.push('- appSecret：' + (cfg.secretConfigured ? '已配置' : '未配置'))
  out.push('- 官方接口：' + apiText)
  out.push('- 记忆库 soul.db：' + (cfg.memoryDb ? '已配置' : '未配置'))
  out.push('- 提醒库 pending：' + (cfg.reminderDb ? '已配置' : '未配置'))
  out.push('')

  out.push('## 记忆与提醒', '')
  if (mem.ok) {
    out.push('- 记忆：' + num(mem.total) + ' 条，涉及 ' + num(mem.people) + ' 人')
    const top = Array.isArray(mem.top) ? mem.top.slice(0, 3) : []
    if (top.length) {
      out.push('- 按人条数前三：')
      for (const t of top) {
        const row = obj(t)
        out.push('  - ' + (clip(sanitizeText(row.owner), 40) || '未知') + '：' + num(row.count) + ' 条')
      }
    }
  } else {
    out.push('- 记忆库：读不到（soul.db 缺失或打不开）')
  }
  if (rem.ok) {
    out.push('- 待发提醒：' + num(rem.pending) + ' 条' + (num(rem.due) ? '，其中已到期 ' + num(rem.due) + ' 条' : ''))
    if (num(rem.nextAt) > 0) out.push('- 下一条提醒：' + (timeText(rem.nextAt) || '未知'))
  } else {
    out.push('- 待发提醒：读不到（提醒库不可用）')
  }
  out.push('')

  out.push('## 最近错误', '')
  if (errors.length) {
    for (const e of errors.slice(-ERROR_MAX)) {
      const when = timeText(e.at)
      const where = clip(sanitizeText(e.where), 24)
      const code = Number(e.code) || 0
      const zh = clip(sanitizeText(e.zh), 80)
      const head = [when, where, code ? 'code=' + code : '', zh].filter(Boolean).join(' · ')
      const hint = clip(sanitizeText(e.hint), 80)
      out.push('- ' + (head || '未知错误') + (hint ? '（建议：' + hint + '）' : ''))
    }
  } else {
    out.push('- 最近没有记录到错误。')
  }
  out.push('')

  out.push('## 日志尾部', '')
  if (logs.length) {
    out.push('```')
    for (const line of logs.slice(-LOG_MAX)) out.push(clip(sanitizeText(line), 300))
    out.push('```')
  } else {
    out.push('（日志为空或读不到）')
  }
  out.push('')

  out.push('## 复现步骤', '')
  out.push('（写：做了什么 → 期望什么 → 实际什么；能截图的直接贴）')
  out.push('1. ')
  out.push('2. ')
  out.push('3. ')
  out.push('')

  return out.join('\n')
}

export async function buildReport(opts) {
  const o = obj(opts)
  try {
    let data = o.data
    if (!data) {
      const { collectDiag } = await import('./diag.js')
      const ctx = o.ctx !== undefined ? o.ctx : opts
      data = await collectDiag({ ctx, fresh: o.fresh !== false })
    }
    const text = renderReport(data)
    const file = String(o.file || DIAG_REPORT_FILE || '')
    if (!file) return { file: '', bytes: 0, error: '没有配置报障包路径' }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 })
    try { chmodSync(file, 0o600) } catch {}
    return { file, bytes: Buffer.byteLength(text, 'utf8') }
  } catch (e) {
    return { file: '', bytes: 0, error: String((e && e.message) || e).slice(0, 160) }
  }
}
