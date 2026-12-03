// 集中配置：所有路径、域名、阈值、名单只在这里出现。
// 每个值都有 DSH 默认值，并可用环境变量覆盖（便于非标准主机部署与测试）。
// README 的「配置」一节由本文件导出顺序生成，新增项记得同步。
import { join } from 'node:path'

// ── 工具函数 ──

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

// ── 宿主 ──

/** DSH 主目录（配置、会话、插件都在这下面）。 */
export const DSH_HOME = env('DSH_HOME', '/root/.dsh')

/** 当前引擎使用的 profile 名（web / desktop），决定默认凭据文件位置。 */
export const PROFILE = env('DSH_PROFILE', 'web')

/** 宿主 profile 目录（官方 bot 凭据 cordis.patch.yml 的默认查找位置）。 */
export const PROFILE_DIR = env('DSH_PROFILE_DIR', join(DSH_HOME, 'profiles', PROFILE))

// ── 鱼魂数据（soul.db / persona.json，格式来自 dsh-fish-soul，只按原格式读写） ──

/** 鱼魂数据目录。 */
export const FISH_DATA_DIR = env('FISH_DATA_DIR', join(DSH_HOME, 'fish-soul'))

/** 记忆库（SQLite）。 */
export const SOUL_DB = env('FISH_SOUL_DB', join(FISH_DATA_DIR, 'soul.db'))

/** 角色卡文件（character-card v2）。 */
export const PERSONA_FILE = env('FISH_PERSONA_FILE', join(FISH_DATA_DIR, 'persona.json'))

/** 写角色卡前的备份文件。 */
export const PERSONA_BACKUP = env('FISH_PERSONA_BACKUP', PERSONA_FILE + '.bak')

/** 适配层开关文件（enabled=false 时整体关闭提示词注入）。 */
export const ADAPT_FILE = env('FISH_ADAPT_FILE', join(FISH_DATA_DIR, 'fish-adapt.json'))

/** 插件自己的小配置文件（可选）：目前支持 {"masterOpenid": "..."}，改动不用重启。 */
export const LOCAL_CONFIG_FILE = env('QQBOT_FISH_CONFIG', join(FISH_DATA_DIR, 'qqbot-fish.json'))

/** 备份目录与保留份数（qq_backup 工具用）。 */
export const BACKUP_DIR = env('QQBOT_BACKUP_DIR', join(FISH_DATA_DIR, 'backups'))
export const BACKUP_KEEP = envNum('QQBOT_BACKUP_KEEP', 7)

/** 每个群的额外设定文件：{"<群OpenID>": "这个群的额外提示词"}。 */
export const GROUP_PROMPT_FILE = env('QQBOT_GROUP_PROMPT_FILE', join(FISH_DATA_DIR, 'qqbot-groups.json'))

/** 可拆卸指令板块的开关文件：{"enabled": false} 关掉 /bot-mode，帮助里也不再出现。 */
export const COMMANDS_FILE = env('QQBOT_COMMANDS_FILE', join(FISH_DATA_DIR, 'fish-commands.json'))

/** QQ 号 → OpenID 映射（可选；target 写纯数字时才查）。 */
export const OPENID_MAP_FILE = env('FISH_OPENID_MAP_FILE', join(FISH_DATA_DIR, 'qq-to-openid.json'))

/** QQ 会话工作目录（官方插件创建 QQ 会话时的 cwd，用来识别 QQ 会话）。 */
export const FISH_WORKSPACE = env('FISH_WORKSPACE', join(FISH_DATA_DIR, 'workspace'))

/** 记忆库里的角色 id（soul.db 的 memory.character_id）。 */
export const CHARACTER_ID = env('FISH_CHARACTER_ID', 'feiyu')

/**
 * 老大的 QQ OpenID（32 位 hex）。设了就以它为准，没设才去 soul.db 的 person 表找
 * canonical_id='master'。新装用户没有 soul.db 时靠这个就能把门禁立起来。
 */
// 下面这组用 let 而不是 const：电脑端设置页写进来的值要能在运行时覆盖它们。
// ESM 的活绑定会让所有 import 方立刻看到新值，不用重启引擎。
export let MASTER_OPENID = env('QQBOT_MASTER_OPENID', '').toUpperCase()

