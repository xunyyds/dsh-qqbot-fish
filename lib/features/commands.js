// 指令板块：注册表 + 统一鉴权 + 模板渲染。
// 三条硬规矩（对应文案规范）：
// 1. 业务代码不拼用户可见字符串，全部走 lib/copy.js；
// 2. 身份只有 admin / user 两态，判定只在 lib/identity.js；
// 3. 权限只看注册表的 adminOnly，handler 里不许再写 if 判权限。
import { SDK_PATHS, COMMANDS_FILE, PREFS_FILE, EXPORT_MAX_LINES, MODEL_CHOICES, MODEL_CHOICES_MAX, MODEL_DEFAULT_LABEL } from '../config.js'
import { readJsonCached, writeLocalConfig, readLocalConfig } from '../local-config.js'
import { resolveSpeaker, forgetMemory, recall } from '../soul.js'
import { identityOf } from '../identity.js'
import {
  parseWhen, createReminder, listRemindersFor, cancelReminder, describeTime,
} from '../reminders.js'
import { readChatLog } from '../session-log.js'
import { alog } from '../stack.js'
import * as copy from '../copy.js'

export const DENY = copy.DENY

const LABEL = { mention: '群里 @ 才回', all: '群里全部消息都回' }
/** /bot-export 不带条数时默认导出多少条。 */
const EXPORT_DEFAULT = 100
/** 文件发不出去时，退回贴多少条摘要。 */
const EXPORT_BRIEF = 15
/** /bot-memory 一次列几条记忆。 */
const MEMORY_BRIEF = 5

const state = { done: false, ok: false }

export function commandsEnabled() {
  return readJsonCached(COMMANDS_FILE).enabled !== false
}

/** 当前触发方式；空字符串表示不改官方行为，跟随官方插件的 requireMention。 */
export function triggerMode() {
  const mode = String(readLocalConfig().triggerMode || '').toLowerCase()
  return mode === 'mention' || mode === 'all' ? mode : ''
}

// ── 身份与鉴权 ──

/**
 * 从消息里取发送者身份。**全项目唯一**一处构造身份的地方。
 * 认不出人时按普通用户处理（fail-closed）。
 */
export function identityFor(senderId) {
  const openid = String(senderId || '').trim().toUpperCase()
  const person = openid ? resolveSpeaker(openid, '') : null
  return { openid, person, ...identityOf({ openid, person }) }
}

/** 这个人自己的记忆归属（内部 id，不给用户看）。 */
function ownerOf(identity) {
  const canonical = identity && identity.person && identity.person.canonical_id
  if (!canonical) return ''
  return canonical === 'master' ? 'user:master' : 'user:' + canonical
}

/**
 * 注册表统一鉴权：唯一的权限判定点。
 * 普通用户调管理员指令返回固定文案，业务 handler 根本不会被调用。
 */
export function authorize(cmd, identity) {
  if (!cmd) return DENY
  if (!cmd.adminOnly) return ''
  return identity && identity.role === 'admin' ? '' : DENY
}

/**
 * 执行一条指令。
 * @returns {Promise<string|null>} 文案；null 表示「不归我管，放行给官方」
 */
export async function executeCommand(name, cmdCtx, identity) {
  const cmd = COMMANDS.find((c) => c.name === name)
  if (!cmd) return null
  const blocked = authorize(cmd, identity)
  if (blocked) return blocked
  const ctx = { ...cmdCtx, identity }
  return await cmd.handler(ctx)
}

// ── 解析 ──

/** 解析像 /bot-mode all 这样的消息；不是本插件的指令返回 null。 */
export function parseCommand(content) {
  const text = String(content || '').replace(/<@!?[^>]+>/g, '').trim()
  if (!text.startsWith('/')) return null
  const m = /^\/([A-Za-z0-9_-]+)(?:\s+(\S+))?\s*$/.exec(text)
  if (!m || m[1].toLowerCase() !== 'bot-mode') return null
  return { name: 'bot-mode', arg: (m[2] || '').toLowerCase() }
}

/**
 * 这条群消息该怎么处理：
 * - pass：不动，交给官方中间件链；
 * - drop：当前是「@ 才回」，这条没 @，直接丢掉；
 * - force：当前是「全部消息都回」，但官方把非 @ 消息挡住了，冒充一次 @ 事件放行。
 * 私聊不受影响。
 */
