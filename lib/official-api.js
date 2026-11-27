// 官方 QQ 机器人 REST 客户端。
//
// 旧 local-qq-panel 的 qq_* 工具走 http://127.0.0.1:8641 的 NapCat 中继；官方 bot
// 接管后这条链路不存在了，所以那些工具全是空壳。这里改为直接用官方 OpenAPI：
// 凭据从 profile 的 cordis.patch.yml 读取（与 dsh-qqbot 绑定流程写入的位置一致），
// access_token 用官方 /app/getAppAccessToken 获取并缓存，请求头按官方规范 Authorization: QQBot <token>。
//
// 重要：官方 bot 用 OpenID，不是 QQ 号。target 优先写 group:<group_openid> /
// private:<user_openid>；只有在配置了显式映射时数字 QQ 号才会被接受。
import { readFileSync } from 'node:fs'

const PATCH_PATHS = [
  '/root/.dsh/profiles/web/cordis.patch.yml',
  '/root/.dsh/profiles/desktop/cordis.patch.yml',
]

// 允许通过环境变量覆盖 profile 路径（在不同主机部署时有用）
if (process.env.DSH_PROFILE_DIR) {
  PATCH_PATHS.unshift(process.env.DSH_PROFILE_DIR + '/cordis.patch.yml')
}

const TOKEN_URL = 'https://api.bot.qq.com/app/getAppAccessToken'
// 官方 dsh-qqbot bootstrap 把 bot 的 baseUrl 设为 api.bot.qq.com；与官方实例保持一致。
const API_BASE = String(process.env.QQBOT_BASE_URL || 'https://api.bot.qq.com').replace(/\/+$/, '')
const TOKEN_TTL_MS = 90 * 60 * 1000

let tokenCache = { token: '', appId: '', at: 0 }
let credsCache = { value: null, at: 0 }
const CREDS_TTL_MS = 5000

/** 从 profile patch 里读 im-qqbot 的 appId/appSecret；不写日志、不回传密钥。 */
export function readCredentials() {
  const now = Date.now()
  if (credsCache.value && now - credsCache.at < CREDS_TTL_MS) return credsCache.value
  let value = null
  for (const path of PATCH_PATHS) {
    try {
      const txt = readFileSync(path, 'utf8')
      const seg = txt.slice(txt.indexOf('- id: im-qqbot'))
      if (!seg) continue
      const appId = /appId:\s*['"]?(\d+)['"]?/.exec(seg)?.[1]
      const appSecret = /appSecret:\s*['"]?([A-Za-z0-9]+)['"]?/.exec(seg)?.[1]
      if (appId && appSecret) { value = { appId, appSecret }; break }
    } catch {}
  }
  if (!value) {
    // 环境变量兜底（与插件 cordis.patch.yml 的 __FROM_ENV__ 语义一致）
    const appId = String(process.env.QQBOT_APPID || '')
    const appSecret = String(process.env.QQBOT_SECRET || '')
    if (appId && appSecret) value = { appId, appSecret }
  }
  credsCache = { value, at: now }
  return value
}

/** 让配置热重载后能立刻重新读凭据。 */
export function clearCredentialCache() {
  credsCache = { value: null, at: 0 }
  tokenCache = { token: '', appId: '', at: 0 }
}

/** 取 access_token；官方 token 两小时有效，这里提前 90 分钟缓存。 */
export async function accessToken() {
  const c = readCredentials()
  if (!c) throw new Error('没读到官方 QQ 机器人凭据（appId/appSecret），请先在设置里绑定官方 bot')
  if (tokenCache.token && tokenCache.appId === c.appId && Date.now() - tokenCache.at < TOKEN_TTL_MS) return tokenCache.token
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId: c.appId, clientSecret: c.appSecret }),
    signal: AbortSignal.timeout(5000),
  })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || !j.access_token) {
    throw new Error('官方 QQ 机器人鉴权失败（HTTP ' + r.status + '），检查 appId/appSecret')
  }
  tokenCache = { token: j.access_token, appId: c.appId, at: Date.now() }
  return tokenCache.token
}

