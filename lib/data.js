// 面板数据：官方 bot 状态、群列表、人设、记忆。视图只读这里拼出来的 JSON。
import { readFileSync } from 'node:fs'
import { getGroupInfo } from './official-api.js'
import { readPersona, personaReady, memoryStats, masterOpenid } from './soul.js'
import { listQQSessions, readChatLog } from './session-log.js'
import { PREFS_FILE, GROUP_LIST_MAX, STATUS_CACHE_MS, GROUP_CACHE_MS, ISSUE_MAX, MEMORY_ROW_MAX } from './config.js'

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

// ── 官方 bot 状态 ──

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

// ── 群列表：官方 bot 互动过的群（prefs 记录 + 官方 API 补群名） ──

/**
 * 从 model-prefs.json 里抠群 OpenID。
 * 官方插件把 QQ 会话记在 sessionIds / overrides 里，键形如
 * `qqbot:<appid>:group:<群OpenID>`（c2c 的键跳过），这里只认这种键。
 */
function collectGroupIds(prefs) {
  const ids = new Map() // 群 OpenID → 本地会话 id（用来兜底群名）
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
  // 并发查群信息：单个群失败只是少个群名，不影响整页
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

// ── 人设（读的是 character-card v2，写走 soul.js 的 writePersona） ──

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
    // 表单初值：字段名与 character-card v2 一致，anchor 对应 extensions.fish_soul.anchor
    edit: {
      name: (p && p.name) || '',
      anchor: (p && p.anchor) || '',
      description: (p && p.description) || '',
      personality: (p && p.personality) || '',
      post_history_instructions: (p && p.post_history_instructions) || '',
    },
  }
}

// ── 记忆（soul.db 只读，交给 soul.js 统一打开） ──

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

// 面板是老大看的；记忆和提醒的 ownerId 统一是 user:master（见 memory.js）
const PANEL_OWNER = 'user:master'

// ── 记忆管理：导出 / 清空按钮旁边的说明数据 ──

/** 把内部 ownerId 翻成人能看懂的名字（`user:master` → 老大 / Master）。 */
function displayOwner(id, en) {
  const s = String(id || '').replace(/^user:/, '').trim()
  if (!s) return ''
  return s === 'master' ? (en ? 'Master' : '老大') : s
}

/**
 * 记忆管理区的展示数据：当前说话人名下的记忆列表 + 导出/清空的操作提示。
 * 这里只读不写：真正的导出/清空由面板动作调用 memory-admin.js，结果再由动作层提示。
 * memory-admin 没装好或库打不开时返回空结构，不 throw。
 */
export async function buildMemoryAdminData(ownerId = PANEL_OWNER, opts = {}) {
  if (ownerId && typeof ownerId === 'object') {
    opts = ownerId
    ownerId = PANEL_OWNER
  }
  const owner = String(ownerId || PANEL_OWNER)
  const en = String((opts && opts.locale) || '').startsWith('en')
  const t = (zh, eng) => (en ? eng : zh)
  const empty = {
    available: false,
    ownerId: owner,
    ownerLabel: displayOwner(owner, en),
    count: '0',
    rows: [],
    exportText: t('记忆管理模块没装好，暂时不能导出', 'Memory admin module unavailable, cannot export now'),
    purgeText: t('记忆管理模块没装好，暂时不能清空', 'Memory admin module unavailable, cannot clear now'),
  }
  try {
    const mod = await import('./memory-admin.js')
    if (!mod || typeof mod.memoryOf !== 'function') return empty
    const list = mod.memoryOf(owner, { limit: MEMORY_ROW_MAX })
    const rows = (Array.isArray(list) ? list : []).map((r) => ({
      title: clip(r.content, 80),
      subtitle: '#' + r.id + ' · ' + String(r.kind || 'fact') + ' · ' + String(Number(r.importance) || 1),
    }))
    return {
      available: true,
      ownerId: owner,
      ownerLabel: displayOwner(owner, en),
      count: String(rows.length),
      rows,
      exportText: t('会把这个人的全部记忆导出成 markdown，放到数据目录的 exports 下', 'Exports all memories of this person as Markdown under exports/ in the data directory'),
      purgeText: t('清空会把这个人的记忆软删除，不再参与召回', 'Clearing soft-deletes this person’s memories so they stop being recalled'),
    }
  } catch { return empty }
}

// ── 提醒（lib/reminders.js 由提醒模块维护，动态 import 兜底） ──

function formatWhen(ts) {
  const t = Number(ts) || 0
  if (!t) return ''
  const d = new Date(t)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 面板用的提醒数据：全局待发数 + 最近到期时间 + 老大自己的待发列表。
 * 提醒模块没装好、库打不开、字段缺失都退化成空结构。
 */
async function buildRemindersData() {
  const empty = { rows: [], pendingCount: '0', nextAt: '' }
  let mod
  try { mod = await import('./reminders.js') } catch { return empty }
  try {
    const stats = typeof mod.reminderStats === 'function' ? mod.reminderStats() : null
    const raw = typeof mod.listRemindersFor === 'function' ? mod.listRemindersFor(PANEL_OWNER) : []
    const list = Array.isArray(raw) ? raw : []
    const rows = list.map((r) => {
      const when = typeof mod.describeTime === 'function' ? mod.describeTime(r.dueAt) : formatWhen(r.dueAt)
      const reason = clip(r.reason || '提醒', 40)
      const kind = r.channel === 'group' ? '群提醒' : '私聊提醒'
      return {
        title: (when ? when + ' · ' : '') + reason,
        subtitle: '#' + r.id + ' · ' + kind,
        icon: 'alarm',
        // 列表行点一下就取消；args 由数据层带，视图不用知道 id
        action: { id: 'cancelReminder', args: { id: r.id } },
      }
    })
    const next = stats && stats.nextAt ? stats.nextAt : (list[0] && list[0].dueAt)
    const nextAt = next ? (typeof mod.describeTime === 'function' ? mod.describeTime(next) : formatWhen(next)) : ''
    return {
      rows,
      pendingCount: String(stats ? Number(stats.pending) || 0 : rows.length),
      nextAt,
    }
  } catch { return empty }
}

// ── 报障包（lib/features/diag-report.js 可能没装，动态 import 兜底） ──

/** 生成报障包：成功返回 { file, bytes }，模块缺失或生成失败返回 null。 */
export async function buildDiagReport() {
  try {
    const mod = await import('./features/diag-report.js')
    if (!mod || typeof mod.buildReport !== 'function') return null
    const r = await mod.buildReport()
    return r && r.file ? { file: String(r.file), bytes: Number(r.bytes) || 0 } : null
  } catch { return null }
}

// ── 配置引导 ──

/** 配置引导条目：配置正确时返回空数组，概览页那块就整块消失。 */
function buildSetupRows(configured) {
  if (configured) return []
  return [
    { title: '去配置', subtitle: 'App 设置 › 插件 › QQ 机器人，填 AppID 和密钥', icon: 'settings', tone: 'warn', action: 'openSetup' },
  ]
}

// ── 门禁引导：还没设老大时，把群里最近说话人的 OpenID 列出来给人 copy ──

function buildGateRows() {
  if (masterOpenid()) return []
  const rows = [{ title: '还没设置老大', subtitle: '在群里 @ 机器人说句话，再把自己的 OpenID 填进配置', tone: 'warn', icon: 'user' }]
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

// ── 汇总 ──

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
    reminders: await buildRemindersData(),
    issueRows: issues.slice(0, ISSUE_MAX).map((text) => ({ title: text, tone: 'warn' })),
  }
}
