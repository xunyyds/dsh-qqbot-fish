import { cmdLink } from './commands-link.js'

const CLICKABLE = process.env.QQBOT_CLICKABLE_COMMANDS !== '0'

export function cmd(text, show) {
  const t = String(text || '').trim()
  if (!t) return ''
  if (CLICKABLE) return cmdLink(t, show || t)
  return '`' + t + '`'
}

function cmdLines(items) {
  return items.map((it) => (typeof it === 'string' ? cmd(it) : cmd(it.text, it.show))).join('\n')
}

export const DENY = '无权限。该指令仅管理员可用。'

export const QQ_GUARD_RULE = '这个会话连着 QQ：只有管理员能动账号相关操作，其他人只能聊天和查资料。'

export const RELATION_CLOSE = '亲密'

export function whoami(who) {
  const role = who && who.role === 'admin' ? '管理员' : '普通用户'
  const lines = ['身份：' + role]
  if (who && who.relation) lines.push('关系：' + who.relation)
  return lines.join('\n')
}

export function model(payload) {
  const p = payload || {}
  const current = String(p.current || '').trim() || '未指定'
  const lines = ['当前模型：' + current]
  const choices = Array.isArray(p.choices) ? p.choices.filter(Boolean) : []
  const max = Math.max(1, Number(p.maxChoices) || 5)
  if (choices.length) {
    lines.push('可切换：')
    for (const c of choices.slice(0, max)) {
      const id = typeof c === 'string' ? c : String(c.id || '')
      if (!id) continue
      const show = typeof c === 'string' ? id : String(c.name || c.id || '')
      lines.push(cmd('/model ' + id, '/' + show))
    }
  }
  lines.push('手动指定：' + cmd('/model provider/model'))
  return lines.join('\n')
}

export function remindOk(when, what, id) {
  const head = '已设定：' + String(when || '') + ' 提醒你「' + String(what || '') + '」'
  if (!id) return head
  return head + '\n取消：' + cmd('/bot-cancel ' + id)
}

export function remindScheduled(when, what, id) {
  return `已排好：${String(when || '')}提醒你「${String(what || '')}」（#${id}）。`
}

export function remindList(rows) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return '当前没有待提醒的内容。'
  const lines = ['待提醒：']
  for (const r of list) {
    const line = '#' + r.id + ' ' + String(r.when || '')
    lines.push(r.reason ? line + ' ' + String(r.reason) : line)
  }
  lines.push('取消：' + cmd('/bot-cancel 编号'))
  return lines.join('\n')
}

export const remindEmpty = '当前没有待提醒的内容。'

export function remindNeedTime() {
  return ['没看懂这个时间。', '可以这样写：', cmdLines(['/bot-remind 30分钟后 关火', '/bot-remind 明天9点 交作业'])].join('\n')
}

export function usage(name, examples) {
  const ex = Array.isArray(examples) && examples.length ? examples : ['/' + name]
  return ['用法：', cmdLines(ex)].join('\n')
}

export const ACTIVE_SEND_HINTS = Object.freeze({
  default: '稍后再试；还不行就改成回复这条消息',
  credentials: '先在设置里绑定官方机器人，再试主动发送',
  rateLimited: '降低发送频率，或调大发送间隔后再试',
  tooLong: '把正文缩短一些再发',
  duplicate: '别再重发同一条；换个序号或直接当已送达处理',
  timeout: '对方可能已经收到，别急着重发；确认后再补发',
  disabled: '主动发送已关闭',
  enableHint: '在设置里打开主动发送后重启；也可以直接回复这条消息',
})

export function activeSendTimeout(ms) {
  return '主动发送超时（' + (Number(ms) || 0) + ' 毫秒没拿到结果）'
}

export function activeSendNote(enabled) {
  return enabled
    ? '主动发送可用：不需要回复消息也能直接发，被拒收时会返回原因和处理建议'
    : '主动发送已关闭，只走回复消息'
}

export const PANEL_TOAST = Object.freeze({
  personaNameEmpty: '名字不能为空',
  personaSaved: (name) => '人设已保存：' + String(name || '').slice(0, 20),
  personaSaveFailed: (e) => '保存失败：' + String(e || '').slice(0, 20),
  setupHint: 'App 设置 › 插件 › QQ 机器人：填 AppID 和密钥',
  pickerUnavailable: '系统文件夹选择器不可用，请直接填路径',
  diagDone: (file) => '报障包已生成：' + String(file || ''),
  diagFailed: (e) => '报障包生成失败：' + String(e || '').slice(0, 30),
  remindIdMissing: '没拿到要取消的提醒编号',
  cancelFailed: (e) => '取消失败：' + String(e || '').slice(0, 30),
  memoryExported: (count, file) => `已导出 ${count} 条到 ${file}`,
  memoryNone: '没有可导出的记忆',
  memoryExportFailed: '导出失败（记忆库不可读）',
  purgeNeedsConfirm: '清空需要再点一次确认',
  memoryPurged: (n) => `已归档 ${n} 条记忆`,
  memoryPurgeFailed: '清空失败（记忆库不可写）',
})

export const UNKNOWN_SPEAKER = '没能确认当前说话人，稍后再试一次。'

export const MEMORY_EMPTY = '当前没有相关记忆。'

export function memoryHint(id) {
  if (!id) return ''
  return '删除：' + cmd('/bot-forget ' + id)
}

export function cancelled(id) {
  return '已取消 #' + id + '。'
}

export function forgotten(id) {
  return '已删除 #' + id + '。'
}

export function triggerMode(current, isSet) {
  const label = String(current || '').trim() || '跟随宿主配置'
  return ['当前触发方式：' + label, '切换：', cmdLines(['/bot-mode mention', '/bot-mode all'])].join('\n')
}

export function triggerSwitched(label) {
  return '已切换为「' + String(label || '') + '」，立即生效。'
}

export function exported(count) {
  return '已导出最近 ' + (Number(count) || 0) + ' 条记录。'
}

export const EXPORT_EMPTY = '当前没有可导出的记录。'

export const EXPORT_NO_SESSION = '当前聊天还没有本地记录，先聊两句再导出。'

export function exportBriefHead(n) {
  return '文件没发出去，先贴最近 ' + (Number(n) || 0) + ' 条：'
}

export const REMIND_FAILED = '这条提醒没排上：时间太近或太远，或存储不可写。'

export const REMIND_WHAT_EMPTY = '提醒内容不能为空。'

export const REMIND_ID_INVALID = '提醒编号必须是整数。'

export const REMIND_NOT_FOUND = '没有找到这条提醒。'

export const MEMORY_NOT_FOUND = '没有找到这条记忆。'

export const MEMORY_HEAD = '记忆：'

export function done(text) {
  return String(text || '').trim() || '已完成。'
}

export const FORBIDDEN_WORDS = [
  'OpenID', 'openid', 'UserID', 'userid', 'Token', 'token', 'hash',
  'masterOpenid', 'QQBOT_', 'FISH_', 'DSH_HOME', 'soul.db', 'persona.json',
  'qqbot-fish.json', 'provider/model', '老大', '你就是',
]

export function findForbidden(text) {
  const s = String(text || '')
  const hits = []
  for (const w of FORBIDDEN_WORDS) {
    if (!s.includes(w)) continue
    if (w === 'provider/model' && s.includes('/model')) continue
    hits.push(w)
  }
  return hits
}
