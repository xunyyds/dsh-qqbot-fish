import { readFileSync } from 'node:fs'
import { getGroupInfo } from './official-api.js'
import { readPersona, personaReady, memoryStats, masterOpenid } from './soul.js'
import { listQQSessions, readChatLog } from './session-log.js'
import { buildWorkspaceData } from './workspace.js'
import { MASTER_OWNER } from './constants.js'
import { PREFS_FILE, GROUP_LIST_MAX, STATUS_CACHE_MS, GROUP_CACHE_MS, ISSUE_MAX } from './config.js'

let cache = {}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

function cacheGet(key, ttl) {
  const hit = cache[key]
  if (hit && Date.now() - hit.at < ttl) return hit.value
  return null
}

function cacheSet(key, value) {
  cache[key] = { value, at: Date.now() }
}

const clip = (s, n) => (String(s || '').length > n ? String(s).slice(0, n) + '…' : String(s || ''))

export async function getStatus() {
  const cached = cacheGet('status', STATUS_CACHE_MS)
  if (cached) return cached
  const { readCredentials } = await import('./official-api.js')
  const creds = readCredentials()
  const value = {
    configured: !!(creds && creds.appId && creds.appSecret),
    appId: creds ? String(creds.appId) : '',
    at: Date.now(),
  }
  cacheSet('status', value)
  return value
}

function collectGroupIds(prefs) {
  const ids = new Map()
  for (const [key, sid] of Object.entries(prefs.sessionIds || {})) {
    const m = /:group:([0-9A-Fa-f]{32})$/.exec(key)
    if (m) ids.set(m[1].toUpperCase(), String(sid || ''))
  }
  for (const key of Object.keys(prefs.overrides || {})) {
    const m = /:group:([0-9A-Fa-f]{32})$/.exec(key)
    if (m && !ids.has(m[1].toUpperCase())) ids.set(m[1].toUpperCase(), '')
  }
  return ids
}

async function fetchGroupListOnce() {
  const prefs = readJson(PREFS_FILE) || {}
  const groupIds = [...collectGroupIds(prefs)].slice(0, GROUP_LIST_MAX)
  if (groupIds.length === 0) return []
  const titles = new Map(listQQSessions().map((s) => [s.id, s.title]))
  return await Promise.all(groupIds.map(async ([openid, sid]) => {
    const info = await getGroupInfo(openid)
    const local = sid ? titles.get(sid) || '' : ''
    return {
      title: (info && info.group_name) || local || '群 ' + openid.slice(-6),
      subtitle: openid,
      trailing: info && info.member_count ? String(info.member_count) : '',
    }
  }))
}

export async function fetchGroupList() {
  const cached = cacheGet('groups', GROUP_CACHE_MS)
  if (cached) return { ok: true, value: cached }
  try {
    const rows = await fetchGroupListOnce()
    cacheSet('groups', rows)
    return { ok: true, value: rows }
  } catch {
    return { ok: false, value: [] }
  }
}

export function buildPersonaData() {
  const p = readPersona()
  const ready = personaReady()
  return {
    currentName: (p && p.name) || '未设置',
    stateText: ready ? '生效中' : '未启用',
    stateTone: ready ? 'good' : 'warn',
    scopeText: '仅 QQ 会话',
    ready,
    hint: ready ? '改动下一轮生效' : '先填名字和一句话人设，再保存',
    edit: {
      name: (p && p.name) || '',
      anchor: (p && p.anchor) || '',
      description: (p && p.description) || '',
      personality: (p && p.personality) || '',
      post_history_instructions: (p && p.post_history_instructions) || '',
    },
  }
}

function memoryView(stats) {
  if (!stats) {
    return {
      peopleCount: '0', totalCount: '0', latest: '读不到', latestText: '读不到记忆库 soul.db', rows: [],
    }
  }
  return {
    peopleCount: String(stats.peopleCount),
    totalCount: String(stats.totalCount),
    latest: stats.latestText ? clip(stats.latestText, 24) : '还没有记录',
    latestText: stats.latestText ? clip(stats.latestText, 200) : '还没有记录',
    rows: stats.rows.map((r) => ({ title: r.owner, subtitle: r.count + ' 条' })),
  }
}

const PANEL_OWNER = MASTER_OWNER

function displayOwner(id, en) {
  const s = String(id || '').replace(/^user:/, '').trim()
  if (!s) return ''
  return s === 'master' ? (en ? 'Master' : '管理员') : s
}