export function triggerAction(mode, msg) {
  if (!mode || !msg || msg.kind !== 'group') return 'pass'
  const mentioned = msg.rawEventType === 'GROUP_AT_MESSAGE_CREATE' ||
    (Array.isArray(msg.mentions) && msg.mentions.some((m) => m && m.is_you === true))
  if (mentioned) return 'pass'
  return mode === 'all' ? 'force' : 'drop'
}

/** 指令后面那串参数（官方 slash 中间件按空格切好放进 ctx.command.args）。 */
function argOf(cmdCtx) {
  const args = cmdCtx && cmdCtx.command && cmdCtx.command.args
  return Array.isArray(args) ? String(args[0] || '').trim() : ''
}

/** 当前聊天的对端 id：群聊取群，私聊取对方（私聊的 senderId 就是对方）。 */
function peerOf(msg) {
  const m = msg || {}
  if (m.kind === 'group') return String(m.groupOpenid || '')
  if (m.kind === 'c2c') return String(m.userOpenid || m.senderId || '')
  return ''
}

/**
 * 当前聊天在官方 model-prefs.json 里的 sessionId。
 * 官方按 `qqbot:<appId>:<kind>:<peerId>` 记；换过机器人时 appId 会对不上，
 * 所以再按 `:<kind>:<openid>` 后缀兜底找一次。查不到返回空串。
 */
function sessionIdOf(msg, bot) {
  const kind = String((msg && msg.kind) || '')
  if (kind !== 'group' && kind !== 'c2c') return ''
  const peer = peerOf(msg)
  if (!peer) return ''
  const ids = readJsonCached(PREFS_FILE).sessionIds
  if (!ids || typeof ids !== 'object') return ''
  const appId = String((bot && bot.appId) || '')
  const exact = appId ? ids[`qqbot:${appId}:${kind}:${peer}`] : ''
  if (exact) return String(exact)
  const tail = `:${kind}:${peer}`.toLowerCase()
  for (const [key, sid] of Object.entries(ids)) {
    if (sid && String(key).toLowerCase().endsWith(tail)) return String(sid)
  }
  return ''
}

/** 当前聊天生效的模型（读宿主记录的偏好，读不到返回空串）。 */
function currentModelOf(msg, bot) {
  const kind = String((msg && msg.kind) || '')
  const peer = peerOf(msg)
  if (!kind || !peer) return ''
  const prefs = readJsonCached(PREFS_FILE)
  const overrides = (prefs && prefs.overrides) || {}
  const appId = String((bot && bot.appId) || '')
  const exactKey = appId ? `qqbot:${appId}:${kind}:${peer}` : ''
  let hit = exactKey ? overrides[exactKey] : null
  if (!hit) {
    const tail = `:${kind}:${peer}`.toLowerCase()
    for (const [key, value] of Object.entries(overrides)) {
      if (value && key.toLowerCase().endsWith(tail)) { hit = value; break }
    }
  }
  if (!hit || !hit.model) return ''
  return hit.provider ? `${hit.provider}/${hit.model}` : String(hit.model)
}

// ── 聊天记录 ──

/** 聊天行 → 「- [昵称] 正文」；换行压成空格，免得一条记录被拆成好几行。 */
function chatLines(rows) {
  return rows.map((r) => {
    const who = r.who || r.openid || '对方'
    const text = String(r.text || '').replace(/\s+/g, ' ').trim()
    return `- [${who}] ${text}`
  })
}

/** 导出文件的正文：标题 + 条数 + 逐条列表。 */
function exportMarkdown(rows, title) {
  const head = [`# ${title}`, '', `> 最近 ${rows.length} 条 · 导出于 ${new Date().toLocaleString('zh-CN')}`, '']
  return head.concat(chatLines(rows)).join('\n')
}

/** 这个人在当前聊天里最近一条发言，给记忆检索当 query；没有就空串。 */
function lastWordsOf(msg, bot, openid) {
  const sid = sessionIdOf(msg, bot)
  if (!sid) return ''
  const rows = readChatLog(sid, 20)
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i].openid || '').toUpperCase() === openid) return String(rows[i].text || '')
  }
  return ''
}

// ── 注册表 ──
//
// 每条指令至少包含：name / description / usage / adminOnly / handler。
// adminOnly 是唯一权限来源，handler 里不再出现任何权限判断。

