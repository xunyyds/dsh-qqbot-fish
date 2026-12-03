// 可拆卸的 QQ 指令板块，三个指令：
// - /bot-mode   切换群聊触发方式（@ 才回 / 全部消息都回）
// - /bot-export 把当前聊天的最近若干条记录导出成 markdown（仅老大）
// - /bot-memory 查某个说话人的记忆概况
// 指令定义照官方插件的写法（name / category / scope / description / usage / handler），
// 渲染进 /bot-help 时也用官方的 <qqbot-cmd-input/> 标记。
// 开关：$FISH_DATA_DIR/fish-commands.json 里写 {"enabled": false} 即可整块停用。
import { SDK_PATHS, COMMANDS_FILE, PREFS_FILE, EXPORT_MAX_LINES } from '../config.js'
import { readJsonCached, writeLocalConfig, readLocalConfig } from '../local-config.js'
import { masterOpenid, recall, memoryStats, resolveSpeaker, forgetMemory } from '../soul.js'
import {
  parseWhen, createReminder, listRemindersFor, cancelReminder, describeReminder, describeTime,
} from '../reminders.js'
import { readChatLog } from '../session-log.js'
import { alog } from '../stack.js'
import { cmdLink } from '../commands-link.js'

const DENIED = '⚠️ 无权限执行此命令'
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

function allowed(senderId) {
  const master = masterOpenid()
  if (!master) return true // 还没配老大时不挡，先让用户能配
  return String(senderId || '').toUpperCase() === master
}

/** 指令后面那串参数（官方 slash 中间件按空格切好放进 ctx.command.args）。 */
function argOf(cmdCtx) {
  const args = cmdCtx && cmdCtx.command && cmdCtx.command.args
  return Array.isArray(args) ? String(args[0] || '').trim() : ''
}

/** 当前聊天的对端 OpenID：群聊取群，私聊取对方（私聊的 senderId 就是对方）。 */
function peerOf(msg) {
  const m = msg || {}
  if (m.kind === 'group') return String(m.groupOpenid || '')
  if (m.kind === 'c2c') return String(m.userOpenid || m.senderId || '')
  return ''
}

