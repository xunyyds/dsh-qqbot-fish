// 报障包与脱敏：面板「诊断」页和一键报障共用这一份工具函数。
// 脱敏分四层：openid 打码、密钥打码、家目录归 ~、AppID 只留前 4 位。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { homedir } from 'node:os'
import {
  DIAG_REPORT_FILE, FISH_DATA_DIR, PROFILE_DIR, LOG_FILE, ACTIVE_SEND_ENABLED,
  INBOUND_MEDIA_ENABLED, VEC_ENABLED, CURATION_ENABLED, DIAG_ERROR_KEEP,
} from '../config.js'

// ── 脱敏 ──

/** 32 位 hex（openid / 群 openid）只留前 6 位。 */
export function maskOpenid(text) {
  const s = String(text == null ? '' : text)
  if (!/^[0-9A-Fa-f]{32}$/.test(s)) return s
  return s.slice(0, 6) + '…'
}

/** 文本里所有 32 位 hex 都打码；更长的十六进制串（比如 33 位）不动，避免误伤哈希。 */
export function maskOpenids(text) {
  return String(text == null ? '' : text).replace(/(?<![0-9A-Fa-f])[0-9A-Fa-f]{32}(?![0-9A-Fa-f])/g,
    (m) => m.slice(0, 6) + '…')
}

/** appSecret / token 这类键后面的值换成 ***。 */
export function maskSecrets(text) {
  return String(text == null ? '' : text)
    // YAML / 属性式：appSecret: xxx
    .replace(/\b(appId|appSecret|clientSecret|secret|token|access_token|refresh_token)\s*[:=]\s*['"]?[A-Za-z0-9+/=_\-.]+['"]?/gi,
      (m, key) => key + ': ***')
    // JSON 式：{"appSecret": "xxx"}
    .replace(/"(appId|appSecret|clientSecret|secret|token|access_token|refresh_token)"\s*:\s*"[^"]*"/gi,
      (m, key) => `"${key}": "***"`)
}

