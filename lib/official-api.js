import { readFileSync } from 'node:fs'
import {
  CREDENTIAL_PATHS, TOKEN_URL, API_BASE, GROUP_API_BASE, OPENID_MAP_FILE,
  MAX_MESSAGE_LEN, TOKEN_TTL_MS, CREDS_TTL_MS, TOKEN_TIMEOUT_MS, API_TIMEOUT_MS,
  GROUP_TIMEOUT_MS, SEND_MAX_RETRIES, SEND_BACKOFF_MS, SEND_MIN_INTERVAL_MS,
} from './config.js'
import { nextSeq } from './msg-seq.js'

const PATCH_PATHS = CREDENTIAL_PATHS
const SEND_TIMEOUT_MS = Math.max(API_TIMEOUT_MS, 5000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const RETRY_STATUS = new Set([429, 500, 502, 503, 504])
const RETRY_CODES = new Set([22009, 304082, 304083])
const DEDUP_CODES = new Set([40054005])

let tokenCache = { token: '', key: '', at: 0, ttl: TOKEN_TTL_MS }
let credsCache = { value: null, at: 0 }

const credKey = (c) => (c ? c.appId + ':' + c.appSecret : '')

export function readCredentials() {
  const now = Date.now()
  if (credsCache.value && now - credsCache.at < CREDS_TTL_MS) return credsCache.value
  let value = null
  for (const path of PATCH_PATHS) {
    try {
      const txt = readFileSync(path, 'utf8')
      const seg = txt.slice(txt.indexOf('- id: im-qqbot'))
      if (!seg) continue
      const appId = /appId:\s*['"]?([A-Za-z0-9]+)['"]?/.exec(seg)?.[1]
      const appSecret = /appSecret:\s*['"]?([A-Za-z0-9+/=_-]+)['"]?/.exec(seg)?.[1]
      if (appId && appSecret) { value = { appId, appSecret }; break }
    } catch {}
  }
  if (!value) {
    const appId = String(process.env.QQBOT_APPID || '')
    const appSecret = String(process.env.QQBOT_SECRET || '')
    if (appId && appSecret) value = { appId, appSecret }
  }
  credsCache = { value, at: now }
  return value
}

export async function accessToken(force) {
  const c = readCredentials()
  if (!c) throw new Error('没读到官方 QQ 机器人凭据（appId/appSecret），请先在设置里绑定官方 bot')
  const key = credKey(c)
  if (!force && tokenCache.token && tokenCache.key === key && Date.now() - tokenCache.at < tokenCache.ttl) {
    return tokenCache.token
  }
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId: c.appId, clientSecret: c.appSecret }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || !j.access_token) {
    throw new Error('官方 QQ 机器人鉴权失败（HTTP ' + r.status + '），检查 appId/appSecret')
  }
  const life = Number(j.expires_in) > 0 ? Number(j.expires_in) * 1000 : TOKEN_TTL_MS
  const ttl = Math.max(60_000, Math.min(TOKEN_TTL_MS, life - 5 * 60_000))
  tokenCache = { token: j.access_token, key, at: Date.now(), ttl }
  return tokenCache.token
}

function backoff(attempt, retryAfterSec) {
  if (retryAfterSec > 0) return Math.min(30000, retryAfterSec * 1000)
  const base = Math.max(100, SEND_BACKOFF_MS) * 2 ** attempt
  return Math.round(base * (1 + Math.random() * 0.25))
}

let lastSendAt = 0
async function paceSend() {
  if (!SEND_MIN_INTERVAL_MS) return
  const wait = lastSendAt + SEND_MIN_INTERVAL_MS - Date.now()
  if (wait > 0) await sleep(wait)
  lastSendAt = Date.now()
}

export async function api(path, body, method, opts) {
  const url = API_BASE + path
  const init = {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout((opts && opts.timeoutMs) || API_TIMEOUT_MS),
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  let attempt = 0
  let refreshed = false
  for (;;) {
    init.headers.Authorization = 'QQBot ' + await accessToken(refreshed)
    let r = null
    let data = null
    try {
      r = await fetch(url, init)
      const text = await r.text().catch(() => '')
      try { data = text ? JSON.parse(text) : null } catch { data = text }
    } catch (e) {
      if (attempt < SEND_MAX_RETRIES) { await sleep(backoff(attempt)); attempt++; continue }
      const why = e && e.name === 'TimeoutError' ? '超时' : String((e && e.message) || e)
      throw new Error('官方接口请求失败 ' + path + '：' + why)
    }
    const raw = data && typeof data === 'object' ? (data.code ?? data.err_code) : undefined
    const code = Number(raw) || 0
    if (r.ok && !code) return data
    if (r.status === 401 && !refreshed) { refreshed = true; continue }
    if (DEDUP_CODES.has(code) && attempt > 0) return data
    if ((RETRY_STATUS.has(r.status) || RETRY_CODES.has(code)) && attempt < SEND_MAX_RETRIES) {
      const ra = Number(r.headers && r.headers.get && r.headers.get('retry-after')) || 0
      await sleep(backoff(attempt, ra))
      attempt++
      continue
    }
    const msg = data && (data.message || data.msg)
    throw new Error('官方接口调用失败 ' + path + '：HTTP ' + r.status + (code ? ' code=' + code : '') + (msg ? ' ' + String(msg).slice(0, 120) : ''))
  }
}

export function resolveTarget(target, map) {
  const s = String(target || '').trim()
  let scope = 'c2c'
  let id = s
  if (s.startsWith('group:')) { scope = 'group'; id = s.slice(6) }
  else if (s.startsWith('private:')) { scope = 'c2c'; id = s.slice(8) }
  else if (s.startsWith('c2c:')) { scope = 'c2c'; id = s.slice(4) }
  else if (s.startsWith('guild:')) { scope = 'group'; id = s.slice(6) }
  if (!id) throw new Error('target 不能为空，写成 group:<群OpenID> 或 private:<用户OpenID>')
  if (/^\d+$/.test(id)) {
    const mapped = map && (map[id] || map[scope + ':' + id])
    if (!mapped) throw new Error('官方 bot 用 OpenID，不认 QQ 号 ' + id + '；请传 group:<群OpenID>/private:<用户OpenID> 或配置 qqToOpenid 映射')
    id = String(mapped)
  }
  return { scope, targetId: id }
}

export function messagePath(scope, targetId) {
  return scope === 'group'
    ? '/v2/groups/' + encodeURIComponent(targetId) + '/messages'
    : '/v2/users/' + encodeURIComponent(targetId) + '/messages'
}

export async function sendText(target, text, map, opts) {
  const { scope, targetId } = resolveTarget(target, map)
  const content = String(text || '').slice(0, MAX_MESSAGE_LEN)
  if (!content) throw new Error('text 不能为空')
  await paceSend()
  const body = {
    msg_type: 2,
    markdown: { content },
  }
  const msgId = opts && opts.msgId ? String(opts.msgId) : ''
  if (msgId) {
    body.msg_id = msgId
    body.msg_seq = Number(opts.msgSeq) || nextSeq(msgId) || 1
  }
  return await api(messagePath(scope, targetId), body, 'POST', { timeoutMs: SEND_TIMEOUT_MS })
}

export async function sendMedia(target, fileInfo, map, opts) {
  const { scope, targetId } = resolveTarget(target, map)
  await paceSend()
  const body = {
    msg_type: 7,
    content: ' ',
    media: { file_info: String(fileInfo || '') },
  }
  const msgId = opts && opts.msgId ? String(opts.msgId) : ''
  if (msgId) {
    body.msg_id = msgId
    body.msg_seq = Number(opts.msgSeq) || nextSeq(msgId) || 1
  }
  return await api(messagePath(scope, targetId), body, 'POST', { timeoutMs: SEND_TIMEOUT_MS })
}

export async function recallMessage(target, messageId, map) {
  const { scope, targetId } = resolveTarget(target, map)
  return await api(messagePath(scope, targetId) + '/' + encodeURIComponent(String(messageId)), undefined, 'DELETE')
}

export async function uploadMedia(target, fileType, fileDataBase64, fileName, map) {
  const { scope, targetId } = resolveTarget(target, map)
  const path = scope === 'group'
    ? '/v2/groups/' + encodeURIComponent(targetId) + '/files'
    : '/v2/users/' + encodeURIComponent(targetId) + '/files'
  const body = {
    file_type: Number(fileType) || 1,
    srv_send_msg: false,
    file_data: String(fileDataBase64 || ''),
  }
  if (fileType === 4 && fileName) body.file_name = String(fileName).slice(0, 128)
  return await api(path, body, 'POST')
}

export function readOpenidMap(config) {
  const raw = config && config.qqToOpenid
  if (raw && typeof raw === 'object') return raw
  try {
    return JSON.parse(readFileSync(OPENID_MAP_FILE, 'utf8'))
  } catch { return {} }
}

export async function getGroupInfo(groupOpenid) {
  const oid = String(groupOpenid || '')
  if (!oid) return null
  let token = ''
  try { token = await accessToken() } catch { return null }
  if (!token) return null
  try {
    const r = await fetch(GROUP_API_BASE + '/v2/groups/' + encodeURIComponent(oid) + '/info', {
      headers: { Authorization: 'QQBot ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(GROUP_TIMEOUT_MS),
    })
    if (!r.ok) return null
    const j = await r.json().catch(() => null)
    if (!j) return null
    return {
      group_name: String(j.group_name || ''),
      member_count: Number(j.group_member_num || 0),
    }
  } catch { return null }
}