export function buildMemoryAdminData(opts = {}) {
  const en = String((opts && opts.locale) || '').startsWith('en')
  const t = (zh, eng) => (en ? eng : zh)
  const stats = memoryStats()
  const total = stats ? Number(stats.totalCount) || 0 : 0
  return {
    available: !!stats,
    ownerId: PANEL_OWNER,
    ownerLabel: displayOwner(PANEL_OWNER, en),
    count: String(total),
    rows: stats && Array.isArray(stats.rows) ? stats.rows.map((r) => ({
      title: displayOwner(r.owner, en),
      subtitle: (Number(r.count) || 0) + t(' 条', ' items'),
    })) : [],
    exportText: stats
      ? t(`共 ${total} 条，导出为 Markdown`, `${total} memories, exported as Markdown`)
      : t('记忆库不可读', 'Memory database unavailable'),
    purgeText: stats
      ? t('软删除，不再参与召回', 'Soft delete, no longer recalled')
      : t('记忆库不可读', 'Memory database unavailable'),
  }
}

function formatWhen(ts) {
  const t = Number(ts) || 0
  if (!t) return ''
  const d = new Date(t)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function buildRemindersData() {
  const empty = { rows: [], pendingCount: '0', nextAt: '' }
  let mod
  try { mod = await import('./reminders.js') } catch { return empty }
  try {
    const stats = typeof mod.reminderStats === 'function' ? mod.reminderStats() : null
    const raw = typeof mod.listRemindersFor === 'function' ? mod.listRemindersFor(PANEL_OWNER) : []
    const list = Array.isArray(raw) ? raw : []
    const rows = list.filter((r) => r && typeof r === 'object').map((r) => {
      const when = typeof mod.describeTime === 'function' ? mod.describeTime(r.dueAt) : formatWhen(r.dueAt)
      const reason = clip(r.reason || '提醒', 40)
      const kind = r.channel === 'group' ? '群提醒' : r.channel === 'c2c' ? '私聊提醒' : 'QQ 提醒'
      return {
        title: (when ? when + ' · ' : '') + reason,
        subtitle: '#' + r.id + ' · ' + kind,
        icon: 'alarm',
        action: { id: 'cancelReminder', args: { id: r.id } },
      }
    })
    const first = list.find((r) => r && Number(r.dueAt))
    const next = stats && stats.nextAt ? stats.nextAt : (first && first.dueAt)
    const nextAt = next ? (typeof mod.describeTime === 'function' ? mod.describeTime(next) : formatWhen(next)) : ''
    return {
      rows,
      pendingCount: String(stats ? Number(stats.pending) || 0 : rows.length),
      nextAt,
    }
  } catch { return empty }
}

export async function buildDiagReport() {
  try {
    const mod = await import('./features/diag-report.js')
    if (!mod || typeof mod.buildReport !== 'function') return null
    const r = await mod.buildReport()
    return r && r.file ? { file: String(r.file), bytes: Number(r.bytes) || 0 } : null
  } catch { return null }
}

function buildSetupRows(configured) {
  if (configured) return []
  return [
    { title: '去配置', subtitle: 'App 设置 › 插件 › QQ 机器人，填 AppID 和密钥', icon: 'settings', tone: 'warn', action: 'openSetup' },
  ]
}

function buildGateRows() {
  if (masterOpenid()) return []
  const rows = [{ title: '还没设置管理员', subtitle: '在群里 @ 机器人后，把 OpenID 填进配置', tone: 'warn', icon: 'user' }]
  const latest = listQQSessions()[0]
  if (!latest) return rows
  const seen = new Set()
  for (const r of readChatLog(latest.id, 8)) {
    if (!r.openid || seen.has(r.openid)) continue
    seen.add(r.openid)
    rows.push({ title: r.who || '群友', subtitle: r.openid })
  }
  return rows
}

export async function collectAll() {
  const issues = []
  const status = await getStatus().catch(() => ({ configured: false, appId: '' }))
  if (!status.configured) issues.push('官方 bot 没绑定，去 App 设置页连接')

  const persona = buildPersonaData()
  const stats = memoryStats()
  if (!stats) issues.push('读不到记忆库 soul.db')

  const groupsRes = await fetchGroupList().catch(() => ({ ok: false, value: [] }))
  const rows = groupsRes.ok ? groupsRes.value : []
  if (!groupsRes.ok) issues.push('群列表没取到')

  const loginText = status.configured ? '官方机器人已绑定' : '官方机器人未绑定'

  return {
    setupRows: buildSetupRows(status.configured),
    selfId: status.appId || '未绑定',
    groupCount: String(rows.length),
    loginText,
    loginTone: status.configured ? 'good' : 'bad',
    rows,
    hint: rows.length ? '官方 bot 互动过的群' : '还没有群跟官方 bot 说过话',
    persona,
    masterText: masterOpenid() ? '已设置' : '未设置',
    gateRows: buildGateRows(),
    memory: memoryView(stats),
    workspace: buildWorkspaceData(),
    reminders: await buildRemindersData(),
    issueRows: issues.slice(0, ISSUE_MAX).map((text) => ({ title: text, tone: 'warn' })),
  }
}
