// 诊断页视图：版本、凭据与接口状态、能力矩阵、最近错误、一键报障包。
import { pick } from './panel.js'

export function buildDiagTab(caps) {
  const t = (zh, en) => pick(caps && caps.locale, zh, en)
  const bind = (path) => ({ $: 'data.' + path })
  return {
    label: t('诊断', 'Diagnostics'),
    children: [
      // 版本行：插件 / Node / 宿主，一眼看出跑的是哪套环境
      { type: 'text', text: bind('diag.versionText'), tone: 'muted' },
      // 凭据与官方接口连通性（原有内容）
      { type: 'list', items: bind('diag.rows') },
      // 能力矩阵：compatRows 的结果；没探测到时置灰提示
      {
        type: 'collapsible',
        label: t('能力矩阵', 'Capabilities'),
        expanded: true,
        children: [{ type: 'list', items: bind('diag.featureRows') }],
      },
      // 最近错误：数据层已截到 5 条，新的在前
      { type: 'text', text: t('最近错误', 'Recent errors'), tone: 'muted' },
      { type: 'list', items: bind('diag.errorRows') },
      // 一键报障：动作名由数据层接线，生成的文件落在数据目录
      {
        type: 'actions',
        items: [{ label: t('生成报障包', 'Build report'), action: 'buildDiagReport', icon: 'bug' }],
      },
      {
        type: 'text',
        text: t('报障包已脱敏，可直接贴给开发者。', 'The report is redacted and ready to share.'),
        tone: 'muted',
      },
      // 日志尾部（原有内容）
      {
        type: 'collapsible',
        label: t('日志', 'Logs'),
        children: [{ type: 'list', items: bind('diag.logRows') }],
      },
      { type: 'callout', text: bind('diag.errorText'), tone: bind('diag.errorTone') },
    ],
  }
}