export const COMMANDS = [{
  name: 'bot-mode',
  category: 'qqbot',
  scope: 'all',
  adminOnly: true,
  description: '切换群聊触发方式（@ 才回 / 全部消息）',
  usage: '/bot-mode mention | /bot-mode all',
  handler: async (cmdCtx) => {
    const arg = cmdCtx.command && cmdCtx.command.args ? String(cmdCtx.command.args[0] || '').toLowerCase() : ''
    if (!arg) return copy.triggerMode(LABEL[triggerMode()] || '', !!triggerMode())
    if (!LABEL[arg]) return copy.usage('bot-mode', ['/bot-mode mention', '/bot-mode all'])
    writeLocalConfig({ triggerMode: arg })
    return copy.triggerSwitched(LABEL[arg])
  },
}, {
  name: 'bot-export',
  category: 'qqbot',
  scope: 'all',
  adminOnly: true,
  description: '导出当前聊天的最近记录（markdown 文件）',
  usage: '/bot-export [条数]',
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    const n = Math.max(1, Math.min(EXPORT_MAX_LINES, Number(argOf(cmdCtx)) || EXPORT_DEFAULT))
    const sid = sessionIdOf(msg, cmdCtx && cmdCtx.bot)
    if (!sid) return copy.EXPORT_NO_SESSION
    const rows = readChatLog(sid, n)
    if (rows.length === 0) return copy.EXPORT_EMPTY
    const isGroup = msg.kind === 'group'
    const md = exportMarkdown(rows, isGroup ? '群聊记录' : '私聊记录')
    const peer = peerOf(msg)
    const fileName = `qqbot-${isGroup ? 'group' : 'c2c'}-${peer.slice(-6).toLowerCase() || 'chat'}.md`
    const bot = cmdCtx && cmdCtx.bot
    if (bot && typeof bot.sendFile === 'function' && cmdCtx.replyTarget) {
      try {
        await bot.sendFile(cmdCtx.replyTarget, { buffer: Buffer.from(md, 'utf8') }, { fileName })
        return copy.exported(rows.length)
      } catch (e) {
        // 没有文件消息权限、上传超限都会走到这里：降级成摘要，别让指令白跑
        alog('导出文件没发出去，改发摘要：' + String((e && e.message) || e).slice(0, 80))
      }
    }
    const brief = chatLines(rows.slice(-EXPORT_BRIEF)).map((l) => l.slice(0, 80))
    return [copy.exportBriefHead(brief.length), ...brief].join('\n')
  },
}, {
  name: 'bot-memory',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '查看自己的记忆概况',
  usage: '/bot-memory',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    const ownerId = ownerOf(identity)
    if (!ownerId) return UNKNOWN_SPEAKER_TEXT
    const msg = (cmdCtx && cmdCtx.message) || {}
    const query = lastWordsOf(msg, cmdCtx && cmdCtx.bot, identity.openid)
    const hits = query ? recall({ ownerId, query, limit: MEMORY_BRIEF }) : []
    if (!hits.length) return copy.MEMORY_EMPTY
    const lines = [copy.MEMORY_HEAD, ...hits.map((r) => `#${r.id} ${String(r.content || '').slice(0, 120)}`)]
    const hint = copy.memoryHint(hits[0].id)
    if (hint) lines.push('', hint)
    return lines.join('\n')
  },
}, {
  name: 'bot-remind',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '设一个到点提醒',
  usage: '/bot-remind <时间> <内容>',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    const args = Array.isArray(cmdCtx?.command?.args) ? cmdCtx.command.args.map(String) : []
    if (args.length < 2) return copy.usage('bot-remind', ['/bot-remind 30分钟后 关火', '/bot-remind 明天9点 交作业'])
    const parsed = splitWhen(args)
    if (!parsed) return copy.remindNeedTime()
    const ownerId = ownerOf(identity)
    if (!ownerId) return UNKNOWN_SPEAKER_TEXT
    const msg = (cmdCtx && cmdCtx.message) || {}
    const isGroup = msg.kind === 'group'
    const created = createReminder({
      ownerId,
      channel: isGroup ? 'group' : 'c2c',
      channelId: isGroup ? String(msg.groupOpenid || '') : String(msg.userOpenid || msg.senderId || ''),
      dueAt: parsed.dueAt,
      reason: parsed.rest,
      origin: 'command',
    })
    if (!created) return copy.REMIND_FAILED
    return copy.remindOk(describeTime(created.dueAt), parsed.rest, created.id)
  },
}, {
  name: 'bot-reminders',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '看看自己还没到点的提醒',
  usage: '/bot-reminders',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    const ownerId = ownerOf(identity)
    if (!ownerId) return UNKNOWN_SPEAKER_TEXT
    const rows = listRemindersFor(ownerId, { limit: 10 })
    return copy.remindList(rows.map((r) => ({ id: r.id, when: describeTime(r.dueAt), reason: r.reason })))
  },
}, {
  name: 'bot-cancel',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '取消一个自己的提醒',
  usage: '/bot-cancel <编号>',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    const id = Number(argOf(cmdCtx))
    if (!Number.isInteger(id) || id <= 0) return copy.usage('bot-cancel', ['/bot-reminders', '/bot-cancel 3'])
    const ownerId = ownerOf(identity)
    if (!ownerId) return UNKNOWN_SPEAKER_TEXT
    const res = cancelReminder(id, ownerId, identity.role === 'admin')
    // cancelReminder 返回的是存储层的中文结果；只有成功时换成规范文案
    return /^已取消/.test(res) ? copy.cancelled(id) : copy.REMIND_NOT_FOUND
  },
}, {
  name: 'bot-forget',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '忘掉自己的一条记忆',
  usage: '/bot-forget <编号>',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    const id = Number(argOf(cmdCtx))
    if (!Number.isInteger(id) || id <= 0) return copy.usage('bot-forget', ['/bot-memory', '/bot-forget 12'])
    const ownerId = ownerOf(identity)
    if (!ownerId) return UNKNOWN_SPEAKER_TEXT
    const res = forgetMemory({ id, requesterOwnerId: ownerId, isMaster: identity.role === 'admin' })
    return /^已删除/.test(res) ? copy.forgotten(id) : copy.MEMORY_NOT_FOUND
  },
}, {
  name: 'bot-whoami',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '查看自己的身份',
  usage: '/bot-whoami',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    if (!identity.openid) return UNKNOWN_SPEAKER_TEXT
    return copy.whoami({ role: identity.role, relation: identity.relation })
  },
}, {
  name: 'model',
  category: 'qqbot',
  scope: 'all',
  adminOnly: false,
  description: '查看当前模型与可切换模型',
  usage: '/model [provider/model]',
  handler: async (cmdCtx) => {
    const args = Array.isArray(cmdCtx?.command?.args) ? cmdCtx.command.args : []
    // 带参数 = 真要切换模型，放行给官方处理器，不在这里改
    if (args.length > 0) return null
    const msg = (cmdCtx && cmdCtx.message) || {}
    const current = currentModelOf(msg, cmdCtx && cmdCtx.bot) || MODEL_DEFAULT_LABEL
    return copy.model({ current, choices: MODEL_CHOICES, maxChoices: MODEL_CHOICES_MAX })
  },
}]

