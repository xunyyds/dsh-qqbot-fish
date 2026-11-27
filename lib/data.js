// 面板数据：官方 bot 状态、群列表、人设、记忆。
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { groupInfo } from './qqbot-groups.mjs'

const PREFS_FILE = '/root/.dsh-qqbot/model-prefs.json'
const PERSONA_FILE = '/root/.dsh/fish-soul/persona.json'
const SOUL_DB = '/root/.dsh/fish-soul/soul.db'

const TTL = { prefs: 8000, soul: 15000 }
const MAX_ISSUES = 6

let cache = {}
let soulCache = null
let soulErr = ''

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

export function clearLiveCache() { cache = {} }

// ── 官方 bot 状态 ──

export function readStatus() {
  const creds = readJson('/root/.dsh/profiles/web/cordis.patch.yml') // 非 JSON，专用读取在 official-api.js
  return null
}

export function buildLoginData() {
}

export async function getStatus() {
  const cached = cacheGet('status', TTL.prefs)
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

async function fetchGroupListOnce() {
  const prefs = readJson(PREFS_FILE)
  const ids = []
  const sessions = prefs && prefs.sessions
  if (sessions && typeof sessions === 'object') {
    for (const [k, v] of Object.entries(sessions)) {
      const m = /^group:/.exec(k)
      if (m && v && v.groupId) ids.push(String(v.groupId))
      else if (m) ids.push(k.slice(6))
    }
  }
  const rows = []
  for (const id of ids.slice(0, 20)) {
    const info = await groupInfo(id).catch(() => null)
    rows.push({
      title: info && info.group_name ? info.group_name : '群 ' + id.slice(-6),
      subtitle: id,
      trailing: info && info.member_count ? String(info.member_count) : '',
    })
  }
  return rows
}

export async function fetchGroupList() {
  const cached = cacheGet('groups', 15000)
  if (cached) return { ok: true, value: cached }
  try {
    const rows = await fetchGroupListOnce()
    cacheSet('groups', rows)
    return { ok: true, value: rows }
  } catch (e) {
    return { ok: false, value: [] }
  }
}

// ── 人设 ──

export function readPersonaStore() {
  const raw = readJson(PERSONA_FILE)
  if (!raw || typeof raw !== 'object') return { enabled: false, current: '', fields: {}, personas: [] }
  return {
    enabled: raw.enabled !== false,
    current: String(raw.current || raw.name || ''),
    fields: raw.fields && typeof raw.fields === 'object' ? raw.fields : {},
    personas: Array.isArray(raw.personas) ? raw.personas : [],
  }
}

export function writePersonaStore(store) {
  mkdirSync(dirname(PERSONA_FILE), { recursive: true })
  try {
    copyFileSync(PERSONA_FILE, PERSONA_FILE + '.bak')
  } catch {}
  writeFileSync(PERSONA_FILE, JSON.stringify(store, null, 2) + '\n')
}

export function buildPersonaData(store) {
  const enabled = store.enabled !== false
  const fields = store.fields && Object.keys(store.fields).length ? store.fields : null
  return {
    currentName: store.current || '未设置',
    stateText: enabled && fields ? '生效中' : '未启用',
    stateTone: enabled && fields ? 'good' : 'warn',
    scopeText: '全局',
    count: String(store.personas ? store.personas.length : 0),
    enabled,
    rows: [],
    hint: enabled && fields ? '改动下一轮生效' : '先在表单里填名字和一句话人设',
    edit: { ...fields },
  }
}

// ── 记忆（soul.db 只读） ──

let soulDb = null
let soulStamp = ''

async function openSoul() {
  let stamp = ''
  try { stamp = String(statSync(SOUL_DB).mtimeMs) } catch { return null }
  if (soulDb && soulStamp === stamp) return soulDb
  try {
    const { DatabaseSync } = await import('node:sqlite')
    soulDb = new DatabaseSync(SOUL_DB, { readOnly: true })
    soulStamp = stamp
    return soulDb
  } catch { return null }
}

export async function readSoulMemory() {
  const db = await openSoul()
  if (!db) return null
  try {
    const people = db.prepare('SELECT COUNT(DISTINCT owner_id) AS n FROM memory WHERE status = ?').get('active')
    const total = db.prepare('SELECT COUNT(*) AS n FROM memory WHERE status = ?').get('active')
    const latest = db.prepare('SELECT content, created_at FROM memory WHERE status = ? ORDER BY id DESC LIMIT 1').get('active')
    const rows = db.prepare('SELECT owner_id, COUNT(*) AS n FROM memory WHERE status = ? GROUP BY owner_id ORDER BY n DESC LIMIT 8').all('active')
    const value = {
      peopleCount: String(people ? people.n : 0),
      totalCount: String(total ? total.n : 0),
      latest: latest ? String(latest.content).slice(0, 24) : '还没有记录',
      latestText: latest ? String(latest.content).slice(0, 200) : '还没有记录',
      rows: rows.map((r) => ({ title: String(r.owner_id), subtitle: String(r.n) + ' 条' })),
    }
    soulCache = value
    soulErr = ''
    return value
  } catch (e) {
    soulErr = String((e && e.message) || e).slice(0, 80)
    return soulCache
  }
}

export function soulReadError() { return soulErr }

export function buildMemoryData(data) {
  if (!data) {
    return {
      peopleCount: '0', totalCount: '0', latest: '读不到', latestText: '读不到记忆库 soul.db', rows: [],
    }
  }
  return data
}

// ── 门禁概览 ──

function buildGrantData() {
  return { count: '内存门禁', tone: 'info', rows: [{ title: '触发者', subtitle: '每轮由官方插件登记，轮次结束丢弃' }] }
}

// ── 汇总 ──

export async function collectAll() {
  const issues = []
  const status = await getStatus().catch(() => ({ configured: false, appId: '' }))
  if (!status.configured) issues.push('官方 bot 没绑定，去 App 设置页连接')

  const persona = buildPersonaData(readPersonaStore())
  const soul = await readSoulMemory().catch(() => null)
  if (!soul && soulErr) issues.push('读不到记忆库 soul.db')

  const groupsRes = await fetchGroupList().catch(() => ({ ok: false, value: [] }))
  const rows = groupsRes.ok ? groupsRes.value : []
  if (!groupsRes.ok) issues.push('群列表没取到')

  const loginText = status.configured ? '官方机器人已绑定' : '官方机器人未绑定'
  const loginTone = status.configured ? 'good' : 'bad'

  return {
    setupRequired: !status.configured,
    setupHint: status.configured ? '' : '还没绑定官方 QQ 机器人：点「去配置」到 App 设置页填 AppID 和密钥，配好后回来刷新。',
    setupTone: status.configured ? 'good' : 'warn',
    stateText: status.configured ? '已绑定' : '未绑定',
    tone: status.configured ? 'good' : 'bad',
    selfId: status.appId || '未绑定',
    groupCount: String(rows.length),
    loginText,
    loginTone,
    login: { hint: loginText, tone: loginTone, showQr: false, qrSrc: null, selfId: status.appId || '', online: status.configured, stateText: loginText, remaining: '', leftSec: 0, totalSec: 0 },
    rows,
    hint: rows.length ? '官方 bot 互动过的群' : '还没有群跟官方 bot 说过话',
    persona,
    memory: buildMemoryData(soul),
    grants: buildGrantData(),
    safety: { enabledText: '官方托管', enabledTone: 'info', modeLabel: '—', mode: 'log', ruleCount: '0', hitCount: '0', ruleNames: '', behaviorText: '', rows: [] },
    issues: issues.slice(0, MAX_ISSUES),
    updatedAt: Date.now(),
  }
}
