import { alog } from './stack.js'
import { DAY_MS } from './constants.js'
import { ownerOf, isMasterId } from './constants.js'
import { readPersona, personaStatic, remember, recall, resolveSpeaker, personStageLabel } from './soul.js'
import { loadDefineTool } from './dsh-tools.js'
import { readChatLog } from './session-log.js'
import { isQQSession, sessionIdOf } from './guard.js'
import { selectWorldbook } from './worldbook.js'
import { selectGroupPrompt, groupOpenidOf, loadGroupPrompts } from './group-prompt.js'

const textOutput = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }
const T = 'dsh-qqbot-fish: '

function safeSection(fn) {
  try {
    return fn()
  } catch (e) {
    alog('提示词段落出错（已跳过）：' + String((e && e.message) || e).slice(0, 100))
    return ''
  }
}
const FISH_ONLY = '这个工具只在 QQ 会话（群聊 / 私聊）里可用。'

const MEMORY_INJECT_LIMIT = 3
const MEMORY_INJECT = MEMORY_INJECT_LIMIT > 0 && process.env.QQBOT_MEMORY_INJECT !== '0'

const isFishSession = (exec) => isQQSession(exec) === true

function ago(ts, now) {
  const days = Math.floor((now - Number(ts || 0)) / DAY_MS)
  if (!Number.isFinite(days) || days < 0) return ''
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 30) return `${days} 天前`
  return `${Math.floor(days / 30)} 个月前`
}

export function describeRelation(row, now = Date.now()) {
  if (!row) return ''
  const parts = [`关系：${personStageLabel(row)}`]
  if (Number(row.interaction_count) > 0) parts.push(`聊过 ${Number(row.interaction_count)} 次`)
  const seen = Number(row.last_seen_at) > 0 ? ago(row.last_seen_at, now) : ''
  if (seen) parts.push(`上次 ${seen}`)
  return parts.join('，')
}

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
    ownerId: row ? ownerOf(row.canonical_id) : '',
    displayName: row ? row.display_name : nickname || '对方',
    isMaster: row ? isMasterId(row.canonical_id) : false,
    relation: describeRelation(row),
  }
}

function worldbookText(exec) {
  const sp = speakerOf(exec)
  const sid = String(sessionIdOf(exec) || '')
  const rows = sid ? readChatLog(sid, 6) : []
  const lines = rows.map((r) => String(r.text || '').trim()).filter(Boolean)
  return [sp.displayName, ...lines].filter(Boolean).join('\n')
}

function sessionScope(exec) {
  const sid = String(sessionIdOf(exec) || '')
  return /:c2c:/.test(sid) ? 'c2c' : 'group'
}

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
          const scope = sessionScope(exec)
          const r = remember({
            ownerId: sp.ownerId, channel: 'qq', channelId: exec?.qq?.channelId || '',
            content, kind: args.kind, importance: args.importance, emotion: args.emotion,
            sourceSession: exec?.sessionId || exec?.agent?.id || '',
            visibility: scope === 'c2c' ? 'private' : 'normal',
          })
          if (!r) return '没写入（记忆库忙或不可写），稍后再试。'
          let remindTail = ''
          const mins = Number(args.dueInMinutes) > 0 ? Number(args.dueInMinutes) : 0
          if (mins > 0) {
            const dueAt = Date.now() + mins * MINUTE_MS
            try {
              const rem = await import('./reminders.js')
              const created = rem.createReminder({
                ownerId: sp.ownerId,
                channel: exec?.qq?.kind === 'group' ? 'group' : sessionScope(exec),
                channelId: exec?.qq?.channelId || '',
                dueAt,
                reason: content.slice(0, 200),
                origin: 'remember',
              })
              if (created) {
                const when = rem.describeTime(dueAt)
                remindTail = `，${when}提醒你`
              } else {
                remindTail = '，但这条提醒没排上（时间超出范围或库不可写）'
              }
            } catch (e) {
              alog(T + '提醒模块不可用：' + String((e && e.message) || e).slice(0, 60))
              remindTail = '，但提醒没能排上（提醒模块没装好）'
            }
          }
          return `${r.deduped ? '已经记过了，已刷新' : '已记住'} #${r.id}${remindTail}。`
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
          const rows = recall({
            ownerId: sp.ownerId, query: String(args.query ?? ''), limit: 6,
            excludePrivate: sessionScope(exec) === 'group',
          })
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

export function installSpeakerSection(ctx) {
  ctx.inject(['systemPrompt'], (sp) => {
    if (!sp || typeof sp.effect !== 'function' || !sp.systemPrompt || typeof sp.systemPrompt.section !== 'function') return
    sp.effect(() => sp.systemPrompt.section({
      name: 'dsh-qqbot-fish:speaker',
      order: 88900,
      interpolate: false,
      text: (context) => safeSection(() => {
        if (!isQQSession(context)) return ''
        const sp1 = speakerOf(context)
        if (!sp1.displayName) return ''
        const who = sp1.relation ? `${sp1.displayName}（${sp1.relation}）` : sp1.displayName
        const lines = [`——聊天对象——`, `现在和你说话的是：${who}。对生人客气、对熟人随便，别用同一套语气。`]
        const memo = relevantMemory(sp1.ownerId, context)
        if (memo) lines.push('', '你可能记得的事（自然带出来，别背清单）：', memo)
        return lines.join('\n')
      }),
    }), 'dsh-qqbot-fish: speaker section')
  })
}

function relevantMemory(ownerId, context) {
  if (!MEMORY_INJECT) return ''
  if (!ownerId) return ''
  try {
    const sid = String(sessionIdOf(context) || '')
    const rows = sid ? readChatLog(sid, 6) : []
    const query = rows.map((r) => String(r.text || '')).filter(Boolean).join(' ').slice(0, 200)
    if (!query) return ''
    const hits = recall({ ownerId, query, limit: MEMORY_INJECT_LIMIT, excludePrivate: sessionScope(context) === 'group' })
    return hits.map((m) => '- ' + String(m.content || '').slice(0, 120)).join('\n')
  } catch { return '' }
}

export function installPersonaSections(ctx) {
  ctx.inject(['systemPrompt'], (sp) => {
    if (!sp || typeof sp.effect !== 'function' || !sp.systemPrompt || typeof sp.systemPrompt.section !== 'function') return
    sp.effect(() => sp.systemPrompt.section({
      name: 'dsh-qqbot-fish:persona',
      order: 89000,
      interpolate: false,
      text: (context) => safeSection(() => {
        if (!isQQSession(context)) return ''
        const card = personaStatic()
        const parts = []
        if (card) parts.push('——人设（必须全程保持）——\n' + card)
        const wb = selectWorldbook(readPersona()?.characterBook, worldbookText(context))
        if (wb) parts.push('——世界书——\n' + wb)
        const groupId = groupOpenidOf(sessionIdOf(context))
        if (groupId) {
          const groupPrompt = selectGroupPrompt(loadGroupPrompts(), groupId)
          if (groupPrompt) parts.push('——本群设定——\n' + groupPrompt)
        }
        return parts.join('\n\n')
      }),
    }), 'dsh-qqbot-fish: persona section')
  })
}
