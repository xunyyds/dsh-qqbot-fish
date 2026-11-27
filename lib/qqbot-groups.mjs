// 官方 QQ 机器人群信息：从 profile 凭据拿 access_token，调官方 API 补群名/人数。
// 只读取 appId/appSecret 用于鉴权，不写日志、不回传密钥。任何失败都给兜底，绝不抛给面板。
import { readFileSync } from 'node:fs'

const PATCH = '/root/.dsh/profiles/web/cordis.patch.yml'
const TOKEN_URL = 'https://api.bot.qq.com/app/getAppAccessToken'
const API = 'https://api.sgroup.qq.com'

let cache = { at: 0, token: '', appId: '' }
const TOKEN_TTL = 90 * 60 * 1000

function creds() {
  try {
    const txt = readFileSync(PATCH, 'utf8')
    const seg = txt.slice(txt.indexOf('- id: im-qqbot'))
    const appId = /appId:\s*['"]?(\d+)['"]?/.exec(seg)?.[1]
    const appSecret = /appSecret:\s*['"]?([A-Za-z0-9]+)['"]?/.exec(seg)?.[1]
    if (appId && appSecret) return { appId, appSecret }
  } catch {}
  return null
}

async function accessToken() {
  const now = Date.now()
  if (cache.token && cache.appId && now - cache.at < TOKEN_TTL) return cache.token
  const c = creds()
  if (!c) return ''
  try {
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: c.appId, clientSecret: c.appSecret }),
      signal: AbortSignal.timeout(4000),
    })
    const j = await r.json()
    if (j && j.access_token) {
      cache = { at: now, token: j.access_token, appId: c.appId }
      return j.access_token
    }
  } catch {}
  return ''
}

/** 取群基本信息（群名/人数）；失败返回 null，由调用方兜底。 */
export async function groupInfo(groupOpenid) {
  const oid = String(groupOpenid || '')
  if (!oid) return null
  const token = await accessToken()
  if (!token) return null
  try {
    const r = await fetch(API + '/v2/groups/' + encodeURIComponent(oid) + '/info', {
      headers: { Authorization: 'QQBot ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(4000),
    })
    if (!r.ok) return null
    const j = await r.json()
    return {
      group_name: String(j.group_name || ''),
      member_count: Number(j.group_member_num || 0),
    }
  } catch {
    return null
  }
}