// ── 宿主内置包 ──

/** 官方 bot 凭据查找顺序：默认 profile 在前，desktop 兜底。 */
export const CREDENTIAL_PATHS = envList('DSH_CREDENTIAL_PATHS', [
  join(PROFILE_DIR, 'cordis.patch.yml'),
  join(DSH_HOME, 'profiles', 'desktop', 'cordis.patch.yml'),
])

/** qqbot-nodejs SDK 查找顺序：裸包名优先（走 node 解析），再退宿主绝对路径。 */
export const SDK_PATHS = envList('QQBOT_SDK_PATHS', [
  '@tencent-connect/qqbot-nodejs',
  join(PROFILE_DIR, 'node_modules/@tencent-connect/qqbot-nodejs/dist/index.js'),
])

/** dsh-tools 宿主内置包兜底路径（裸包名找不到时用）。 */
export const DSH_TOOLS_PATHS = envList('DSH_TOOLS_PATHS', [
  '/opt/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js',
  '/opt/dsh/node_modules/@deepseek-ai/dsh-tools/dist/index.js',
])

// ── 会话与日志 ──

/**
 * 会话存储目录（zstd 压缩的 session.v4.jsonl）。
 * DSH 的命名规则：去掉开头的 /，把剩下的 / 换成 -，两侧各包 --。
 * 例：/root/.dsh/fish-soul/workspace → --root-.dsh-fish-soul-workspace--
 * Windows 上 cwd 是 C:\Users\x\...，盘符和反斜杠都得处理，
 * 否则会拼出一个带冒号和反斜杠、在 Windows 上根本建不出来的目录名。
 */
function sessionDirName(cwd) {
  const raw = String(cwd || '')
  // 先统一分隔符，再去掉盘符（C:/ → 空）和开头的斜杠
  const normalized = raw.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '')
  return '--' + normalized.replaceAll('/', '-').replaceAll(':', '-') + '--'
}
export const SESSIONS_DIR = env('DSH_SESSIONS_DIR', join(DSH_HOME, 'sessions', sessionDirName(FISH_WORKSPACE)))

/** 插件日志（alog 追加写）。 */
export const LOG_FILE = env('QQBOT_FISH_LOG', join(PROFILE_DIR, 'logs/qqbot.log'))

/** 面板记录的模型偏好（官方插件写的文件，只读；.dsh-qqbot 与 .dsh 同级）。 */
export const PREFS_FILE = env('DSH_QQBOT_PREFS_FILE', join(DSH_HOME, '..', '.dsh-qqbot/model-prefs.json'))

// ── 官方 QQ 开放平台 ──

/** 官方 API 基地址（海外环境换成 https://api.sgroup.qq.com）。 */
export const API_BASE = env('QQBOT_BASE_URL', 'https://api.bot.qq.com').replace(/\/+$/, '')

/** access_token 签发地址。 */
export const TOKEN_URL = env('QQBOT_TOKEN_URL', 'https://api.bot.qq.com/app/getAppAccessToken')

/** 群 / 成员接口的独立域名（官方文档：这两个域分别授权）。 */
export const GROUP_API_BASE = env('QQBOT_GROUP_BASE_URL', 'https://api.sgroup.qq.com').replace(/\/+$/, '')

/** token 有效期的保守缓存时长（官方 7200 秒，留余量）。 */
export const TOKEN_TTL_MS = envNum('QQBOT_TOKEN_TTL_MS', 90 * 60 * 1000)

/** 凭据文件缓存时间（配置热重载后最多这么久生效）。 */
export const CREDS_TTL_MS = envNum('QQBOT_CREDS_TTL_MS', 5000)

/** 各请求超时。 */
export const TOKEN_TIMEOUT_MS = envNum('QQBOT_TOKEN_TIMEOUT_MS', 5000)
export const API_TIMEOUT_MS = envNum('QQBOT_API_TIMEOUT_MS', 10000)
export const GROUP_TIMEOUT_MS = envNum('QQBOT_GROUP_TIMEOUT_MS', 4000)

/** markdown 正文长度上限（官方未公布字数上限，超了报 40054007；社区实践约 4000）。 */
export let MAX_MESSAGE_LEN = envNum('QQBOT_MAX_MESSAGE_LEN', 4000)

