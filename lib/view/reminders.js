// 提醒页视图：只看数据层给的 reminders.rows / pendingCount / nextAt。

// 和 panel.js 的 pick 一样，但这里自己留一份，避免两个视图模块互相 import 成环。
const isEn = (locale) => String(locale || '').startsWith('en')
const pick = (locale, zh, en) => (isEn(locale) ? en : zh)

/**
 * 提醒页签：一行摘要 + 待发列表。
 * 取消动作不写在视图里，由 data.js 给每一行塞 `{ action: { id: 'cancelReminder', args: { id } } }`，
 * 这样列表整体仍然只绑一个数据路径，点哪行就取消哪条。
 */
export function buildRemindersTab(caps) {
  const t = (zh, en) => pick(caps && caps.locale, zh, en)
  const bind = (path) => ({ $: 'data.' + path })

  return {
    label: t('提醒', 'Reminders'),
    children: [
      {
        type: 'row',
        children: [
          { type: 'metric', label: t('待发', 'Pending'), value: bind('reminders.pendingCount'), tone: 'info' },
          { type: 'metric', label: t('最近到期', 'Next due'), value: bind('reminders.nextAt') },
        ],
      },
      { type: 'text', text: t('我的提醒', 'My reminders'), tone: 'muted' },
      { type: 'list', items: bind('reminders.rows') },
      { type: 'text', text: t('点一条提醒可以取消。', 'Tap a reminder to cancel it.'), tone: 'muted' },
    ],
  }
}
