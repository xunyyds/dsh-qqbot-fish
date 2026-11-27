// 诊断数据：凭据、官方 API 连通性、日志尾部。
import { statSync } from 'node:fs'
import { tailLog, lastError, STACK_LOG } from '../stack.js'
import { readCredentials } from '../official-api.js'

const LOG_CACHE_MS = 10000
const LOG_LINES = 10

let diagCache = { at: 0, value: null }

export async function collectDiag() {
  if (diagCache.value && Date.now() - diagCache.at < LOG_CACHE_MS) return diagCache.value

  const creds = readCredentials()
  const hasCreds = !!(creds && creds.appId && creds.appSecret)
  let apiOk = false
  let apiNote = ''
  if (hasCreds) {
    try {
      const { accessToken } = await import('../official-api.js')
      await accessToken()
      apiOk = true
    } catch (e) {
      apiNote = String((e && e.message) || e).slice(0, 60)
    }
  }

  const rows = [
    hasCreds
      ? { title: '凭据', subtitle: '已绑定 appId ' + String(creds.appId).slice(0, 4) + '****', tone: 'good' }
      : { title: '凭据', subtitle: '没绑定，去 App 设置页连接官方 bot', tone: 'warn' },
    hasCreds
      ? (apiOk ? { title: '官方接口', subtitle: '连通', tone: 'good' } : { title: '官方接口', subtitle: '连不上：' + apiNote, tone: 'bad' })
      : { title: '官方接口', subtitle: '等凭据', tone: 'muted' },
  ]

  let logRows = []
  try { logRows = tailLog(STACK_LOG, LOG_LINES).map((l) => ({ title: l.slice(0, 80), subtitle: '' })) } catch {}
  const err = lastError(STACK_LOG)

  const value = {
    ports: [],
    rows,
    logRows,
    logLines: [],
    lastError: err || '',
    errorText: err ? '日志最近一条错误：' + err.slice(0, 60) : '',
    errorTone: err ? 'bad' : 'good',
    updatedAt: Date.now(),
  }
  diagCache = { at: Date.now(), value }
  return value
}
