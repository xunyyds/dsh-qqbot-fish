import { join } from 'node:path'

function env(name, fallback) {
  const v = process.env[name]
  return v && String(v).trim() ? String(v) : fallback
}

function envNum(name, fallback) {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function envList(name, fallback, sep = ':') {
  const raw = env(name, '')
  if (!raw) return fallback
  const list = raw.split(sep).map((s) => s.trim()).filter(Boolean)
  return list.length ? list : fallback
}

export const DSH_HOME = env('DSH_HOME', '/root/.dsh')

export const PROFILE = env('DSH_PROFILE', 'web')

export const PROFILE_DIR = env('DSH_PROFILE_DIR', join(DSH_HOME, 'profiles', PROFILE))

export const FISH_DATA_DIR = env('FISH_DATA_DIR', join(DSH_HOME, 'fish-soul'))

export const SOUL_DB = env('FISH_SOUL_DB', join(FISH_DATA_DIR, 'soul.db'))

export const PERSONA_FILE = env('FISH_PERSONA_FILE', join(FISH_DATA_DIR, 'persona.json'))

export const PERSONA_BACKUP = env('FISH_PERSONA_BACKUP', PERSONA_FILE + '.bak')

export const ADAPT_FILE = env('FISH_ADAPT_FILE', join(FISH_DATA_DIR, 'fish-adapt.json'))

export const LOCAL_CONFIG_FILE = env('QQBOT_FISH_CONFIG', join(FISH_DATA_DIR, 'qqbot-fish.json'))

export const BACKUP_DIR = env('QQBOT_BACKUP_DIR', join(FISH_DATA_DIR, 'backups'))
export const BACKUP_KEEP = envNum('QQBOT_BACKUP_KEEP', 7)

export const GROUP_PROMPT_FILE = env('QQBOT_GROUP_PROMPT_FILE', join(FISH_DATA_DIR, 'qqbot-groups.json'))

export const COMMANDS_FILE = env('QQBOT_COMMANDS_FILE', join(FISH_DATA_DIR, 'fish-commands.json'))

export const OPENID_MAP_FILE = env('FISH_OPENID_MAP_FILE', join(FISH_DATA_DIR, 'qq-to-openid.json'))

export const DEFAULT_WORKSPACE = join(DSH_HOME, 'dsh-qqbot-fish', 'workspace')

export let FISH_WORKSPACE = env('FISH_WORKSPACE', DEFAULT_WORKSPACE)

export const CHARACTER_ID = env('FISH_CHARACTER_ID', 'feiyu')

export let MASTER_OPENID = env('QQBOT_MASTER_OPENID', '').toUpperCase()

export const CREDENTIAL_PATHS = envList('DSH_CREDENTIAL_PATHS', [
  join(PROFILE_DIR, 'cordis.patch.yml'),
  join(DSH_HOME, 'profiles', 'desktop', 'cordis.patch.yml'),
])

export const SDK_PATHS = envList('QQBOT_SDK_PATHS', [
  '@tencent-connect/qqbot-nodejs',
  join(PROFILE_DIR, 'node_modules/@tencent-connect/qqbot-nodejs/dist/index.js'),
])

export const SESSION_MANAGER_PATHS = envList('QQBOT_SESSION_MANAGER_PATHS', [
  join(PROFILE_DIR, 'node_modules/@tencent-connect/dsh-qqbot/lib/session/session-manager.js'),
])

export const DSH_TOOLS_PATHS = envList('DSH_TOOLS_PATHS', [
  '/opt/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js',
  '/opt/dsh/node_modules/@deepseek-ai/dsh-tools/dist/index.js',
])

function sessionDirName(cwd) {
  const raw = String(cwd || '')
  const normalized = raw.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '')
  return '--' + normalized.replaceAll('/', '-').replaceAll(':', '-') + '--'
}
export let SESSIONS_DIR = env('DSH_SESSIONS_DIR', join(DSH_HOME, 'sessions', sessionDirName(FISH_WORKSPACE)))