/** 纯文本消息（msg_type=0）的字节上限：官方对 content 报过 max length 2000。 */
export const MAX_TEXT_BYTES = envNum('QQBOT_MAX_TEXT_BYTES', 2000)

/** 工具入参 text 的长度上限（工具卡里逐字预览，短一些更好看）。 */
export const MAX_TOOL_TEXT_LEN = envNum('QQBOT_MAX_TOOL_TEXT_LEN', 500)

/** 富媒体单次上传上限（官方小文件上传约 5MB，超出应走分片，本插件不做）。 */
export let MAX_UPLOAD_BYTES = envNum('QQBOT_MAX_UPLOAD_BYTES', 5 * 1024 * 1024)

/** 发送限速：两条消息之间的最小间隔（毫秒），0 表示不限速。 */
export const SEND_MIN_INTERVAL_MS = envNum('QQBOT_SEND_MIN_INTERVAL_MS', 0) || 0

/** 发送重试：可重试错误（429/5xx）的最大重试次数与退避基数。 */
export const SEND_MAX_RETRIES = Number(process.env.QQBOT_SEND_MAX_RETRIES) >= 0
  ? Number(process.env.QQBOT_SEND_MAX_RETRIES)
  : 2
export const SEND_BACKOFF_MS = envNum('QQBOT_SEND_BACKOFF_MS', 500)

// ── 识别规则 ──

/** QQ 会话 id 的前缀（官方插件创建的会话以 qqbot- 开头）。 */
export const SESSION_PREFIX = env('QQBOT_SESSION_PREFIX', 'qqbot-')

/** 群会话标题的前缀（官方插件写的 title 形如「QQ群 <群名>」）。 */
export const GROUP_TITLE_PREFIX = env('QQBOT_GROUP_TITLE_PREFIX', 'QQ群')

/** 会话日志里的说话人行：[昵称 (32 位大写 openid)] 正文。 */
export const SPEAKER_LINE_RE = /^\[(.+?) \(([0-9A-F]{32})\)\] (.*)$/

/** 宿主自己注入的上下文块，聊天记录工具里要跳过（不是群友说的话）。 */
export const CHAT_LOG_SKIP_PREFIXES = envList('QQBOT_CHAT_LOG_SKIP', [
  '<system-reminder',
  'Current runtime context',
  'Time sampled',
  '[Automatically retrieved',
  '[Quoted message',
], '|')

// ── 出站处理 ──

/** 把回复拆成多条消息的标记（`[[BR]]` 最常用）。 */
export const SPLIT_MARKERS = envList('QQBOT_SPLIT_MARKERS', ['[[BR]]', '<<BR>>', '【分条】'], ',')

/** 世界书注入的字数预算（角色卡 character_book 里命中的条目）。 */
export let WORLDBOOK_MAX_CHARS = envNum('QQBOT_WORLDBOOK_MAX_CHARS', 1200)

/** 去 AI 味提示词开关（默认开）：不要 markdown、不用套话、不像客服。 */
export let ANTI_AI_TONE = env('QQBOT_ANTI_AI_TONE', '1') !== '0'

/** /bot-export 导出聊天记录的行数上限。 */
export const EXPORT_MAX_LINES = envNum('QQBOT_EXPORT_MAX_LINES', 200)

/** 整条回复只有这个标记时不下发（避免机器人自言自语）。 */
export const SILENT_MARKERS = envList('QQBOT_SILENT_MARKERS', ['不回', '沉默', 'skip'], ',')

// ── 面板与缓存 ──

/** 面板数据轮询间隔、状态条刷新间隔。 */
export const PANEL_REFRESH_MS = envNum('QQBOT_PANEL_REFRESH_MS', 15000)
export const STRIP_REFRESH_MS = envNum('QQBOT_STRIP_REFRESH_MS', 60000)

/** 各类缓存 TTL。 */
export const GROUP_CACHE_MS = envNum('QQBOT_GROUP_CACHE_MS', 15000)
export const STATUS_CACHE_MS = envNum('QQBOT_STATUS_CACHE_MS', 8000)
export const SESSION_CACHE_MS = envNum('QQBOT_SESSION_CACHE_MS', 15000)
export const DIAG_CACHE_MS = envNum('QQBOT_DIAG_CACHE_MS', 10000)