/**
 * 当前聊天在官方 model-prefs.json 里的 sessionId（也就是会话目录名）。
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

/** 聊天行 → 「- [昵称] 正文」；换行压成空格，免得一条记录被拆成好几行。 */
function chatLines(rows) {
  return rows.map((r) => {
    const who = r.who || r.openid || '未知'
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

/**
 * 这个人的记忆条数。memoryStats 只给条数最多的前几个人，
 * 查不到就返回 null —— 宁可不写数字，也不猜一个。
 */
function memoryCountOf(ownerId) {
  const stats = memoryStats()
  const row = stats && Array.isArray(stats.rows) ? stats.rows.find((r) => String(r.owner) === ownerId) : null
  return row ? Number(row.count) || 0 : null
}

/** 指令本体；handler 签名与官方一致（返回字符串就由调用方发出去）。 */
export const COMMANDS = [{
  name: 'bot-mode',
  category: 'qqbot',
  scope: 'all',
  description: '切换群聊触发方式（@ 才回 / 全部消息）',
  usage: [
    '/bot-mode',
    '',
    '查看当前群聊触发方式。',
    '',
    '/bot-mode mention',
    '群里只有 @ 机器人才触发。',
    '',
    '/bot-mode all',
    '群里所有消息都触发（需要机器人有全量消息权限）。',
  ].join('\n'),
  handler: async (cmdCtx) => {
    if (!allowed(cmdCtx.message && cmdCtx.message.senderId)) return DENIED
    const arg = cmdCtx.command && cmdCtx.command.args ? String(cmdCtx.command.args[0] || '').toLowerCase() : ''
    if (!arg) {
      return `当前触发方式：${LABEL[triggerMode()] || '跟随官方插件配置'}。切换：${cmdLink('/bot-mode mention')} 或 ${cmdLink('/bot-mode all')}`
    }
    if (!LABEL[arg]) return `用法：${cmdLink('/bot-mode mention')} 或 ${cmdLink('/bot-mode all')}`
    writeLocalConfig({ triggerMode: arg })
    return `已切换为「${LABEL[arg]}」，立即生效。`
  },
}, {
  name: 'bot-export',
  category: 'qqbot',
  scope: 'all',
  description: '导出当前聊天的最近记录（markdown 文件）',
  usage: [
    '/bot-export',
    '',
    `把当前聊天的最近 ${EXPORT_DEFAULT} 条记录导出成 markdown 文件发回来。`,
    '',
    '/bot-export 30',
    `只导出最近 30 条（最多 ${EXPORT_MAX_LINES} 条）。`,
    '',
    '仅老大可用；文件发不出去时会退回来贴最近几条。',
  ].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    if (!allowed(msg.senderId)) return DENIED
    const n = Math.max(1, Math.min(EXPORT_MAX_LINES, Number(argOf(cmdCtx)) || EXPORT_DEFAULT))
    const sid = sessionIdOf(msg, cmdCtx && cmdCtx.bot)
    if (!sid) return '这个聊天还没落到本地会话里，先聊两句再导出。'
    const rows = readChatLog(sid, n)
    if (rows.length === 0) return '这个聊天还没有记录可导出。'
    const isGroup = msg.kind === 'group'
    const md = exportMarkdown(rows, isGroup ? '群聊记录' : '私聊记录')
    const peer = peerOf(msg)
    const fileName = `qqbot-${isGroup ? 'group' : 'c2c'}-${peer.slice(-6).toLowerCase() || 'chat'}.md`
    const bot = cmdCtx && cmdCtx.bot
    if (bot && typeof bot.sendFile === 'function' && cmdCtx.replyTarget) {
      try {
        // SDK 的文件源是 { buffer } / { localPath } / { url }，不是裸 Buffer
        await bot.sendFile(cmdCtx.replyTarget, { buffer: Buffer.from(md, 'utf8') }, { fileName })
        return `已导出最近 ${rows.length} 条记录（${fileName}）。`
      } catch (e) {
        // 没有文件消息权限、上传超限都会走到这里：降级成摘要，别让指令白跑
        alog('导出文件没发出去，改发摘要：' + String((e && e.message) || e).slice(0, 80))
      }
    }
    const brief = chatLines(rows.slice(-EXPORT_BRIEF)).map((l) => l.slice(0, 80))
    return [`文件没发出去，先贴最近 ${brief.length} 条：`, ...brief].join('\n')
  },
}, {
  name: 'bot-memory',
  category: 'qqbot',
  scope: 'all',
  description: '查看某个人在这台机器上的记忆概况',
  usage: [
    '/bot-memory',
    '',
    '看看鱼记得你什么：按你最近说过的话，列出相关的几条记忆。',
    '',
    '/bot-memory <OpenID>',
    '查别人的记忆概况（仅老大可用，参数要 32 位 openid）。',
  ].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    const self = String(msg.senderId || '').toUpperCase()
    // 只有 32 位 hex 才当成「查别人」；拼错的参数当没写，免得查到别的人头上
    const arg = argOf(cmdCtx).toUpperCase()
    const target = /^[0-9A-F]{32}$/.test(arg) ? arg : ''
    if (target && target !== self && !allowed(msg.senderId)) return DENIED
    const openid = target || self
    if (!openid) return '没认出你的 OpenID（这条消息没带发送者），先聊两句再来查。'
    const person = resolveSpeaker(openid, '')
    if (!person || !person.canonical_id) return '这个人的记忆还没建立，先聊两句再来查。'
    // 与 memory.js 的 speakerOf 保持一致：老大固定落 user:master
    const ownerId = person.canonical_id === 'master' ? 'user:master' : 'user:' + person.canonical_id
    const query = lastWordsOf(msg, cmdCtx && cmdCtx.bot, openid)
    const hits = query ? recall({ ownerId, query, limit: MEMORY_BRIEF }) : []
    const name = String(person.display_name || '').trim() || (openid === self ? '你' : '这个人')
    const lines = [`**${name}** 的记忆`]
    const total = memoryCountOf(ownerId)
    if (total !== null) lines.push(`库里共 ${total} 条`)
    if (hits.length) lines.push(...hits.map((r) => `#${r.id} ${String(r.content || '').slice(0, 120)}`))
    else lines.push(query ? '还没有相关记忆' : '没找到最近的发言，先聊两句再来查')
    if (hits.length) lines.push('', `不想让我记着就点 ${cmdLink('/bot-forget ' + hits[0].id)}`)
    return lines.join('\n')
  },
}, {
  name: 'bot-remind',
  category: 'qqbot',
  scope: 'all',
  description: '设一个到点主动提醒你的提醒',
  usage: [
    '/bot-remind <时间> <内容>',
    '',
    '到点我会主动发消息提醒你。',
    '',
    '/bot-remind 30分钟后 关火',
    '/bot-remind 明天9点 交作业',
    '/bot-remind 周五20:00 打球',
  ].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    if (!allowed(msg.senderId)) return DENIED
    const args = Array.isArray(cmdCtx?.command?.args) ? cmdCtx.command.args.map(String) : []
    if (args.length < 2) {
      return `用法：${cmdLink('/bot-remind 30分钟后 关火')}（时间写 30分钟后 / 明天9点 / 周五20:00）`
    }
    const parsed = splitWhen(args)
    if (!parsed) {
      return `没看懂这个时间，可以这样写：${cmdLink('/bot-remind 明天9点 交作业')}、${cmdLink('/bot-remind 30分钟后 关火')}`
    }
    const person = resolveSpeaker(msg.senderId, '')
    const ownerId = person ? (person.canonical_id === 'master' ? 'user:master' : 'user:' + person.canonical_id) : ''
    if (!ownerId) return '没认出你是谁，先聊两句再设提醒。'
    const isGroup = msg.kind === 'group'
    const created = createReminder({
      ownerId,
      channel: isGroup ? 'group' : 'c2c',
      channelId: isGroup ? String(msg.groupOpenid || '') : String(msg.userOpenid || msg.senderId || ''),
      dueAt: parsed.dueAt,
      reason: parsed.rest,
      origin: 'command',
    })
    if (!created) return '这条提醒没排上：时间太近或太远（最远 30 天），也可能记忆库不可写。'
    return `好的，${describeTime(created.dueAt)}提醒你：${parsed.rest}\n不想让它响了就点 ${cmdLink('/bot-cancel ' + created.id)}`
  },
}, {
  name: 'bot-reminders',
  category: 'qqbot',
  scope: 'all',
  description: '看看自己还没到点的提醒',
  usage: ['/bot-reminders', '', '列出还没发的提醒；取消用 /bot-cancel <编号>。'].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    const person = resolveSpeaker(msg.senderId, '')
    const ownerId = person ? (person.canonical_id === 'master' ? 'user:master' : 'user:' + person.canonical_id) : ''
    if (!ownerId) return '还没认出你是谁，先聊两句再来查。'
    const rows = listRemindersFor(ownerId, { limit: 10 })
    if (!rows.length) return `你还没有还没到点的提醒。要设一个：${cmdLink('/bot-remind 30分钟后 关火')}`
    return ['你还没到点的提醒（点编号取消）：',
      ...rows.map((r) => `#${r.id} ${describeReminder(r)} —— ${cmdLink('/bot-cancel ' + r.id)}`)].join('\n')
  },
}, {
  name: 'bot-cancel',
  category: 'qqbot',
  scope: 'all',
  description: '取消一个自己的提醒',
  usage: ['/bot-cancel <编号>', '', '编号来自 /bot-reminders。'].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    const id = Number(argOf(cmdCtx))
    if (!Number.isInteger(id) || id <= 0) return `用法：${cmdLink('/bot-reminders')} 先看编号，再 ${cmdLink('/bot-cancel 3')} 这样取消`
    const person = resolveSpeaker(msg.senderId, '')
    const ownerId = person ? (person.canonical_id === 'master' ? 'user:master' : 'user:' + person.canonical_id) : ''
    return cancelReminder(id, ownerId, allowed(msg.senderId))
  },
}, {
  name: 'bot-forget',
  category: 'qqbot',
  scope: 'all',
  description: '忘掉自己的一条记忆',
  usage: ['/bot-forget <编号>', '', '编号来自 /bot-memory 或记忆面板。只能删自己的。'].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    const id = Number(argOf(cmdCtx))
    if (!Number.isInteger(id) || id <= 0) return `用法：${cmdLink('/bot-memory')} 先看编号，再 ${cmdLink('/bot-forget 12')} 这样删`
    const person = resolveSpeaker(msg.senderId, '')
    const ownerId = person ? (person.canonical_id === 'master' ? 'user:master' : 'user:' + person.canonical_id) : ''
    if (!ownerId) return '没认出你是谁，先聊两句再来删。'
    return forgetMemory({ id, requesterOwnerId: ownerId, isMaster: allowed(msg.senderId) })
  },
}, {
  name: 'bot-whoami',
  category: 'qqbot',
  scope: 'all',
  description: '看自己的 OpenID（配老大权限用）',
  usage: ['/bot-whoami', '', '回你自己的 OpenID 和关系阶段。谁都能用，只回自己的。'].join('\n'),
  handler: async (cmdCtx) => {
    const msg = (cmdCtx && cmdCtx.message) || {}
    const openid = String(msg.senderId || '')
    if (!openid) return '这条消息没带发送者信息，换个方式再发一次。'
    const person = resolveSpeaker(openid, '')
    const stage = person ? personStageText(person) : '还没建立记录'
    return [`你的 OpenID：${openid}`, `当前关系：${stage}`, '', '把上面那串填进 QQBOT_MASTER_OPENID 或面板的 masterOpenid，你就是老大。'].join('\n')
  },
}]

