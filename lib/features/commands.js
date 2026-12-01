// 可拆卸的 QQ 指令板块：/bot-mode 切换群聊触发方式（@ 才回 / 全部消息都回）。
// 指令定义照官方插件的写法（name / category / scope / description / usage / handler），
// 渲染进 /bot-help 时也用官方的 <qqbot-cmd-input/> 标记。
// 开关：$FISH_DATA_DIR/fish-commands.json 里写 {"enabled": false} 即可整块停用。
import { SDK_PATHS, COMMANDS_FILE } from '../config.js'
import { readJsonCached, writeLocalConfig, readLocalConfig } from '../local-config.js'
import { masterOpenid } from '../soul.js'
import { alog } from '../stack.js'

const DENIED = '⚠️ 无权限执行此命令'
const LABEL = { mention: '群里 @ 才回', all: '群里全部消息都回' }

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
    if (!arg) return `当前触发方式：${LABEL[triggerMode()] || '跟随官方插件配置'}。切换：/bot-mode mention | /bot-mode all`
    if (!LABEL[arg]) return '用法：/bot-mode mention | /bot-mode all'
    writeLocalConfig({ triggerMode: arg })
    return `已切换为「${LABEL[arg]}」，立即生效。`
  },
}]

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
      const ctx = {
        bot: this,
        message: msg,
        replyTarget: typeof this.deriveReplyTarget === 'function' ? this.deriveReplyTarget(msg) : undefined,
        command: { name: parsed.name, args: parsed.arg ? [parsed.arg] : [], raw: parsed.arg || '' },
      }
      const cmd = COMMANDS.find((c) => c.name === parsed.name)
      try {
        const out = await cmd.handler(ctx)
        if (typeof out === 'string' && out && ctx.replyTarget) await this.sendText(ctx.replyTarget, out)
      } catch (e) {
        alog('指令执行失败：' + String((e && e.message) || e).slice(0, 80))
      }
      return undefined // 指令不往下走，别让 agent 再回一遍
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
  alog('指令板块已装：/bot-mode（触发方式切换）')
  return true
}