/** 面板一次最多列多少个群、多少条记忆、多少个问题。 */
export const GROUP_LIST_MAX = envNum('QQBOT_GROUP_LIST_MAX', 20)
export const MEMORY_ROW_MAX = envNum('QQBOT_MEMORY_ROW_MAX', 8)
export const ISSUE_MAX = envNum('QQBOT_ISSUE_MAX', 6)

/** 会话扫描上限（按 mtime 倒序取最近的 N 个）。 */
export const SESSION_SCAN_MAX = envNum('QQBOT_SESSION_SCAN_MAX', 60)

/** 记忆工具单次召回条数上限。 */
export const RECALL_LIMIT_MAX = envNum('QQBOT_RECALL_LIMIT_MAX', 20)

/** /model 里展示的可切换模型清单（id 或 provider/model），逗号分隔。 */
export const MODEL_CHOICES = envList('QQBOT_MODEL_CHOICES', [
  'deepseek-v4.1-flash-1017',
  'hy4flash',
  'glm-5.3',
  'glm-5.3-flash',
  'kimi-k3.1-pro',
], ',')

/** /model 一次最多列几个可切换项。 */
export const MODEL_CHOICES_MAX = envNum('QQBOT_MODEL_CHOICES_MAX', 5)

/** 宿主默认模型在 /model 里的展示名（没命中 override 时用）。 */
export const MODEL_DEFAULT_LABEL = env('QQBOT_MODEL_DEFAULT_LABEL', '宿主默认配置')

// ── 提醒（到期由调度器主动发出） ──

/** 调度器轮询间隔（毫秒）。 */
export let REMINDER_TICK_MS = envNum('QQBOT_REMINDER_TICK_MS', 30_000)

/** 一次最多提前约多久设提醒（默认 30 天），超出直接拒绝，避免算错时间。 */
export const REMINDER_MAX_AHEAD_MS = envNum('QQBOT_REMINDER_MAX_AHEAD_MS', 30 * 24 * 3600 * 1000)

/** 一条提醒最多尝试发几次、失败后多久重试。 */
export const REMINDER_MAX_ATTEMPTS = envNum('QQBOT_REMINDER_MAX_ATTEMPTS', 3)
export const REMINDER_RETRY_MS = envNum('QQBOT_REMINDER_RETRY_MS', 60_000)

/** 已过期的提醒多久内还补发（引擎重启错过的），超过就作废。 */
export const REMINDER_GRACE_MS = envNum('QQBOT_REMINDER_GRACE_MS', 2 * 3600 * 1000)

// ── 主动发送 ──

/** 主动发送总开关：官方 bot 支持不带 msg_id 主动发，关掉就只走被动回复。 */
export let ACTIVE_SEND_ENABLED = env('QQBOT_ACTIVE_SEND', '1') !== '0'

/** 主动发送超时（毫秒）。 */
export const ACTIVE_SEND_TIMEOUT_MS = envNum('QQBOT_ACTIVE_SEND_TIMEOUT_MS', 10_000)

// ── 记忆整理 ──

/** 自动记忆候选提取总开关。 */
export const CURATION_ENABLED = env('QQBOT_CURATION', '1') !== '0'

/** 候选内容的最短字数（太短的多半是「哈哈」「好的」，不值得记）。 */
export const CURATION_MIN_LEN = envNum('QQBOT_CURATION_MIN_LEN', 8)

/** 一轮最多提取几条候选。 */
export const CURATION_MAX_CANDIDATES = envNum('QQBOT_CURATION_MAX_CANDIDATES', 5)

/** 提取时回看多少行聊天记录。 */
export const CURATION_SCAN_LINES = envNum('QQBOT_CURATION_SCAN_LINES', 40)

/** 相隔这么久（默认 7 天）以上的同类旧记忆才参与合并整理。 */
export const CURATION_MERGE_AFTER_MS = envNum('QQBOT_CURATION_MERGE_AFTER_MS', 7 * 24 * 3600 * 1000)