/** 认不出说话人时的统一说法（不放任何标识）。 */
const UNKNOWN_SPEAKER_TEXT = copy.UNKNOWN_SPEAKER

/**
 * 把 /bot-remind 的参数切成「时间」和「内容」。
 * 时间可能含空格（「明天 9点」「周五 20:00」），所以从长到短试前缀，
 * 第一个能解析成功的就成，剩下的是内容。
 */
function splitWhen(args) {
  const rest = args.map((a) => String(a || '')).filter(Boolean)
  const maxLen = Math.min(3, rest.length - 1)
  for (let n = maxLen; n >= 1; n--) {
    const when = rest.slice(0, n).join(' ')
    const dueAt = parseWhen(when)
    if (dueAt) {
      const content = rest.slice(n).join(' ').trim()
      if (!content) return null
      return { dueAt, rest: content.slice(0, 200) }
    }
  }
  return null
}

// ── 帮助注入 ──

/** 在官方 /bot-help 输出里插入本板块，格式与官方条目一致。 */
export function appendHelp(content) {
  const text = String(content || '')
  const lines = COMMANDS.map((c) => copy.cmd('/' + c.name) + ' ' + c.description)
  const block = ['', '**QQ 工具箱**', '', ...lines, ''].join('\n')
  // 官方 help 末尾是 > dsh-qqbot vX.Y.Z，插在它前面
  const tail = /\n>\s*dsh-qqbot v[^\n]*\s*$/.exec(text)
  if (!tail) return text + block
  return text.slice(0, tail.index) + block + tail[0]
}