/** 调官方 REST：api(path) 是 GET，api(path, body, 'POST') 可发消息。 */
export async function api(path, body, method) {
  const token = await accessToken()
  const init = {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { Authorization: 'QQBot ' + token, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10000),
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  const r = await fetch(API_BASE + path, init)
  const text = await r.text().catch(() => '')
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!r.ok) {
    const code = data && (data.code ?? data.err_code)
    const msg = data && (data.message || data.msg)
    throw new Error('官方接口调用失败 ' + path + '：HTTP ' + r.status + (code ? ' code=' + code : '') + (msg ? ' ' + String(msg).slice(0, 120) : ''))
  }
  return data
}

/**
 * 解析工具里的 target：group:<openid> / private:<openid>。
 * 也接受纯 openid（默认按私聊）和显式映射表（QQ 号 → OpenID），避免误把 QQ 号当 OpenID。
 */
export function resolveTarget(target, map) {
  const s = String(target || '').trim()
  let scope = 'c2c'
  let id = s
  if (s.startsWith('group:')) { scope = 'group'; id = s.slice(6) }
  else if (s.startsWith('private:')) { scope = 'c2c'; id = s.slice(8) }
  else if (s.startsWith('c2c:')) { scope = 'c2c'; id = s.slice(4) }
  else if (s.startsWith('guild:')) { scope = 'group'; id = s.slice(6) }
  if (!id) throw new Error('target 不能为空，写成 group:<群OpenID> 或 private:<用户OpenID>')
  // 纯数字一律视为 QQ 号：必须查映射，绝不猜成 OpenID
  if (/^\d+$/.test(id)) {
    const mapped = map && (map[id] || map[scope + ':' + id])
    if (!mapped) throw new Error('官方 bot 用 OpenID，不认 QQ 号 ' + id + '；请传 group:<群OpenID>/private:<用户OpenID> 或配置 qqToOpenid 映射')
    id = String(mapped)
  }
  return { scope, targetId: id }
}

/** 官方消息路径：私聊 /v2/users/{openid}/messages，群 /v2/groups/{openid}/messages。 */
export function messagePath(scope, targetId) {
  return scope === 'group'
    ? '/v2/groups/' + encodeURIComponent(targetId) + '/messages'
    : '/v2/users/' + encodeURIComponent(targetId) + '/messages'
}

/** 发一条文本消息（markdown 内容）。主动消息需要官方主动推送权限。 */
export async function sendText(target, text, map, opts) {
  const { scope, targetId } = resolveTarget(target, map)
  const content = String(text || '').slice(0, 4500)
  if (!content) throw new Error('text 不能为空')
  const body = {
    msg_type: 2, // markdown
    markdown: { content },
  }
  if (opts && opts.msgId) body.msg_id = String(opts.msgId)
  return await api(messagePath(scope, targetId), body, 'POST')
}

/** 发一条富媒体消息（图片/文件需先 uploadMedia 拿 file_info）。官方 msg_type=7。 */
export async function sendMedia(target, fileInfo, map, opts) {
  const { scope, targetId } = resolveTarget(target, map)
  const body = {
    msg_type: 7,
    media: { file_info: String(fileInfo || '') },
  }
  if (opts && opts.msgId) body.msg_id = String(opts.msgId)
  return await api(messagePath(scope, targetId), body, 'POST')
}

/** 撤回机器人发出的一条消息。官方只支持撤回 bot 自己的消息。 */
export async function recallMessage(target, messageId, map) {
  const { scope, targetId } = resolveTarget(target, map)
  return await api(messagePath(scope, targetId) + '/' + encodeURIComponent(String(messageId)), undefined, 'DELETE')
}

/**
 * 上传小文件/图片到官方 QQ，返回 file_info。
 * fileType：1=图片 2=视频 3=语音 4=文件（与 SDK MediaFileType 一致）。
 * 官方单次小文件上传上限约 5MB；超过请走分片上传，本插件不做。
 */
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

/** 读取配置里的 QQ 号→OpenID 映射（可选）。 */
export function readOpenidMap(config) {
  const raw = config && config.qqToOpenid
  if (raw && typeof raw === 'object') return raw
  try {
    return JSON.parse(readFileSync('/root/.dsh/fish-soul/qq-to-openid.json', 'utf8'))
  } catch { return {} }
}
