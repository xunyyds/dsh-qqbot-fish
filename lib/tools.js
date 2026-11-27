// QQ 工具：全部改走官方 OpenAPI（不再走 8641 NapCat 中继）。
//
// 旧「空壳」的根因：这些工具把 target 当 QQ 号，POST 到本地 /api，官方 bot 模式下
// 没有任何服务监听。现在改为 readCredentials() + access_token + api.sgroup.qq.com。
// 官方 bot 用 OpenID；数字 QQ 号必须配映射。官方没有的群管/资料/拍一拍能力明确报不支持，
// 不再假装成功——这是「空壳」的另一半问题。
import { defineTool } from '@deepseek-ai/dsh-tools'
import { alog } from './stack.js'
import {
  api, readCredentials, resolveTarget, messagePath, sendText, sendMedia,
  recallMessage, uploadMedia, readOpenidMap,
} from './official-api.js'
import { ensureMasterGrant } from './guard.js'

const textRender = (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
const T = 'dsh-qqbot-fish: '
const UNSUPPORTED = (what) => '官方 QQ 机器人开放平台不提供「' + what + '」这类接口（旧 NapCat 能力已下线）。请改用官方支持的读写消息/成员信息接口。'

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
        name: 'qq_group_list',
        description: '列出官方机器人可见的群（群 OpenID + 群名）。官方 bot 不提供分页拉取全部群的接口，只返回已知群。',
        parameters: {},
        output: { schema: { type: 'array' }, render: textRender },
        async execute() {
          // 官方没有「机器人所在群列表」OpenAPI，只能从本插件记录过的群信息里取。
          let rows = []
          try {
            const { readFileSync } = await import('node:fs')
            rows = JSON.parse(readFileSync('/root/.dsh/fish-soul/known-groups.json', 'utf8'))
          } catch {}
          if (!Array.isArray(rows)) rows = []
          return rows.map((g) => ({ group_id: String(g.group_openid || g.group_id || ''), name: String(g.group_name || '') })).filter((g) => g.group_id)
        },
      })

      reg({
        name: 'qq_group_history',
        description: '往前翻官方 bot 缓存的群消息。官方只缓存本轮 @/回复触发前后的少量消息，不能像 NapCat 那样翻历史。',
        parameters: { group_id: { type: 'string', required: true, description: '群 OpenID' }, count: { type: 'number', description: '条数，默认 20' } },
        output: { schema: { type: 'array' }, render: textRender },
        async execute(args) {
          // 直接读官方插件的 history-store 内存单例（不修改官方源码）。
          try {
            const { getHistoryStore } = await import('/root/.dsh/profiles/web/node_modules/@tencent-connect/dsh-qqbot/lib/features/history-store.js')
            const store = getHistoryStore()
            const key = String(args.group_id)
            const items = typeof store.get === 'function' ? await store.get(key) : []
            return Array.isArray(items) ? items.slice(-Math.min(50, Number(args.count) || 20)) : []
          } catch (e) {
            return [{ note: '官方 bot 没有持久群历史；' + String((e && e.message) || e).slice(0, 100) }]
          }
        },
      })

      reg({
        name: 'qq_chat_log',
        description: '往前翻更多群聊记录（官方 bot 只缓存少量最近消息；旧 NapCat 全量历史已不可用）。',
        parameters: { count: { type: 'number', description: '条数，默认 30' } },
        output: { schema: { type: 'string' }, render: textRender },
        async execute(args) {
          const n = Math.min(100, Math.max(1, Number(args.count) || 30))
          try {
            const { getHistoryStore } = await import('/root/.dsh/profiles/web/node_modules/@tencent-connect/dsh-qqbot/lib/features/history-store.js')
            const store = getHistoryStore()
            const all = typeof store.getAll === 'function' ? store.getAll() : {}
            const lines = []
            for (const items of Object.values(all)) if (Array.isArray(items)) lines.push(...items)
            return lines.slice(-n).map((x) => String(x && (x.content || x.raw_message || x.text) || JSON.stringify(x))).join('\n') || '官方 bot 目前没有缓存更多群聊记录。'
          } catch { return '官方 bot 目前没有缓存更多群聊记录。' }
        },
      })

      // ── 官方没有的能力：明确告知，不留空壳 ──
      for (const [name, description, what] of [
        ['qq_poke', '在群里拍一拍某个成员。', '拍一拍'],
        ['qq_set_profile', '改机器人自己的 QQ 资料。', '修改资料'],
        ['qq_set_avatar', '改机器人自己的 QQ 头像。', '修改头像'],
        ['qq_admin', '群管理动作：禁言/踢人/改名片/设管理员/改群名。', '群管理'],
        ['qq_api', '万能通道：调官方桥接的 OneBot 动作。', 'OneBot 万能通道'],
      ]) {
        reg({
          name,
          description,
          parameters: { note: { type: 'string', description: '说明（可选）' } },
          output: { schema: { type: 'string' }, render: textRender },
          async execute() { return UNSUPPORTED(what) },
        })
      }

      alog(T + 'QQ 工具已注册（官方 OpenAPI 版）：' +
        'qq_send_message/qq_send_image/qq_upload_file/qq_recall/qq_member_info/qq_group_list/qq_group_history/qq_chat_log + 5 个能力说明')
    })()
  })
}