// ── 入站分发 ──

/** 除 /bot-mode 之外的指令名。 */
const EXTRA_NAMES = COMMANDS.map((c) => c.name).filter((n) => n !== 'bot-mode')

/**
 * 解析 /model、/bot-export 这类指令。
 * 它们归官方 slash 中间件管，但官方注册表建在官方插件的闭包里、这边够不着，
 * 所以在入站这一层补个同名匹配，保证指令真的有人接。
 */
export function parseExtraCommand(content) {
  const text = String(content || '').replace(/<@!?[^>]+>/g, '').trim()
  if (!text.startsWith('/')) return null
  const m = /^\/([A-Za-z0-9_-]+)([\s\S]*)$/.exec(text)
  if (!m) return null
  const name = m[1].toLowerCase()
  if (!EXTRA_NAMES.includes(name)) return null
  const rest = m[2].trim()
  return { name, args: rest ? rest.split(/\s+/) : [], raw: rest }
}

/**
 * 造一个和官方 ctx 同形的上下文，跑指令并把返回的文字发出去。
 * 返回 null 表示「放行给官方」，由调用方继续往下走。
 */
async function runCommand(bot, msg, name, args) {
  const ctx = {
    bot,
    message: msg,
    replyTarget: typeof bot.deriveReplyTarget === 'function' ? bot.deriveReplyTarget(msg) : undefined,
    command: { name, args, raw: args.join(' ') },
  }
  try {
    const out = await executeCommand(name, ctx, identityFor(msg.senderId))
    if (out === null) return null
    if (typeof out === 'string' && out && ctx.replyTarget) await bot.sendText(ctx.replyTarget, out)
    return out
  } catch (e) {
    alog('指令执行失败：' + String((e && e.message) || e).slice(0, 80))
    return ''
  }
}

/**
 * 装上指令板块：包装 SDK 的入站分发（链前）与 sendMarkdown（补 help 条目）。
 * 找不到 SDK 或 SDK 改了方法名就静默跳过，不影响其它模块。
 */
export async function installCommands() {
  if (state.done) return state.ok
  let QQBot = null
  for (const p of SDK_PATHS) {
    try { const m = await import(p); if (m && m.QQBot) { QQBot = m.QQBot; break } } catch {}
  }
  if (!QQBot) { alog('指令板块没装上：找不到 qqbot-nodejs SDK'); return false }
  const rawInbound = QQBot.prototype.handleInboundMessage
  if (typeof rawInbound !== 'function') { alog('指令板块没装上：SDK 没有 handleInboundMessage'); return false }

  QQBot.prototype.handleInboundMessage = async function (raw) {
    if (!commandsEnabled()) return rawInbound.call(this, raw)
    const msg = raw || {}
    // 触发方式优先于指令：@ 才回的时候，没 @ 的指令也不理会
    if (triggerAction(triggerMode(), msg) === 'drop') return undefined
    const parsed = parseCommand(msg.content)
    if (parsed) {
      await runCommand(this, msg, parsed.name, parsed.arg ? [parsed.arg] : [])
      return undefined // 指令不往下走，别让 agent 再回一遍
    }
    const extra = parseExtraCommand(msg.content)
    if (extra) {
      const out = await runCommand(this, msg, extra.name, extra.args)
      // null = 需要官方处理（比如 /model 带参数要真切换），继续往下走
      if (out === null) return rawInbound.call(this, raw)
      return undefined
    }
    if (triggerAction(triggerMode(), msg) === 'force') {
      return rawInbound.call(this, { ...msg, rawEventType: 'GROUP_AT_MESSAGE_CREATE' })
    }
    return rawInbound.call(this, raw)
  }

  const rawSendMarkdown = QQBot.prototype.sendMarkdown
  if (typeof rawSendMarkdown === 'function') {
    QQBot.prototype.sendMarkdown = async function (target, content, opts) {
      if (commandsEnabled() && typeof content === 'string' && content.includes('### 🤖 QQ 机器人指令')) {
        content = appendHelp(content)
      }
      return rawSendMarkdown.call(this, target, content, opts)
    }
  }

  state.done = true
  state.ok = true
  alog('指令板块已装：' + COMMANDS.map((c) => '/' + c.name).join('、'))
  return true
}
