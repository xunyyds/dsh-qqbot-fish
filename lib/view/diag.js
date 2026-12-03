import { pick } from './panel.js'

export function buildDiagTab(caps) {
  const t = (zh, en) => pick(caps && caps.locale, zh, en)
  const bind = (path) => ({ $: 'data.' + path })
  return {
    label: t('诊断', 'Diagnostics'),
    children: [
      { type: 'text', text: bind('diag.versionText'), tone: 'muted' },
      { type: 'list', items: bind('diag.rows') },
      {
        type: 'collapsible',
        label: t('能力矩阵', 'Capabilities'),
        expanded: true,
        children: [{ type: 'list', items: bind('diag.featureRows') }],
      },
      { type: 'text', text: t('最近错误', 'Recent errors'), tone: 'muted' },
      { type: 'list', items: bind('diag.errorRows') },
      {
        type: 'actions',
        items: [{ label: t('生成报障包', 'Build report'), action: 'buildDiagReport', icon: 'bug' }],
      },
      {
        type: 'collapsible',
        label: t('日志', 'Logs'),
        children: [{ type: 'list', items: bind('diag.logRows') }],
      },
      { type: 'callout', text: bind('diag.errorText'), tone: bind('diag.errorTone') },
    ],
  }
}