/** 绝对路径里的家目录换成 ~：/root、/home/<user>、/Users/<user>。 */
export function tildify(text) {
  const home = homedir()
  let s = String(text == null ? '' : text)
  if (home && home !== '/') s = s.split(home).join('~')
  s = s.replace(/(^|[\s"'(=])\/(?:root|home\/[A-Za-z0-9_.-]+|Users\/[A-Za-z0-9_.-]+)(?=\/|\b)/g, '$1~')
  return s
}

/** 完整脱敏：顺序有讲究——先抹密钥（含 appId 值），再打 openid，最后归家。 */
export function sanitizeText(text, appId) {
  let s = maskSecrets(text)
  if (appId) s = s.split(String(appId)).join(String(appId).slice(0, 4) + '***')
  s = maskOpenids(s)
  return tildify(s)
}

/** AppID 摘要：够看出配没配，又不能用。 */
export function maskAppId(appId) {
  const s = String(appId || '')
  if (!s) return '未配置'
  return s.slice(0, 4) + '****'
}

// ── 环境信息 ──

function readVersion(file) {
  try { return String(JSON.parse(readFileSync(file, 'utf8')).version || '') } catch { return '' }
}

/** 插件自身版本。 */
export function pluginVersion() {
  try { return readVersion(new URL('../../package.json', import.meta.url).pathname) || '' } catch { return '' }
}

/** 宿主 DSH 版本：环境变量 → /opt/dsh → profile 目录。 */
export function hostVersion() {
  const fromEnv = String(process.env.DSH_VERSION || '').trim()
  if (fromEnv) return fromEnv
  return readVersion('/opt/dsh/package.json') || readVersion(String(PROFILE_DIR) + '/package.json') || ''
}

/** 一句平台描述。 */
export function platformText() {
  return `${process.platform} ${process.arch} · Node ${process.version}`
}

/** 时间戳 → HH:MM（面板里够用了）。 */
export function timeText(ts) {
  const t = Number(ts) || 0
  if (!t) return ''
  const d = new Date(t)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// ── 报障包 ──

/**
 * 把诊断数据渲染成 markdown。
 * data 是 collectDiag() 的结果；字段缺了只是少一节，不让整份失败。
 */
export function renderReport(data) {
  const d = data || {}
  const lines = []
  const add = (...xs) => lines.push(...xs)
  const v = d.version || {}
  const cfg = d.config || {}
  const mem = d.memory || {}
  const rem = d.reminders || {}

  add('# QQ 机器人报障包', '')
  add(`> 生成于 ${new Date().toLocaleString('zh-CN')}`, '')

  add('## 环境', '')
  add(`- 插件版本：${v.plugin || pluginVersion() || '未知'}`)
  add(`- 宿主 DSH：${v.host || hostVersion() || '未知'}`)
  add(`- 运行环境：${v.platform || platformText()}`)
  add('')

  add('## 能力矩阵', '')
  const feats = Array.isArray(d.features) ? d.features : []
  if (!feats.length) add('- 能力探测不可用')
  else for (const f of feats) add(`- ${f.title}：${f.subtitle}`)
  if (d.featuresNote) add(`- 备注：${d.featuresNote}`)
  add('')

  add('## 配置摘要', '')
  add(`- 官方凭据：${cfg.configured ? maskAppId(cfg.appIdPrefix) : '未配置'}`)
  add(`- 密钥：${cfg.secretConfigured ? '已配置' : '未配置'}`)
  add(`- 接口连通：${cfg.apiOk ? '正常' : '不通' + (cfg.apiNote ? '（' + cfg.apiNote + '）' : '')}`)
  add(`- 记忆库：${cfg.memoryDb === false ? '读不到' : '可读'}`)
  add(`- 提醒库：${cfg.reminderDb === false ? '读不到' : '可读'}`)
  add(`- 主动发送：${ACTIVE_SEND_ENABLED ? '开' : '关'}`)
  add(`- 入站媒体：${INBOUND_MEDIA_ENABLED ? '开' : '关'}`)
  add(`- 向量召回：${VEC_ENABLED ? '开' : '关'}`)
  add(`- 自动记忆整理：${CURATION_ENABLED ? '开' : '关'}`)
  add(`- 数据目录：${tildify(String(FISH_DATA_DIR))}`)
  add('')

  add('## 记忆与提醒', '')
  if (mem.ok === false) add('- 记忆：读不到')
  else {
    add(`- 记忆：${mem.total || 0} 条 / ${mem.people || 0} 人`)
    const top = Array.isArray(mem.top) ? mem.top.slice(0, 3) : []
    if (top.length) add(`- 记忆前三：${top.map((r) => `${maskOpenids(String(r.owner || ''))}(${r.count})`).join('、')}`)
  }
  if (rem.ok === false) add('- 提醒：读不到')
  else {
    add(`- 提醒：待发 ${rem.pending || 0}，到期 ${rem.due || 0}，已发 ${rem.sent || 0}，失败 ${rem.failed || 0}`)
    if (rem.nextAt) add(`- 下一条：${timeText(rem.nextAt)}`)
  }
  add('')

  add('## 最近错误', '')
  const errs = Array.isArray(d.errors) ? d.errors : []
  if (!errs.length) add('- 没有记录到错误')
  else for (const e of errs.slice(0, 10)) add(`- ${timeText(e.at)} [${e.where}] ${e.code ? 'code=' + e.code + ' ' : ''}${e.zh}`)
  add('')

  add('## 日志尾部', '')
  add('```')
  const logs = Array.isArray(d.logTail) ? d.logTail : []
  if (!logs.length) add('（空）')
  else for (const l of logs) add(String(l))
  add('```', '')

  add('## 复现步骤', '', '1. ', '2. ', '3. ', '')
  return sanitizeText(lines.join('\n'), cfg.appIdPrefix)
}

/**
 * 生成报障包文件，返回 { file, bytes }。
 * 不传 data 时自己去收集一份（动态 import，避免循环依赖）。
 */
export async function buildReport(opts) {
  const o = opts || {}
  let data = o.data || null
  if (!data) {
    try {
      const m = await import('./diag.js')
      data = await m.collectDiag({ fresh: true })
    } catch {
      data = null
    }
  }
  const body = renderReport(data || {})
  const file = String(o.file || DIAG_REPORT_FILE)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body, { encoding: 'utf8', mode: 0o600 })
    return { file, bytes: Buffer.byteLength(body) }
  } catch (e) {
    return { file: '', bytes: 0, error: String((e && e.message) || e) }
  }
}

export { LOG_FILE, DIAG_ERROR_KEEP }
