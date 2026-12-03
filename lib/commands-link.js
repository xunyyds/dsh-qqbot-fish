// 可点击指令标记：与官方插件同一套写法。
// 官方 /bot-help 用的是 <qqbot-cmd-input text="/命令 参数" show="/显示文字"/>，
// QQ 客户端会把它渲染成可点的指令气泡。本插件所有提到指令的回复都用这个，
// 不再把「/bot-remind 明天9点 开会」写成纯文本让人手打。
const MAX_ATTR = 200

/** 去掉会破坏属性引号/标签的字符，避免把消息结构弄坏。 */
function clean(s) {
  return String(s == null ? '' : s).replace(/[<>"\n\r]/g, ' ').trim().slice(0, MAX_ATTR)
}

/**
 * 生成一个可点击的指令标记。
 * @param {string} text 点下去会填进输入框的完整指令，如 "/bot-remind 明天9点 开会"
 * @param {string} [show] 气泡上显示的文字，省略时与 text 相同
 */
export function cmdLink(text, show) {
  const t = clean(text)
  if (!t.startsWith('/')) return String(show == null ? text : show)
  const s = show == null ? t : clean(show)
  return `<qqbot-cmd-input text="${t}" show="${s}"/>`
}

/**
 * 把一段纯文本里的「/xxx」自动识别成可点击指令（只认已知指令名，避免误伤路径）。
 * 只链接指令名本身，不猜它后面的参数 —— 自然语言里分不清「/bot-remind 明天9点 开会 和 /etc/passwd」
 * 的参数到哪结束，硬猜会把正文一起吞进可点气泡；参数让用户点了之后自己补。
 */
export function linkCommands(text, names) {
  const list = Array.isArray(names) ? names : []
  if (!list.length) return String(text || '')
  const body = list.map((n) => String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const re = new RegExp('(?<![\\w/])/(?:' + body + ')(?![\\w-])', 'g')
  return String(text || '').replace(re, (m) => cmdLink(m))
}
