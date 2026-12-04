import { alog } from './stack.js'
import { ownerOf, isMasterId } from './constants.js'
import * as copy from './copy.js'
import { loadDefineTool } from './dsh-tools.js'
import { isQQSession, sessionIdOf } from './guard.js'
import { resolveSpeaker } from './soul.js'
import { readChatLog } from './session-log.js'
import {
  createReminder, listRemindersFor, cancelReminder, describeReminder, describeTime, parseWhen,
} from './reminders.js'

const T = 'dsh-qqbot-fish: '
const textRender = (_a, v) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }]
const textOutput = { schema: { type: 'string' }, render: textRender }
const FISH_ONLY = '这个工具只在 QQ 会话（群聊 / 私聊）里可用。'

function whoOf(exec) {
  if (!isQQSession(exec)) return null
  const sid = String(sessionIdOf(exec) || '')
  const rows = sid ? readChatLog(sid, 6) : []
  let openid = ''
  let nickname = ''
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].openid) { openid = rows[i].openid; nickname = rows[i].who; break }
  }
  if (!openid) return null
  const person = resolveSpeaker(openid, nickname)
  if (!person) return null
  const ownerId = ownerOf(person.canonical_id)
  const isGroup = /:group:/.test(sid)
  const channelId = isGroup ? (/:group:([0-9A-Fa-f]{32})/.exec(sid) || [])[1] || '' : openid
  return { ownerId, channel: isGroup ? 'group' : 'c2c', channelId, isMaster: isMasterId(person.canonical_id) }
}

export function registerReminderTools(ctx) {
  ctx.inject(['tools'], (scope) => {
    void (async () => {
      const defineTool = await loadDefineTool()
      const reg = (opts) => {
        try { scope.tools.register(defineTool(opts)) }
        catch (e) { alog(T + '注册失败 ' + opts.name + '：' + String((e && e.message) || e)) }
      }

      reg({
        name: 'qq_remind',
        description: '给当前说话人设一条到点主动发出的提醒。when 支持 30分钟后 / 明天9点 / 周五20:00 / +2h 这类写法。',
        parameters: {
          when: { type: 'string', required: true, description: '时间，如「30分钟后」「明天9点」' },
          what: { type: 'string', required: true, description: '提醒内容' },
        },
        output: textOutput,
        async execute(args, exec) {
          const who = whoOf(exec)
          if (!who) return FISH_ONLY
          const dueAt = parseWhen(String(args.when || ''))
          if (!dueAt) return copy.remindNeedTime()
          const what = String(args.what || '').trim()
          if (!what) return copy.REMIND_WHAT_EMPTY
          const created = createReminder({
            ownerId: who.ownerId, channel: who.channel, channelId: who.channelId,
            dueAt, reason: what.slice(0, 200), origin: 'tool',
          })
          if (!created) return copy.REMIND_FAILED
          return copy.remindScheduled(describeTime(created.dueAt), what, created.id)
        },
      })

      reg({
        name: 'qq_reminders',
        description: '列出当前说话人还没到点的提醒。',
        parameters: {},
        output: textOutput,
        async execute(_args, exec) {
          const who = whoOf(exec)
          if (!who) return FISH_ONLY
          const rows = listRemindersFor(who.ownerId, { limit: 10 })
          if (!rows.length) return copy.remindEmpty()
          return rows.map((r) => `#${r.id} ${describeReminder(r)}`).join('\n')
        },
      })

      reg({
        name: 'qq_cancel_reminder',
        description: '取消当前说话人的一条提醒（只能取消自己的）。',
        parameters: { id: { type: 'number', required: true, description: '提醒编号' } },
        output: textOutput,
        async execute(args, exec) {
          const who = whoOf(exec)
          if (!who) return FISH_ONLY
          const id = Number(args.id)
          if (!Number.isInteger(id)) return copy.REMIND_ID_INVALID
          return cancelReminder(id, who.ownerId, who.isMaster)
        },
      })

      alog(T + '提醒工具已注册：qq_remind / qq_reminders / qq_cancel_reminder')
    })()
  })
}
