const isEn = (locale) => String(locale || '').startsWith('en')
const pick = (locale, zh, en) => (isEn(locale) ? en : zh)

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
      { type: 'text', text: t('点按取消', 'Tap to cancel'), tone: 'muted' },
    ],
  }
}