/** 低重要度、这么久没被想起来的记忆视为陈旧，可归档。 */
export const CURATION_STALE_DAYS = envNum('QQBOT_CURATION_STALE_DAYS', 120)

// ── 检索与向量 ──

/** 召回时候选倍数：先放宽 N 倍粗筛再重排，避免强化分把好记忆压掉。 */
export const RECALL_CANDIDATE_FACTOR = envNum('QQBOT_RECALL_CANDIDATE_FACTOR', 4)

/** 向量召回开关（默认关：没配 embedding 服务时纯关键词就够了）。 */
export let VEC_ENABLED = env('QQBOT_VEC', '0') !== '0'

/** embedding 服务地址（OpenAI 兼容 /embeddings）；留空视为未配置。 */
export let VEC_PROVIDER = env('QQBOT_VEC_PROVIDER', '')

/** embedding 模型名。 */
export let VEC_MODEL = env('QQBOT_VEC_MODEL', '')

/** 向量维度；0 表示按返回结果自适应。 */
export const VEC_DIM = envNum('QQBOT_VEC_DIM', 0)

/** 单条向量 blob 的字节上限（防止脏数据把库撑爆）。 */
export const VEC_MAX_BYTES = envNum('QQBOT_VEC_MAX_BYTES', 64 * 1024)

// ── 富媒体 ──

/** 超过小文件上限时走分片上传（SDK 支持时）。 */
export const CHUNKED_UPLOAD_ENABLED = env('QQBOT_CHUNKED_UPLOAD', '1') !== '0'

/** 分片上传并发数。 */
export const CHUNK_CONCURRENCY = envNum('QQBOT_CHUNK_CONCURRENCY', 2)

/** 收到的图片 / 语音落到本地再交给模型。 */
export let INBOUND_MEDIA_ENABLED = env('QQBOT_INBOUND_MEDIA', '1') !== '0'

/** 入站媒体保存目录。 */
export const INBOUND_MEDIA_DIR = env('QQBOT_INBOUND_MEDIA_DIR', join(FISH_DATA_DIR, 'media'))

/** 单条入站媒体的体积上限，超了只记元信息不下载。 */
export const INBOUND_MEDIA_MAX_BYTES = envNum('QQBOT_INBOUND_MEDIA_MAX_BYTES', 10 * 1024 * 1024)

// ── 诊断 ──

/** 一键报障包的落点（默认与数据文件同级，方便用户在 App 里找到）。 */
export const DIAG_REPORT_FILE = env('QQBOT_DIAG_REPORT', join(FISH_DATA_DIR, 'diag-report.md'))

/** 诊断里保留最近多少条错误。 */
export const DIAG_ERROR_KEEP = envNum('QQBOT_DIAG_ERROR_KEEP', 20)

// ── 电脑端设置页写入 ──

/**
 * 设置页的字段是 volatile 的：Schemastery 会把值包成引用，读值要 .get()。
 * 这里兼容三种形态（引用对象 / 普通值 / undefined），免得一处漏判就抛异常。
 */
function val(x) {
  if (x === undefined || x === null) return undefined
  return (typeof x === 'object' && typeof x.get === 'function') ? x.get() : x
}

/** 正整数才收，其它一律忽略（保留原值），别让设置页填个 0 把上限关死。 */
function posNum(x, fallback) {
  const n = Number(val(x))
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 布尔：只认明确的 true/false，字符串 'false' 当 false。 */
function boolOf(x) {
  const v = val(x)
  if (v === undefined || v === null) return undefined
  if (typeof v === 'boolean') return v
  return String(v).trim().toLowerCase() !== 'false' && String(v).trim() !== '0'
}

/**
 * 应用电脑端设置页写进来的配置。
 * 只覆盖显式给了值的字段，没给的保持环境变量 / 默认值。
 * 因为导出的是 let（活绑定），改完所有引用方立刻生效，不用重启引擎。
 * @param {object} cfg 插件 Config（volatile 引用或普通值都行）
 * @returns {string[]} 实际改动的字段名，写日志用
 */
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
    // 轮询太密会把手机端 CPU 拖起来，下限 5 秒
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

/** 当前生效值（面板与诊断展示用，别直接读导出常量以免拿到旧快照）。 */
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
  }
}
