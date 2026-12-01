// 出站钩子：运行时包装 QQBot SDK 的发送方法，应用分条 / 身份保密 / [不回] 过滤 / msg_seq。
// ESM 模块缓存在进程内共享，这里 patch 原型后官方插件创建的实例同样生效；
// 卸载本插件即恢复原行为，不改官方任何源码。
import { processOutbound } from './outbound-filter.js'
import { alog } from './stack.js'
import { SDK_PATHS, MAX_MESSAGE_LEN, MAX_TEXT_BYTES } from './config.js'
import { nextSeq } from './msg-seq.js'

let patched = false

export async function installOutboundHook() {
  if (patched) return true
  let QQBot = null
  for (const p of SDK_PATHS) {
    try { const m = await import(p); if (m && m.QQBot) { QQBot = m.QQBot; break } } catch {}
  }
  if (!QQBot) { alog('出站钩子没装上：找不到 qqbot-nodejs SDK'); return false }

  const rawSendMarkdown = QQBot.prototype.sendMarkdown
  const rawSend = QQBot.prototype.send
  if (typeof rawSendMarkdown !== 'function' && typeof rawSend !== 'function') {
    alog('出站钩子没装上：SDK 没有 sendMarkdown / send')
    return false
  }

  const msgIdOf = (opts) => String((opts && opts.target && opts.target.msgId) || '')
  const seqTaken = (opts) => !!(opts && opts.extra && opts.extra.msg_seq)

  /**
   * 给被动回复补 msg_seq：官方用「msg_id + msg_seq」去重，同一个号重复发会被拒。
   * SDK 自带的序号是「时间 ^ 随机」，重试时会换号，反而可能发重，所以这里自己按 msg_id 递增；
   * 调用方显式写了 msg_seq 就尊重调用方。
   */
  const withSeq = (opts, msgId) => {
    if (!msgId || seqTaken(opts)) return opts
    return { ...opts, extra: { ...(opts.extra || {}), msg_seq: nextSeq(msgId) } }
  }

  if (typeof rawSendMarkdown === 'function') {
    QQBot.prototype.sendMarkdown = async function (target, content, opts) {
      const parts = processOutbound(content, { maxLen: MAX_MESSAGE_LEN })
      if (parts === null) return undefined // [不回]
      let last
      for (const part of parts) last = await rawSendMarkdown.call(this, target, part, opts)
      return last
    }
  }

  // bot.send 是所有消息类型的入口（sendMarkdown 内部也会走到这里）
  if (typeof rawSend === 'function') {
    QQBot.prototype.send = async function (opts) {
      const msgId = msgIdOf(opts)
      const md = opts && opts.markdown
      if (md && typeof md.content === 'string') {
        const parts = processOutbound(md.content, { maxLen: MAX_MESSAGE_LEN })
        if (parts === null) return undefined
        let last
        for (const part of parts) {
          last = await rawSend.call(this, withSeq({ ...opts, markdown: { ...md, content: part } }, msgId))
        }
        return last
      }
      // 纯文本路径：官方对 content 是按字节限长的（约 2000 字节），这里按字节切
      if (opts && typeof opts.content === 'string' && opts.content) {
        const parts = processOutbound(opts.content, { maxLen: MAX_MESSAGE_LEN, maxBytes: MAX_TEXT_BYTES })
        if (parts === null) return undefined
        let last
        for (const part of parts) last = await rawSend.call(this, withSeq({ ...opts, content: part }, msgId))
        return last
      }
      return rawSend.call(this, withSeq(opts, msgId))
    }
  }

  patched = true
  alog('出站钩子已装：分条 / 身份保密 / [不回] 过滤 / msg_seq 生效')
  return true
}
