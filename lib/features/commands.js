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
import { ownerOf as canonicalOwner, MASTER_ID } from '../constants.js'

export const DENY = copy.DENY

const LABEL = { mention: '群里 @ 才回', all: '群里全部消息都回' }

const EXPORT_DEFAULT = 100

const EXPORT_BRIEF = 15

const MEMORY_BRIEF = 5

const state = { done: false, ok: false }

export function commandsEnabled() {
  return readJsonCached(COMMANDS_FILE).enabled !== false
}

export function triggerMode() {
  const mode = String(readLocalConfig().triggerMode || '').toLowerCase()
  return mode === 'mention' || mode === 'all' ? mode : ''
}

export function identityFor(senderId) {
  const openid = String(senderId || '').trim().toUpperCase()
  const person = openid ? resolveSpeaker(openid, '') : null
  return { openid, person, ...identityOf({ openid, person }) }
}

function ownerOf(identity) {
  const canonical = identity && identity.person && identity.person.canonical_id
  if (!canonical) return ''
  return canonicalOwner(canonical)
}

export function authorize(cmd, identity) {
  if (!cmd) return DENY
  if (!cmd.adminOnly) return ''
  return identity && identity.role === 'admin' ? '' : DENY
}

export async function executeCommand(name, cmdCtx, identity) {
  const cmd = COMMANDS.find((c) => c.name === name)
  if (!cmd) return null
  const blocked = authorize(cmd, identity)
  if (blocked) return blocked
  const ctx = { ...cmdCtx, identity }
  return await cmd.handler(ctx)
}

export function parseCommand(content) {
  const text = String(content || '').replace(/<@!?[^>]+>/g, '').trim()
  if (!text.startsWith('/')) return null
  const m = /^\/([A-Za-z0-9_-]+)(?:\s+(\S+))?\s*$/.exec(text)
  if (!m || m[1].toLowerCase() !== 'bot-mode') return null
  return { name: 'bot-mode', arg: (m[2] || '').toLowerCase() }
}

export function triggerAction(mode, msg) {
  if (!mode || !msg || msg.kind !== 'group') return 'pass'
  const mentioned = msg.rawEventType === 'GROUP_AT_MESSAGE_CREATE' ||
    (Array.isArray(msg.mentions) && msg.mentions.some((m) => m && m.is_you === true))
  if (mentioned) return 'pass'
  return mode === 'all' ? 'force' : 'drop'
}

function argOf(cmdCtx) {
  const args = cmdCtx && cmdCtx.command && cmdCtx.command.args
  return Array.isArray(args) ? String(args[0] || '').trim() : ''
}

function peerOf(msg) {
  const m = msg || {}
  if (m.kind === 'group') return String(m.groupOpenid || '')
  if (m.kind === 'c2c') return String(m.userOpenid || m.senderId || '')
  return ''
}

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

function chatLines(rows) {
  return rows.map((r) => {
    const who = r.who || r.openid || '对方'
    const text = String(r.text || '').replace(/\s+/g, ' ').trim()
    return `- [${who}] ${text}`
  })
}

function exportMarkdown(rows, title) {
  const head = [`# ${title}`, '', `> 最近 ${rows.length} 条 · 导出于 ${new Date().toLocaleString('zh-CN')}`, '']
  return head.concat(chatLines(rows)).join('\n')
}

function lastWordsOf(msg, bot, openid) {
  const sid = sessionIdOf(msg, bot)
  if (!sid) return ''
  const rows = readChatLog(sid, 20)
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i].openid || '').toUpperCase() === openid) return String(rows[i].text || '')
  }
  return ''
}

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
  adminOnly: true,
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
  adminOnly: true,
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
  adminOnly: true,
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
  adminOnly: true,
  description: '取消一个自己的提醒',
  usage: '/bot-cancel <编号>',
  handler: async (cmdCtx) => {
    const identity = cmdCtx.identity || {}
    const id = Number(argOf(cmdCtx))
    if (!Number.isInteger(id) || id <= 0) return copy.usage('bot-cancel', ['/bot-reminders', '/bot-cancel 3'])
    const ownerId = ownerOf(identity)
    if (!ownerId) return UNKNOWN_SPEAKER_TEXT
    const res = cancelReminder(id, ownerId, identity.role === 'admin')
    return /^已取消/.test(res) ? copy.cancelled(id) : copy.REMIND_NOT_FOUND
  },
}, {
  name: 'bot-forget',
  category: 'qqbot',
  scope: 'all',
  adminOnly: true,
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
  adminOnly: true,
  description: '查看当前模型与可切换模型',
  usage: '/model [provider/model]',
  handler: async (cmdCtx) => {
    const args = Array.isArray(cmdCtx?.command?.args) ? cmdCtx.command.args : []
    if (args.length > 0) return null
    const msg = (cmdCtx && cmdCtx.message) || {}
    const current = currentModelOf(msg, cmdCtx && cmdCtx.bot) || MODEL_DEFAULT_LABEL
    return copy.model({ current, choices: MODEL_CHOICES, maxChoices: MODEL_CHOICES_MAX })
  },
}]

const UNKNOWN_SPEAKER_TEXT = copy.UNKNOWN_SPEAKER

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

export function appendHelp(content) {
  const text = String(content || '')
  const lines = COMMANDS.map((c) => copy.cmd('/' + c.name) + ' ' + c.description)
  const block = ['', '**QQ 工具箱**', '', ...lines, ''].join('\n')
  const tail = /\n>\s*dsh-qqbot v[^\n]*\s*$/.exec(text)
  if (!tail) return text + block
  return text.slice(0, tail.index) + block + tail[0]
}

const EXTRA_NAMES = COMMANDS.map((c) => c.name).filter((n) => n !== 'bot-mode')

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
    if (typeof out === 'string' && out && ctx.replyTarget) {
      if (typeof bot.sendMarkdown === 'function') await bot.sendMarkdown(ctx.replyTarget, out)
      else await bot.sendText(ctx.replyTarget, out)
    }
    return out
  } catch (e) {
    alog('指令执行失败：' + String((e && e.message) || e).slice(0, 80))
    return ''
  }
}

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
    if (triggerAction(triggerMode(), msg) === 'drop') return undefined
    const parsed = parseCommand(msg.content)
    if (parsed) {
      await runCommand(this, msg, parsed.name, parsed.arg ? [parsed.arg] : [])
      return undefined
    }
    const extra = parseExtraCommand(msg.content)
    if (extra) {
      const out = await runCommand(this, msg, extra.name, extra.args)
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
