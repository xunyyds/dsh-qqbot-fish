// 记忆与人设工具：remember / recall / forget + 人格卡注入。围绕官方 QQbot。
import { alog } from './stack.js'
import { readPersona, personaStatic, remember, recall, resolveSpeaker, personStageLabel } from './soul.js'
import { loadDefineTool } from './dsh-tools.js'
import { readChatLog } from './session-log.js'
import { isQQSession, sessionIdOf } from './guard.js'
import { selectWorldbook } from './worldbook.js'
import { selectGroupPrompt, groupOpenidOf, loadGroupPrompts } from './group-prompt.js'

const textOutput = { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: String(v) }] }
const T = 'dsh-qqbot-fish: '
/**
 * 提示词段落的兜底：任何异常都只丢这一段，并记一行日志。
 * 段落是每轮都要算的，一处漏掉的变量就能把整轮对话打断（真实踩过）。
 */
function safeSection(fn) {
  try {
    return fn()
  } catch (e) {
    alog('提示词段落出错（已跳过）：' + String((e && e.message) || e).slice(0, 100))
    return ''
  }
}
const FISH_ONLY = '这个工具只在 QQ 会话（群聊 / 私聊）里可用。'

/**
 * 每轮往提示词里带几条「你可能记得的事」。
 * 不给这几行，模型不会主动去调 recall，记得的东西等于白记；
 * 给太多又会把上下文和预算吃掉，3 条是聊下来的平衡点。
 * 设 0 或 false 关掉。
 */
const MEMORY_INJECT_LIMIT = 3
const MEMORY_INJECT = MEMORY_INJECT_LIMIT > 0 && process.env.QQBOT_MEMORY_INJECT !== '0'

const isFishSession = (exec) => isQQSession(exec) === true

function ago(ts, now) {
  const days = Math.floor((now - Number(ts || 0)) / 86400000)
  if (!Number.isFinite(days) || days < 0) return ''
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 30) return `${days} 天前`
  return `${Math.floor(days / 30)} 个月前`
}

/** 一句话说清「对面是谁、关系到哪一步」，给提示词用。 */
export function describeRelation(row, now = Date.now()) {
  if (!row) return ''
  const parts = [`关系：${personStageLabel(row)}`]
  if (Number(row.interaction_count) > 0) parts.push(`聊过 ${Number(row.interaction_count)} 次`)
  const seen = Number(row.last_seen_at) > 0 ? ago(row.last_seen_at, now) : ''
  if (seen) parts.push(`上次 ${seen}`)
  return parts.join('，')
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
    relation: describeRelation(row),
  }
}

/** 世界书触发文本：当前说话人 + 最近几句聊天（跳过没有正文的行）。 */
function worldbookText(exec) {
  const sp = speakerOf(exec)
  const sid = String(sessionIdOf(exec) || '')
  const rows = sid ? readChatLog(sid, 6) : []
  const lines = rows.map((r) => String(r.text || '').trim()).filter(Boolean)
  return [sp.displayName, ...lines].filter(Boolean).join('\n')
}

/** 群聊还是私聊：私聊里记下的东西标成 private，群里召回时不带。 */
function sessionScope(exec) {
  const sid = String(sessionIdOf(exec) || '')
  return /:c2c:/.test(sid) ? 'c2c' : 'group'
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
          const scope = sessionScope(exec)
          const r = remember({
            ownerId: sp.ownerId, channel: 'qq', channelId: exec?.qq?.channelId || '',
            content, kind: args.kind, importance: args.importance, emotion: args.emotion,
            sourceSession: exec?.sessionId || exec?.agent?.id || '',
            visibility: scope === 'c2c' ? 'private' : 'normal',
          })
          if (!r) return '没写入（记忆库忙或不可写），稍后再试。'
          // dueInMinutes 不是一句好听话术：真要排一条提醒，到期由调度器主动发出去
          let remindTail = ''
          const mins = Number(args.dueInMinutes) > 0 ? Number(args.dueInMinutes) : 0
          if (mins > 0) {
            const dueAt = Date.now() + mins * 60_000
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

/** 人格卡 + 身份保密提示段：只挂在 QQ 会话。 */
/** 说话人段落：只挂在 QQ 会话，告诉模型对面是谁、关系多熟、以及可能记得的事。 */
export function installSpeakerSection(ctx) {
  ctx.inject(['systemPrompt'], (sp) => {
    if (!sp || typeof sp.effect !== 'function' || !sp.systemPrompt || typeof sp.systemPrompt.section !== 'function') return
    sp.effect(() => sp.systemPrompt.section({
      name: 'dsh-qqbot-fish:speaker',
      order: 88900,
      interpolate: false,
      // 提示词段落自己出错不该炸掉整轮对话：拿不到就少这一段，照常回复
      text: (context) => safeSection(() => {
        if (!isQQSession(context)) return ''
        const sp1 = speakerOf(context)
        if (!sp1.displayName) return ''
        const who = sp1.relation ? `${sp1.displayName}（${sp1.relation}）` : sp1.displayName
        const lines = [`——聊天对象——`, `现在和你说话的是：${who}。对生人客气、对熟人随便，别用同一套语气。`]
        // 顺手把「可能记得的事」带上：不给模型这几个字，它就不会主动回忆
        const memo = relevantMemory(sp1.ownerId, context)
        if (memo) lines.push('', '你可能记得的事（自然带出来，别背清单）：', memo)
        return lines.join('\n')
      }),
    }), 'dsh-qqbot-fish: speaker section')
  })
}

/** 按当前说话人 + 最近几句聊天捞 3 条相关记忆；失败静默，不拖慢这一轮。 */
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
        // 世界书按最近几句聊天触发，没命中就不占字数
        const wb = selectWorldbook(readPersona()?.characterBook, worldbookText(context))
        if (wb) parts.push('——世界书——\n' + wb)
        // 每个群的额外设定（qqbot-groups.json）：只认群会话，私聊不追加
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
