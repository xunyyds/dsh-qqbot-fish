const used = new Map()
const MAX_KEYS = 200

export function nextSeq(msgId) {
  const id = String(msgId || '')
  if (!id) return undefined
  const n = (used.get(id) || 0) + 1
  used.delete(id)
  used.set(id, n)
  if (used.size > MAX_KEYS) used.delete(used.keys().next().value)
  return n
}

export function resetSeq() {
  used.clear()
}