export function setWorkspace(path) {
  const v = String(path || '').trim().replace(/^["']|["']$/g, '') || DEFAULT_WORKSPACE
  if (v === FISH_WORKSPACE) return false
  FISH_WORKSPACE = v
  SESSIONS_DIR = env('DSH_SESSIONS_DIR', join(DSH_HOME, 'sessions', sessionDirName(v)))
  return true
}

export const LOG_FILE = env('QQBOT_FISH_LOG', join(PROFILE_DIR, 'logs/qqbot.log'))

export const PREFS_FILE = env('DSH_QQBOT_PREFS_FILE', join(DSH_HOME, '..', '.dsh-qqbot/model-prefs.json'))

export const API_BASE = env('QQBOT_BASE_URL', 'https://api.bot.qq.com').replace(/\/+$/, '')

export const TOKEN_URL = env('QQBOT_TOKEN_URL', 'https://api.bot.qq.com/app/getAppAccessToken')

export const GROUP_API_BASE = env('QQBOT_GROUP_BASE_URL', 'https://api.sgroup.qq.com').replace(/\/+$/, '')

export const TOKEN_TTL_MS = envNum('QQBOT_TOKEN_TTL_MS', 90 * 60 * 1000)

export const CREDS_TTL_MS = envNum('QQBOT_CREDS_TTL_MS', 5000)

export const TOKEN_TIMEOUT_MS = envNum('QQBOT_TOKEN_TIMEOUT_MS', 5000)
export const API_TIMEOUT_MS = envNum('QQBOT_API_TIMEOUT_MS', 10000)
export const GROUP_TIMEOUT_MS = envNum('QQBOT_GROUP_TIMEOUT_MS', 4000)

export let MAX_MESSAGE_LEN = envNum('QQBOT_MAX_MESSAGE_LEN', 4000)

export const MAX_TEXT_BYTES = envNum('QQBOT_MAX_TEXT_BYTES', 2000)

export const MAX_TOOL_TEXT_LEN = envNum('QQBOT_MAX_TOOL_TEXT_LEN', 500)

export let MAX_UPLOAD_BYTES = envNum('QQBOT_MAX_UPLOAD_BYTES', 5 * 1024 * 1024)

export const SEND_MIN_INTERVAL_MS = envNum('QQBOT_SEND_MIN_INTERVAL_MS', 0) || 0

export const SEND_MAX_RETRIES = Number(process.env.QQBOT_SEND_MAX_RETRIES) >= 0
  ? Number(process.env.QQBOT_SEND_MAX_RETRIES)
  : 2
export const SEND_BACKOFF_MS = envNum('QQBOT_SEND_BACKOFF_MS', 500)

export const SESSION_PREFIX = env('QQBOT_SESSION_PREFIX', 'qqbot-')

export const GROUP_TITLE_PREFIX = env('QQBOT_GROUP_TITLE_PREFIX', 'QQ群')

export const SPEAKER_LINE_RE = /^\[(.+?) \(([0-9A-F]{32})\)\] (.*)$/

export const CHAT_LOG_SKIP_PREFIXES = envList('QQBOT_CHAT_LOG_SKIP', [
  '<system-reminder',
  'Current runtime context',
  'Time sampled',
  '[Automatically retrieved',
  '[Quoted message',
], '|')

export const SPLIT_MARKERS = envList('QQBOT_SPLIT_MARKERS', ['[[BR]]', '<<BR>>', '【分条】'], ',')

export let WORLDBOOK_MAX_CHARS = envNum('QQBOT_WORLDBOOK_MAX_CHARS', 1200)

export let ANTI_AI_TONE = env('QQBOT_ANTI_AI_TONE', '1') !== '0'

export const EXPORT_MAX_LINES = envNum('QQBOT_EXPORT_MAX_LINES', 200)

export const SILENT_MARKERS = envList('QQBOT_SILENT_MARKERS', ['不回', '沉默', 'skip'], ',')

export const PANEL_REFRESH_MS = envNum('QQBOT_PANEL_REFRESH_MS', 15000)
export const STRIP_REFRESH_MS = envNum('QQBOT_STRIP_REFRESH_MS', 60000)

export const GROUP_CACHE_MS = envNum('QQBOT_GROUP_CACHE_MS', 15000)
export const STATUS_CACHE_MS = envNum('QQBOT_STATUS_CACHE_MS', 8000)
export const SESSION_CACHE_MS = envNum('QQBOT_SESSION_CACHE_MS', 15000)
export const DIAG_CACHE_MS = envNum('QQBOT_DIAG_CACHE_MS', 10000)

export const GROUP_LIST_MAX = envNum('QQBOT_GROUP_LIST_MAX', 20)
export const MEMORY_ROW_MAX = envNum('QQBOT_MEMORY_ROW_MAX', 8)
export const ISSUE_MAX = envNum('QQBOT_ISSUE_MAX', 6)

export const SESSION_SCAN_MAX = envNum('QQBOT_SESSION_SCAN_MAX', 60)

export const RECALL_LIMIT_MAX = envNum('QQBOT_RECALL_LIMIT_MAX', 20)

export const MODEL_CHOICES = envList('QQBOT_MODEL_CHOICES', [
  'deepseek-v4.1-flash-1017',
  'hy4flash',
  'glm-5.3',
  'glm-5.3-flash',
  'kimi-k3.1-pro',
], ',')

export const MODEL_CHOICES_MAX = envNum('QQBOT_MODEL_CHOICES_MAX', 5)

export const MODEL_DEFAULT_LABEL = env('QQBOT_MODEL_DEFAULT_LABEL', '宿主默认配置')

export let REMINDER_TICK_MS = envNum('QQBOT_REMINDER_TICK_MS', 30_000)

export const BINDING_POLL_MS = envNum('QQBOT_BINDING_POLL_MS', 3000)

export const REMINDER_MAX_AHEAD_MS = envNum('QQBOT_REMINDER_MAX_AHEAD_MS', 30 * 24 * 3600 * 1000)

export const REMINDER_MAX_ATTEMPTS = envNum('QQBOT_REMINDER_MAX_ATTEMPTS', 3)
export const REMINDER_RETRY_MS = envNum('QQBOT_REMINDER_RETRY_MS', 60_000)

export const REMINDER_GRACE_MS = envNum('QQBOT_REMINDER_GRACE_MS', 2 * 3600 * 1000)

export let ACTIVE_SEND_ENABLED = env('QQBOT_ACTIVE_SEND', '1') !== '0'

export const ACTIVE_SEND_TIMEOUT_MS = envNum('QQBOT_ACTIVE_SEND_TIMEOUT_MS', 10_000)

export const CURATION_ENABLED = env('QQBOT_CURATION', '1') !== '0'

export const CURATION_MIN_LEN = envNum('QQBOT_CURATION_MIN_LEN', 8)

export const CURATION_MAX_CANDIDATES = envNum('QQBOT_CURATION_MAX_CANDIDATES', 5)

export const CURATION_SCAN_LINES = envNum('QQBOT_CURATION_SCAN_LINES', 40)

export const CURATION_MERGE_AFTER_MS = envNum('QQBOT_CURATION_MERGE_AFTER_MS', 7 * 24 * 3600 * 1000)

export const CURATION_STALE_DAYS = envNum('QQBOT_CURATION_STALE_DAYS', 120)

export const RECALL_CANDIDATE_FACTOR = envNum('QQBOT_RECALL_CANDIDATE_FACTOR', 4)

export let VEC_ENABLED = env('QQBOT_VEC', '0') !== '0'

export let VEC_PROVIDER = env('QQBOT_VEC_PROVIDER', '')

export let VEC_MODEL = env('QQBOT_VEC_MODEL', '')

export const VEC_DIM = envNum('QQBOT_VEC_DIM', 0)

export const VEC_MAX_BYTES = envNum('QQBOT_VEC_MAX_BYTES', 64 * 1024)

export const CHUNKED_UPLOAD_ENABLED = env('QQBOT_CHUNKED_UPLOAD', '1') !== '0'

export const CHUNK_CONCURRENCY = envNum('QQBOT_CHUNK_CONCURRENCY', 2)

export let INBOUND_MEDIA_ENABLED = env('QQBOT_INBOUND_MEDIA', '1') !== '0'

export const INBOUND_MEDIA_DIR = env('QQBOT_INBOUND_MEDIA_DIR', join(FISH_DATA_DIR, 'media'))

export const INBOUND_MEDIA_MAX_BYTES = envNum('QQBOT_INBOUND_MEDIA_MAX_BYTES', 10 * 1024 * 1024)

export const DIAG_REPORT_FILE = env('QQBOT_DIAG_REPORT', join(FISH_DATA_DIR, 'diag-report.md'))

export const DIAG_ERROR_KEEP = envNum('QQBOT_DIAG_ERROR_KEEP', 20)

function val(x) {
  if (x === undefined || x === null) return undefined
  return (typeof x === 'object' && typeof x.get === 'function') ? x.get() : x
}

function posNum(x, fallback) {
  const n = Number(val(x))
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function boolOf(x) {
  const v = val(x)
  if (v === undefined || v === null) return undefined
  if (typeof v === 'boolean') return v
  return String(v).trim().toLowerCase() !== 'false' && String(v).trim() !== '0'
}

export function applySettings(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {}
  const changed = []
  const set = (name, value) => { try { changed.push(name) } catch {} return value }

  const master = val(c.masterOpenid)
  if (master !== undefined) {
    const v = String(master).trim().toUpperCase()
    if (v && v !== MASTER_OPENID) { MASTER_OPENID = v; set('masterOpenid') }
  }
  const tone = boolOf(c.antiAiTone)
  if (tone !== undefined && tone !== ANTI_AI_TONE) { ANTI_AI_TONE = tone; set('antiAiTone') }
  const maxLen = val(c.maxMessageLen)
  if (maxLen !== undefined) {
    const v = posNum(maxLen, MAX_MESSAGE_LEN)
    if (v !== MAX_MESSAGE_LEN) { MAX_MESSAGE_LEN = v; set('maxMessageLen') }
  }
  const up = val(c.maxUploadBytes)
  if (up !== undefined) {
    const v = posNum(up, MAX_UPLOAD_BYTES)
    if (v !== MAX_UPLOAD_BYTES) { MAX_UPLOAD_BYTES = v; set('maxUploadBytes') }
  }
  const tick = val(c.reminderTickMs)
  if (tick !== undefined) {
    const v = posNum(tick, REMINDER_TICK_MS)
    const safe = Math.max(5_000, v)
    if (safe !== REMINDER_TICK_MS) { REMINDER_TICK_MS = safe; set('reminderTickMs') }
  }
  const wb = val(c.worldbookMaxChars)
  if (wb !== undefined) {
    const v = posNum(wb, WORLDBOOK_MAX_CHARS)
    if (v !== WORLDBOOK_MAX_CHARS) { WORLDBOOK_MAX_CHARS = v; set('worldbookMaxChars') }
  }
  const active = boolOf(c.activeSend)
  if (active !== undefined && active !== ACTIVE_SEND_ENABLED) { ACTIVE_SEND_ENABLED = active; set('activeSend') }
  const media = boolOf(c.inboundMedia)
  if (media !== undefined && media !== INBOUND_MEDIA_ENABLED) { INBOUND_MEDIA_ENABLED = media; set('inboundMedia') }
  const vec = boolOf(c.vecEnabled)
  if (vec !== undefined && vec !== VEC_ENABLED) { VEC_ENABLED = vec; set('vecEnabled') }
  const ws = val(c.workspace)
  if (ws !== undefined) {
    if (setWorkspace(ws)) set('workspace')
  }
  const provider = val(c.vecProvider)
  if (provider !== undefined) {
    const v = String(provider).trim()
    if (v !== VEC_PROVIDER) { VEC_PROVIDER = v; set('vecProvider') }
  }
  const model = val(c.vecModel)
  if (model !== undefined) {
    const v = String(model).trim()
    if (v !== VEC_MODEL) { VEC_MODEL = v; set('vecModel') }
  }
  return changed
}

export function currentSettings() {
  return {
    masterOpenid: MASTER_OPENID ? MASTER_OPENID.slice(0, 6) + '…' : '',
    antiAiTone: ANTI_AI_TONE,
    maxMessageLen: MAX_MESSAGE_LEN,
    maxUploadBytes: MAX_UPLOAD_BYTES,
    reminderTickMs: REMINDER_TICK_MS,
    worldbookMaxChars: WORLDBOOK_MAX_CHARS,
    activeSend: ACTIVE_SEND_ENABLED,
    inboundMedia: INBOUND_MEDIA_ENABLED,
    vecEnabled: VEC_ENABLED,
    vecProvider: VEC_PROVIDER,
    vecModel: VEC_MODEL,
    workspace: FISH_WORKSPACE,
  }
}