/** 关系阶段的中文说法（与 soul.js 的 STAGE_LABEL 对齐，这里不额外引一份表）。 */
function personStageText(person) {
  const map = { stranger: '陌生人', acquaintance: '认识', familiar: '熟', close: '亲近', close_friend: '很熟', enemy: '不对付' }
  return map[person && person.relation_stage] || '陌生人'
}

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

/** 在官方 /bot-help 输出里插入本板块，格式与官方条目一致。 */
export function appendHelp(content) {
  const text = String(content || '')
  const lines = COMMANDS.map((c) => `<qqbot-cmd-input text="/${c.name}" show="/${c.name}"/> ${c.description}`)
  const block = ['', '**dsh-qqbot-fish**', '', ...lines, ''].join('\n')
  // 官方 help 末尾是 > dsh-qqbot vX.Y.Z，插在它前面
  const tail = /\n>\s*dsh-qqbot v[^\n]*\s*$/.exec(text)
  if (!tail) return text + block
  return text.slice(0, tail.index) + block + tail[0]
}

/** 除 /bot-mode 之外的指令名（/bot-export、/bot-memory）。 */
const EXTRA_NAMES = COMMANDS.map((c) => c.name).filter((n) => n !== 'bot-mode')

/**
 * 解析 /bot-export、/bot-memory。
 * 这两个的归属是官方 slash 中间件，parseCommand 只认 /bot-mode，不抢它们；
 * 但官方注册表建在官方插件的闭包里、插件这边够不着，所以在入站这一层补个同名匹配，
 * 保证指令真的有人接：匹配到就自己跑完停住，官方链不会再看到这条消息。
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

/** 造一个和官方 ctx 同形的上下文，跑指令并把返回的文字发出去；出错只记日志。 */
async function runCommand(bot, msg, cmd, args) {
  const ctx = {
    bot,
    message: msg,
    replyTarget: typeof bot.deriveReplyTarget === 'function' ? bot.deriveReplyTarget(msg) : undefined,
    command: { name: cmd.name, args, raw: args.join(' ') },
  }
  try {
    const out = await cmd.handler(ctx)
    if (typeof out === 'string' && out && ctx.replyTarget) await bot.sendText(ctx.replyTarget, out)
    return out
  } catch (e) {
    alog('指令执行失败：' + String((e && e.message) || e).slice(0, 80))
    return undefined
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
      const cmd = COMMANDS.find((c) => c.name === parsed.name)
      if (cmd) await runCommand(this, msg, cmd, parsed.arg ? [parsed.arg] : [])
      return undefined // 指令不往下走，别让 agent 再回一遍
    }
    const extra = parseExtraCommand(msg.content)
    if (extra) {
      const cmd = COMMANDS.find((c) => c.name === extra.name)
      if (cmd) await runCommand(this, msg, cmd, extra.args)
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
  alog('指令板块已装：/bot-mode（触发方式）、/bot-export（导出记录）、/bot-memory（记忆概况）')
  return true
}
