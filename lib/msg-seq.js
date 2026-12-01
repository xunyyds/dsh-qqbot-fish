// 被动回复的 msg_seq：官方要求同一个 msg_id 的多条回复序号递增，
// 而「相同 msg_id + msg_seq」的重复请求会被平台拒绝 —— 正好可以拿来当幂等保护。
// SDK 的 send() 支持 extra 透传，REST 客户端直接拼 body，两边共用这张表。

const used = new Map() // msg_id → 已经用掉的序号
const MAX_KEYS = 200 // 只记最近 200 条，够覆盖官方 60 分钟窗口

/** 下一条回复的序号；没有 msg_id（主动消息）时返回 undefined。 */
export function nextSeq(msgId) {
  const id = String(msgId || '')
  if (!id) return undefined
  const n = (used.get(id) || 0) + 1
  // 重新插入一次，让 Map 的插入顺序等于最近使用顺序，超出上限时淘汰最旧的
  used.delete(id)
  used.set(id, n)
  if (used.size > MAX_KEYS) used.delete(used.keys().next().value)
  return n
}

/** 测试用：把计数清空。 */
export function resetSeq() {
  used.clear()
}
