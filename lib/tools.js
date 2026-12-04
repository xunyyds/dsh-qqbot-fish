import { readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { alog } from './stack.js'
import {
  api, sendText, sendMedia,
  recallMessage, uploadMedia, readOpenidMap,
} from './official-api.js'
import { loadDefineTool } from './dsh-tools.js'
import { toolVerdict, sessionIdOf, isMasterTurn } from './guard.js'
import { createBackup } from './backup.js'
import { MAX_TOOL_TEXT_LEN, MAX_UPLOAD_BYTES, GROUP_TITLE_PREFIX } from './config.js'

const textRender = (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
const T = 'dsh-qqbot-fish: '
const UPLOAD_MB = Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)

function checkUploadSize(file) {
  const size = statSync(file).size
  if (size <= MAX_UPLOAD_BYTES) return
  const mb = (size / 1024 / 1024).toFixed(1)
  throw new Error(`文件 ${mb} MB，超过官方单次上传上限 ${UPLOAD_MB} MB`)
}

function targetFromSession(sessionId) {
  const m = String(sessionId || '').match(/:(group|c2c):([0-9A-Fa-f]{32})$/)
  if (!m) return ''
  return (m[1] === 'group' ? 'group:' : 'private:') + m[2]
}

export function registerQQTools(ctx) {
  ctx.inject(['tools'], (scope) => {
    void (async () => {
      const defineTool = await loadDefineTool()
      if (!defineTool) alog(T + 'defineTool 不可用，工具按裸定义注册')
      const registered = []
      const reg = (opts) => {
        const run = opts.execute
        const wrapped = {
          ...opts,
          execute: async (args, exec) => {
            const blocked = toolVerdict(exec, opts.name)
            if (blocked) throw new Error(blocked)
            return await run(args, exec)
          },
        }
        try {
          scope.tools.register(defineTool(wrapped))
          registered.push(opts.name)
        } catch (e) { alog(T + '注册工具失败 ' + opts.name + '：' + String((e && e.message) || e)) }
      }
      const map = () => readOpenidMap()

      reg({
        name: 'qq_send_message',
        description: '以官方机器人身份发一条文本消息。target 写 group:<群OpenID> 或 private:<用户OpenID>（不是 QQ 号）；不带 msgId 为主动发送，带上 msgId 则作为该消息的被动回复。',
        parameters: {
          target: { type: 'string', required: true, description: 'group:<群OpenID> 或 private:<用户OpenID>' },
          text: { type: 'string', required: true, description: `消息正文（≤${MAX_TOOL_TEXT_LEN} 字）` },
          msgId: { type: 'string', description: '可选：回复某条消息的 msg_id' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const text = String(args.text || '').slice(0, MAX_TOOL_TEXT_LEN)
          if (!text) throw new Error('text 不能为空')
          const d = await sendText(args.target, text, map(), { msgId: args.msgId })
          return { ok: true, message_id: String(d && (d.id || d.message_id) || '') }
        },
      })

      reg({
        name: 'qq_send_image',
        description: `上传本地图片并以官方机器人身份发出。target 写 group:<群OpenID> 或 private:<用户OpenID>，file 是本地绝对路径（≤${UPLOAD_MB}MB）。`,
        parameters: {
          target: { type: 'string', required: true, description: 'group:<群OpenID> 或 private:<用户OpenID>' },
          file: { type: 'string', required: true, description: '本地图片绝对路径' },
          msgId: { type: 'string', description: '可选：被动回复要回复的消息 msg_id' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const file = String(args.file || '')
          if (!file.startsWith('/')) throw new Error('file 需要绝对路径')
          checkUploadSize(file)
          const b64 = readFileSync(file).toString('base64')
          const up = await uploadMedia(args.target, 1, b64, '', map())
          const d = await sendMedia(args.target, up.file_info, map(), { msgId: args.msgId })
          return { ok: true, message_id: String(d && (d.id || d.message_id) || '') }
        },
      })

      reg({
        name: 'qq_upload_file',
        description: `上传本地文件并以官方机器人身份发出。target 写 group:<群OpenID> 或 private:<用户OpenID>，file 是本地绝对路径（≤${UPLOAD_MB}MB）。`,
        parameters: {
          target: { type: 'string', required: true, description: 'group:<群OpenID> 或 private:<用户OpenID>' },
          file: { type: 'string', required: true, description: '本地文件绝对路径' },
          name: { type: 'string', description: '显示的文件名' },
          msgId: { type: 'string', description: '可选：被动回复要回复的消息 msg_id' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const file = String(args.file || '')
          if (!file.startsWith('/')) throw new Error('file 需要绝对路径')
          checkUploadSize(file)
          const b64 = readFileSync(file).toString('base64')
          const up = await uploadMedia(args.target, 4, b64, String(args.name || basename(file)), map())
          const d = await sendMedia(args.target, up.file_info, map(), { msgId: args.msgId })
          return { ok: true, message_id: String(d && (d.id || d.message_id) || '') }
        },
      })

      reg({
        name: 'qq_recall',
        description: '撤回官方机器人自己发出的一条消息（按 message_id）。不能撤回别人发的消息。',
        parameters: { message_id: { type: 'string', required: true, description: '消息 ID' }, target: { type: 'string', description: 'group:<群OpenID> 或 private:<用户OpenID>；省略则尝试当前会话' } },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args, exec) {
          const target = String(args.target || '') || targetFromSession(sessionIdOf(exec))
          if (!target) throw new Error('不知道撤回哪里的消息，请传 target（group:<群OpenID> 或 private:<用户OpenID>）')
          const d = await recallMessage(target, args.message_id, map())
          return { ok: true, data: d || null }
        },
      })

      reg({
        name: 'qq_member_info',
        description: '查官方 bot 可见的群成员昵称和群角色。group_id 是群 OpenID，user_id 是成员 OpenID。',
        parameters: {
          group_id: { type: 'string', required: true, description: '群 OpenID' },
          user_id: { type: 'string', required: true, description: '成员 OpenID' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const d = await api('/v2/groups/' + encodeURIComponent(String(args.group_id)) + '/members/' + encodeURIComponent(String(args.user_id)))
          return { name: String(d && (d.username || d.nickname) || ''), role: String(d && d.member_role || ''), joined: '' }
        },
      })

      reg({
        name: 'qq_chat_log',
        description: '往前翻本会话的聊天记录（谁说了什么）。想弄清谁在跟谁说话、刚才聊到哪一步时调用。',
        parameters: {
          session_id: { type: 'string', description: '可选：会话 id，默认当前会话' },
          count: { type: 'number', description: '条数，默认 30，最多 100' },
        },
        output: { schema: { type: 'string' }, render: textRender },
        async execute(args, exec) {
          const { readChatLog } = await import('./session-log.js')
          const n = Math.min(100, Math.max(1, Number(args.count) || 30))
          const sid = isMasterTurn(exec) === true
            ? String(args.session_id || '') || sessionIdOf(exec)
            : sessionIdOf(exec)
          if (!sid) return '没识别出当前会话，请传 session_id。'
          const rows = readChatLog(sid, n)
          if (rows.length === 0) return '这个会话还没有聊天记录。'
          return rows.map((r) => `[${r.who || r.openid || '?'}] ${r.text}`).join('\n')
        },
      })

      reg({
        name: 'qq_group_list',
        description: '列出机器人可触达的群（群标题 + 会话信息）。数据来自本机登记过的 QQ 会话。',
        parameters: {},
        output: { schema: { type: 'array' }, render: textRender },
        async execute() {
          const { listQQSessions } = await import('./session-log.js')
          const sessions = listQQSessions().filter((s) => s.isGroup)
          const seen = new Set()
          const rows = []
          for (const s of sessions) {
            if (seen.has(s.title)) continue
            seen.add(s.title)
            rows.push({ group_id: s.title, name: s.title, session_id: s.id, peers: String(s.peers.length) })
          }
          return rows.length ? rows : [{ group_id: '', name: '还没有群聊会话记录', session_id: '', peers: '0' }]
        },
      })

      reg({
        name: 'qq_group_history',
        description: '翻某个群的最近聊天记录（谁说了什么）。group_id 传群标题、群名或会话 id。',
        parameters: {
          group_id: { type: 'string', description: '群标题、群名或会话 id' },
          count: { type: 'number', description: '条数，默认 20' },
        },
        output: { schema: { type: 'array' }, render: textRender },
        async execute(args, exec) {
          const { listQQSessions, readChatLog } = await import('./session-log.js')
          const n = Math.min(50, Math.max(1, Number(args.count) || 20))
          let sid = String(args.group_id || '')
          if (isMasterTurn(exec) === true) {
            if (sid && !sid.startsWith('session-')) {
              const hit = listQQSessions().find((s) => s.isGroup && (s.title === sid || s.title.startsWith(GROUP_TITLE_PREFIX + sid)))
              if (hit) sid = hit.id
            }
          } else {
            sid = ''
          }
          if (!sid && exec) sid = sessionIdOf(exec)
          const rows = readChatLog(sid, n)
          return rows.length ? rows.map((r) => ({ who: r.who || r.openid || '?', text: r.text, at: r.at })) : [{ who: '', text: '这个群还没有聊天记录', at: 0 }]
        },
      })

      reg({
        name: 'qq_backup',
        description: '备份记忆库与角色卡到本机备份目录，只保留最近 N 份。',
        parameters: {},
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute() {
          const r = createBackup()
          if (!r.ok) throw new Error(r.error)
          return { ok: true, dir: r.dir, files: r.files, removed: r.removed }
        },
      })

      alog(T + `QQ 工具已注册 ${registered.length} 个：${registered.join('、')}`)
    })()
  })
}
