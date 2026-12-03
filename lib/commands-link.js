const MAX_ATTR = 200

function clean(s) {
  return String(s == null ? '' : s).replace(/[<>"\n\r]/g, ' ').trim().slice(0, MAX_ATTR)
}

export function cmdLink(text, show) {
  const t = clean(text)
  if (!t.startsWith('/')) return String(show == null ? text : show)
  const s = show == null ? t : clean(show)
  return `<qqbot-cmd-input text="${t}" show="${s}"/>`
}

export function linkCommands(text, names) {
  const list = Array.isArray(names) ? names : []
  if (!list.length) return String(text || '')
  const body = list.map((n) => String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const re = new RegExp('(?<![\\w/])/(?:' + body + ')(?![\\w-])', 'g')
  return String(text || '').replace(re, (m) => cmdLink(m))
}
