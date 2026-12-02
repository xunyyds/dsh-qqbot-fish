// 提醒工具：让模型自己也能给用户排提醒，不只是靠 /bot-remind 指令。
import { alog } from './stack.js'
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

/** 本轮说话人 → ownerId 与发送目标；认不出就返回空。 */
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
  const ownerId = person.canonical_id === 'master' ? 'user:master' : 'user:' + person.canonical_id
  const isGroup = /:group:/.test(sid)
  const channelId = isGroup ? (/:group:([0-9A-Fa-f]{32})/.exec(sid) || [])[1] || '' : openid
  return { ownerId, channel: isGroup ? 'group' : 'c2c', channelId, isMaster: person.canonical_id === 'master' }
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
          if (!dueAt) return '没看懂这个时间。可以写 30分钟后 / 明天9点 / 周五20:00 / +2h。'
          const what = String(args.what || '').trim()
          if (!what) return '提醒内容不能为空。'
          const created = createReminder({
            ownerId: who.ownerId, channel: who.channel, channelId: who.channelId,
            dueAt, reason: what.slice(0, 200), origin: 'tool',
          })
          if (!created) return '这条提醒没排上：时间太近、超过 30 天，或记忆库不可写。'
          return `已排好：${describeTime(created.dueAt)}提醒你「${what}」（#${created.id}）。`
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
          if (!rows.length) return '还没有还没到点的提醒。'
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
          if (!Number.isInteger(id)) return 'id 必须是整数。'
          return cancelReminder(id, who.ownerId, who.isMaster)
        },
      })

      alog(T + '提醒工具已注册：qq_remind / qq_reminders / qq_cancel_reminder')
    })()
  })
}
