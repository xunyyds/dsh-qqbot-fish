// 诊断页视图。
import { pick, isEn } from './panel.js'

export function buildDiagTab(caps) {
  const t = (zh, en) => pick(caps && caps.locale, zh, en)
  const bind = (path) => ({ $: 'data.' + path })
  return {
    label: t('诊断', 'Diagnostics'),
    children: [
      { type: 'list', items: bind('diag.rows') },
      {
        type: 'collapsible',
        label: t('日志', 'Logs'),
        children: [{ type: 'list', items: bind('diag.logRows') }],
      },
      { type: 'callout', text: bind('diag.errorText'), tone: bind('diag.errorTone') },
    ],
  }
}
