// 用户可见文案的唯一出口：所有面向 QQ 用户的回复都在这里拼，业务代码不许再拼字符串。
// 规则（来自文案规范）：
// - 身份只有「管理员 / 普通用户」两态；
// - 不出现任何原始标识、凭据、配置键名、环境变量名；
// - 不用夸张表达；
// - 关系只有「亲密」一档，未命中就不出关系行；
// - 简洁 Markdown，指令用反引号；不写表格、不写长段落、不带 emoji 标题。
import { cmdLink } from './commands-link.js'

/** 指令的展示形态：默认用官方可点击标记，平台不支持时降级成反引号。 */
const CLICKABLE = process.env.QQBOT_CLICKABLE_COMMANDS !== '0'

/**
 * 指令展示：`/bot-mode` 这样的短指令。
 * 可点击时点一下就填进输入框，降级时写成 `反引号`。
 */
export function cmd(text, show) {
  const t = String(text || '').trim()
  if (!t) return ''
  if (CLICKABLE) return cmdLink(t, show || t)
  return '`' + t + '`'
}

/** 多行清单：每行一个指令。 */
function cmdLines(items) {
  return items.map((it) => (typeof it === 'string' ? cmd(it) : cmd(it.text, it.show))).join('\n')
}

// ── 固定文案 ──

/** 权限不足：全项目唯一一处，任何管理员指令都返回它。 */
export const DENY = '无权限。该指令仅管理员可用。'

/** 关系只有这一档；未命中返回空串，调用方据此不输出关系行。 */
export const RELATION_CLOSE = '亲密'

// ── 身份 ──

/**
 * /bot-whoami 的正文。
 * @param {{role:'admin'|'user', relation?:string}} who
 */
export function whoami(who) {
  const role = who && who.role === 'admin' ? '管理员' : '普通用户'
  const lines = ['身份：' + role]
  if (who && who.relation) lines.push('关系：' + who.relation)
  return lines.join('\n')
}

// ── 模型 ──

/**
 * /model 的正文：当前模型 + 可切换清单 + 手动用法。
 * @param {{current?:string, choices?:Array<{id:string,name?:string}>, maxChoices?:number}} payload
 */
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

// ── 提醒 ──

/** 设置成功。 */
export function remindOk(when, what, id) {
  const head = '已设定：' + String(when || '') + ' 提醒你「' + String(what || '') + '」'
  if (!id) return head
  return head + '\n取消：' + cmd('/bot-cancel ' + id)
}

/** 提醒列表。 */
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

/** 没有待提醒。 */
export const remindEmpty = '当前没有待提醒的内容。'

/** 时间没看懂：给两个能直接点的例子。 */
export function remindNeedTime() {
  return ['没看懂这个时间。', '可以这样写：', cmdLines(['/bot-remind 30分钟后 关火', '/bot-remind 明天9点 交作业'])].join('\n')
}

/** 用法提示统一走这里，不散落在各 handler。 */
export function usage(name, examples) {
  const ex = Array.isArray(examples) && examples.length ? examples : ['/' + name]
  return ['用法：', cmdLines(ex)].join('\n')
}

/** 没有认出说话人：不给任何标识，只说要重来。 */
export const UNKNOWN_SPEAKER = '没能确认当前说话人，稍后再试一次。'

/** 记忆里没有内容。 */
export const MEMORY_EMPTY = '当前没有相关记忆。'

/** 记忆条目准备删除时给个可点入口。 */
export function memoryHint(id) {
  if (!id) return ''
  return '删除：' + cmd('/bot-forget ' + id)
}

/** 提醒取消结果。 */
export function cancelled(id) {
  return '已取消 #' + id + '。'
}

/** 记忆删除结果。 */
export function forgotten(id) {
  return '已删除 #' + id + '。'
}

/** 触发方式。 */
export function triggerMode(current, isSet) {
  const label = String(current || '').trim() || '跟随宿主配置'
  return ['当前触发方式：' + label, '切换：', cmdLines(['/bot-mode mention', '/bot-mode all'])].join('\n')
}

/** 触发方式已切换。 */
export function triggerSwitched(label) {
  return '已切换为「' + String(label || '') + '」，立即生效。'
}

/** 导出完成。 */
export function exported(count) {
  return '已导出最近 ' + (Number(count) || 0) + ' 条记录。'
}

/** 没有可导出的记录。 */
export const EXPORT_EMPTY = '当前没有可导出的记录。'

/** 这个聊天还没落到本地会话。 */
export const EXPORT_NO_SESSION = '当前聊天还没有本地记录，先聊两句再导出。'

/** 文件发不出去时的降级摘要头。 */
export function exportBriefHead(n) {
  return '文件没发出去，先贴最近 ' + (Number(n) || 0) + ' 条：'
}

/** 提醒没排上（时间越界或存储不可写）。 */
export const REMIND_FAILED = '这条提醒没排上：时间太近或太远，或存储不可写。'

/** 提醒不存在 / 不属于自己。 */
export const REMIND_NOT_FOUND = '没有找到这条提醒。'

/** 记忆不存在 / 不属于自己。 */
export const MEMORY_NOT_FOUND = '没有找到这条记忆。'

/** 记忆条目头。 */
export const MEMORY_HEAD = '记忆：'

/** 通用「做完了」。 */
export function done(text) {
  return String(text || '').trim() || '已完成。'
}

// ── 开发期校验：文案里不许出现的东西 ──

/** 这些词只出现在规范里，永远不能进用户可见回复。 */
export const FORBIDDEN_WORDS = [
  'OpenID', 'openid', 'UserID', 'userid', 'Token', 'token', 'hash',
  'masterOpenid', 'QQBOT_', 'FISH_', 'DSH_HOME', 'soul.db', 'persona.json',
  'qqbot-fish.json', 'provider/model', '老大', '你就是',
]

/**
 * 扫描一段文案里有没有禁止词（`provider/model` 属于用法占位符，允许出现在 /model 里）。
 * 只给测试与开发期用，运行时不做替换——正则改字会误伤正常内容。
 * @returns {string[]} 命中的禁止词
 */
export function findForbidden(text) {
  const s = String(text || '')
  const hits = []
  for (const w of FORBIDDEN_WORDS) {
    if (!s.includes(w)) continue
    // `provider/model` 是规范要求保留的用法占位符，出现在 /model 语境里算合规；
    // 其余禁止词没有例外。
    if (w === 'provider/model' && s.includes('/model')) continue
    hits.push(w)
  }
  return hits
}
