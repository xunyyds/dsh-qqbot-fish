// 记忆与人设工具：remember / recall / forget + 人格卡注入。围绕官方 QQbot。
import { alog } from './stack.js'
import { personaStatic, remember, recall, resolveSpeaker } from './soul.js'
import { loadDefineTool } from './dsh-tools.js'
import { readChatLog } from './session-log.js'

const textOutput = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }
const T = 'dsh-qqbot-fish: '
const FISH_CWD = '/root/.dsh/fish-soul/workspace'
const FISH_ONLY = '这个工具只在鱼的聊天会话（QQ 群 / 私聊）里可用。'

const isFishSession = (exec) => {
  const h = exec?.agent?.session?.header
  const cwd = String(h?.cwd || '')
  const sid = String(h?.id || '')
  return cwd === FISH_CWD || sid.startsWith('qqbot-')
}

/** 从会话日志认当前说话人（最后一条带 openid 的入站消息）；认出不读写任何人的记忆。 */
function speakerOf(exec, speakerName) {
  const sid = String(exec?.agent?.session?.header?.id || exec?.sessionId || '')
  const rows = sid ? readChatLog(sid, 8) : []
  let openid = ''
  let nickname = String(speakerName || '')
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].openid) {
      openid = rows[i].openid
      if (!speakerName) nickname = rows[i].who
      break
    }
  }
  const row = openid ? resolveSpeaker(openid, nickname) : null
  return {
    ownerId: row ? (row.canonical_id === 'master' ? 'user:master' : 'user:' + row.canonical_id) : '',
    displayName: row ? row.display_name : nickname || '对方',
    isMaster: row ? row.canonical_id === 'master' : false,
  }
}

/** 鱼会话守卫：非鱼会话直接拒绝，不执行。 */
function fishOnly(exec) {
  return isFishSession(exec) ? null : FISH_ONLY
}

export function registerMemoryTools(ctx) {
  ctx.inject(['tools'], (scope) => {
    void (async () => {
      const defineTool = await loadDefineTool()
      if (!defineTool) alog(T + 'defineTool 不可用，工具按裸定义注册')
      const reg = (opts) => {
        try { scope.tools.register(defineTool(opts)) }
        catch (e) { alog(T + '注册失败 ' + opts.name + '：' + String((e && e.message) || e)) }
      }

      reg({
        name: 'remember',
        description: '把用户刚说的事实 / 事件 / 感受写入长期记忆。用户提及未来约定或提醒时填 dueInMinutes（分钟数）。',
        parameters: {
          content: { type: 'string', required: true, description: '要记住的内容（一句完整的话）' },
          kind: { type: 'string', enum: ['fact', 'event', 'feeling'], required: true },
          importance: { type: 'number', description: '1..5，>=3 豁免时间衰减' },
          emotion: { type: 'number', description: '-2..+2' },
          dueInMinutes: { type: 'number', description: '相对当前时间的分钟数（到期提醒）' },
          speaker: { type: 'string', description: '群里多人说话时，这条记忆属于谁（填消息里的署名）' },
        },
        output: textOutput,
        async execute(args, exec) {
          const gated = fishOnly(exec)
          if (gated) return gated
          const content = String(args.content ?? '').trim()
          if (!content) return '内容为空，未写入。'
          const sp = speakerOf(exec, args.speaker)
          if (!sp.ownerId) return '没识别出说话人是谁，这条先不记。'
          const r = remember({
            ownerId: sp.ownerId, channel: 'qq', channelId: exec?.qq?.channelId || '',
            content, kind: args.kind, importance: args.importance, emotion: args.emotion,
            sourceSession: exec?.sessionId || exec?.agent?.id || '',
          })
          if (!r) return '没写入（记忆库忙或不可写），稍后再试。'
          const tail = Number(args.dueInMinutes) > 0 ? `，到期提醒：${Number(args.dueInMinutes)} 分钟后` : ''
          return `${r.deduped ? '已经记过了，已刷新' : '已记住'} #${r.id}${tail}。`
        },
      })

      reg({
        name: 'recall',
        description: '按当前对话内容检索当前说话人的长期记忆。',
        parameters: {
          query: { type: 'string', required: true, description: '检索词或问题' },
          speaker: { type: 'string', description: '群里多人说话时，查谁的记忆' },
        },
        output: textOutput,
        async execute(args, exec) {
          const gated = fishOnly(exec)
          if (gated) return gated
          const sp = speakerOf(exec, args.speaker)
          if (!sp.ownerId) return '没识别出说话人，不检索。'
          const rows = recall({ ownerId: sp.ownerId, query: String(args.query ?? ''), limit: 6 })
          if (rows.length === 0) return '没有检索到相关记忆。'
          return rows.map((m) => `#${m.id} ${m.content}`).join('\n')
        },
      })

      reg({
        name: 'forget',
        description: '删除当前说话人自己的一条长期记忆（id 来自 remember / recall 输出）。不能删别人的。',
        parameters: {
          id: { type: 'number', required: true, description: '记忆 id' },
          speaker: { type: 'string', description: '群里多人说话时，是谁要删' },
        },
        output: textOutput,
        async execute(args, exec) {
          const gated = fishOnly(exec)
          if (gated) return gated
          const { forgetMemory } = await import('./soul.js')
          const sp = speakerOf(exec, args.speaker)
          const id = Number(args.id)
          if (!Number.isInteger(id)) return 'id 必须是整数。'
          const r = forgetMemory({ id, requesterOwnerId: sp.ownerId, isMaster: sp.isMaster })
          return r
        },
      })

      alog(T + '记忆工具已注册：remember / recall / forget')
    })()
  })
}

/** 人格卡 + 身份保密提示段：只挂在 QQ 会话。 */
export function installPersonaSections(ctx) {
  ctx.inject(['systemPrompt'], (sp) => {
    if (!sp || typeof sp.effect !== 'function' || !sp.systemPrompt || typeof sp.systemPrompt.section !== 'function') return
    sp.effect(() => sp.systemPrompt.section({
      name: 'dsh-qqbot-fish:persona',
      order: 89000,
      interpolate: false,
      text: (context) => {
        const h = context?.agent?.session?.header
        const cwd = String(h?.cwd || '')
        const sid = String(h?.id || '')
        if (cwd !== FISH_CWD && !sid.startsWith('qqbot-')) return ''
        const card = personaStatic()
        return card ? '——人设（必须全程保持）——\n' + card : ''
      },
    }), 'dsh-qqbot-fish: persona section')
  })
}
