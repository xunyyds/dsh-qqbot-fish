// QQ 工具：走官方 OpenAPI。官方 bot 用 OpenID，数字 QQ 号必须配映射。
import { defineTool } from '@deepseek-ai/dsh-tools'
import { alog } from './stack.js'
import {
  api, readCredentials, resolveTarget, messagePath, sendText, sendMedia,
  recallMessage, uploadMedia, readOpenidMap,
} from './official-api.js'
import { ensureMasterGrant } from './guard.js'

const textRender = (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
const T = 'dsh-qqbot-fish: '

export function registerQQTools(ctx) {
  ctx.inject(['tools'], (scope) => {
    void (async () => {
      const reg = (opts) => {
        const raw = opts.execute
        const guarded = {
          ...opts,
          execute: async (args, exec) => {
            // 老大门禁：其他人触发的轮次不给调用账号类工具（只读查询也在 guard.js 里区分）
            const verdict = ensureMasterGrant(exec)
            if (verdict && verdict.deny) throw new Error(verdict.reason || '这轮触发者不是老大，不能用 QQ 工具')
            return await raw(args, exec)
          },
        }
        try { scope.tools.register(defineTool(guarded)) }
        catch (e) { alog(T + '注册工具失败 ' + opts.name + '：' + String((e && e.message) || e)) }
      }
      const map = () => readOpenidMap()

      // ── 真正可用的官方能力 ──
      reg({
        name: 'qq_send_message',
        description: '以官方机器人身份发一条文本消息。target 写 group:<群OpenID> 或 private:<用户OpenID>（不是 QQ 号）。',
        parameters: {
          target: { type: 'string', required: true, description: 'group:<群OpenID> 或 private:<用户OpenID>' },
          text: { type: 'string', required: true, description: '消息正文（≤500 字）' },
          msgId: { type: 'string', description: '可选：回复某条消息的 msg_id' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const text = String(args.text || '').slice(0, 500)
          if (!text) throw new Error('text 不能为空')
          const d = await sendText(args.target, text, map(), { msgId: args.msgId })
          return { ok: true, message_id: String(d && (d.id || d.message_id) || '') }
        },
      })

      reg({
        name: 'qq_send_image',
        description: '上传本地图片并以官方机器人身份发出。target 写 group:<群OpenID> 或 private:<用户OpenID>，file 是本地绝对路径（≤5MB）。',
        parameters: {
          target: { type: 'string', required: true, description: 'group:<群OpenID> 或 private:<用户OpenID>' },
          file: { type: 'string', required: true, description: '本地图片绝对路径' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const { readFileSync } = await import('node:fs')
          const file = String(args.file || '')
          if (!file.startsWith('/')) throw new Error('file 需要绝对路径')
          const b64 = readFileSync(file).toString('base64')
          const up = await uploadMedia(args.target, 1, b64, '', map())
          const d = await sendMedia(args.target, up.file_info, map())
          return { ok: true, message_id: String(d && (d.id || d.message_id) || '') }
        },
      })

      reg({
        name: 'qq_upload_file',
        description: '上传本地文件并以官方机器人身份发出。target 写 group:<群OpenID> 或 private:<用户OpenID>，file 是本地绝对路径（≤5MB）。',
        parameters: {
          target: { type: 'string', required: true, description: 'group:<群OpenID> 或 private:<用户OpenID>' },
          file: { type: 'string', required: true, description: '本地文件绝对路径' },
          name: { type: 'string', description: '显示的文件名' },
        },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args) {
          const { readFileSync } = await import('node:fs')
          const { basename } = await import('node:path')
          const file = String(args.file || '')
          if (!file.startsWith('/')) throw new Error('file 需要绝对路径')
          const b64 = readFileSync(file).toString('base64')
          const up = await uploadMedia(args.target, 4, b64, String(args.name || basename(file)), map())
          const d = await sendMedia(args.target, up.file_info, map())
          return { ok: true, message_id: String(d && (d.id || d.message_id) || '') }
        },
      })

      reg({
        name: 'qq_recall',
        description: '撤回官方机器人自己发出的一条消息（按 message_id）。不能撤回别人发的消息。',
        parameters: { message_id: { type: 'string', required: true, description: '消息 ID' }, target: { type: 'string', description: 'group:<群OpenID> 或 private:<用户OpenID>；省略则尝试当前会话' } },
        output: { schema: { type: 'object', additionalProperties: false }, render: textRender },
        async execute(args, exec) {
          const target = String(args.target || (exec && exec.sessionId) || '')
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
          const sid = String(args.session_id || (exec && exec.sessionId) || (exec && exec.agent && exec.agent.id) || '')
          if (!sid) return '没识别出当前会话，请传 session_id。'
          const rows = readChatLog(sid, n)
          if (rows.length === 0) return '这个会话还没有聊天记录。'
          return rows.map((r) => `[${r.who || r.openid || '?'}] ${r.text}`).join('\n')
        },
      })

      reg({
        name: 'qq_group_list',
        description: '列出机器人可触达的群（群名 + 群 OpenID）。数据来自本机登记过的 QQ 会话。',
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
        description: '翻某个群的最近聊天记录（谁说了什么）。group_id 传群名或会话 id。',
        parameters: {
          group_id: { type: 'string', description: '群名或会话 id' },
          count: { type: 'number', description: '条数，默认 20' },
        },
        output: { schema: { type: 'array' }, render: textRender },
        async execute(args, exec) {
          const { listQQSessions, readChatLog } = await import('./session-log.js')
          const n = Math.min(50, Math.max(1, Number(args.count) || 20))
          const key = String(args.group_id || '')
          let sid = key
          if (key && !key.startsWith('session-')) {
            const hit = listQQSessions().find((s) => s.title === key || s.title.includes(key))
            if (hit) sid = hit.id
          }
          if (!sid && exec) {
            sid = (exec && exec.sessionId) || (exec && exec.agent && exec.agent.id) || ''
          }
          const rows = readChatLog(sid, n)
          return rows.length ? rows.map((r) => ({ who: r.who || r.openid || '?', text: r.text, at: r.at })) : [{ who: '', text: '这个群还没有聊天记录', at: 0 }]
        },
      })

      alog(T + 'QQ 工具已注册：9 个（8 个官方 API + 2 个本地会话记录）')
    })()
  })
}
