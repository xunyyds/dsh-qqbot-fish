// 出站钩子：运行时包装 QQBot SDK 的发送方法，应用分条 / 身份保密 / [不回] 过滤。
// ESM 模块缓存在进程内共享，这里 patch 原型后官方插件创建的实例同样生效；
// 卸载本插件即恢复原行为，不改官方任何源码。
import { processOutbound } from './outbound-filter.js'
import { alog } from './stack.js'

const SDK_PATHS = [
  '@tencent-connect/qqbot-nodejs',
  '/root/.dsh/profiles/web/node_modules/@tencent-connect/qqbot-nodejs/dist/index.js',
]

let patched = false

export async function installOutboundHook() {
  if (patched) return true
  let QQBot = null
  for (const p of SDK_PATHS) {
    try { const m = await import(p); if (m && m.QQBot) { QQBot = m.QQBot; break } } catch {}
  }
  if (!QQBot) { alog('出站钩子没装上：找不到 qqbot-nodejs SDK'); return false }

  const rawSendMarkdown = QQBot.prototype.sendMarkdown
  if (typeof rawSendMarkdown !== 'function') { alog('出站钩子没装上：SDK 没有 sendMarkdown'); return false }

  QQBot.prototype.sendMarkdown = async function (target, content, opts) {
    const parts = processOutbound(content, { maxLen: 4500 })
    if (parts === null) return undefined // [不回]
    let last
    for (const part of parts) last = await rawSendMarkdown.call(this, target, part, opts)
    return last
  }

  // bot.send（msg_type=2 markdown 路径）同样过滤
  const rawSend = QQBot.prototype.send
  if (typeof rawSend === 'function') {
    QQBot.prototype.send = async function (opts) {
      const md = opts && opts.markdown
      if (md && typeof md.content === 'string') {
        const parts = processOutbound(md.content, { maxLen: 4500 })
        if (parts === null) return undefined
        let last
        for (const part of parts) {
          last = await rawSend.call(this, { ...opts, markdown: { ...md, content: part } })
        }
        return last
      }
      return rawSend.call(this, opts)
    }
  }

  patched = true
  alog('出站钩子已装：分条 / 身份保密 / [不回] 过滤生效')
  return true
}
