// 诊断页视图：端口健康 → 失败原因 → 账号/桥接/自启 → 日志尾部 → 动作行。
// 只拼 JSON，不读文件、不发请求；文案一律 pick(locale, 中文, English)。
import { pick, isEn } from './panel.js'

// 端口顺序和 lib/features/diag.js 的 PORTS 一致，按索引绑定。
export function buildDiagTab(caps) {
  const en = isEn(caps && caps.locale)
  const t = (zh, eng) => pick(caps && caps.locale, zh, eng)
  const port = (i, label) => ({
    label,
    value: { $: 'data.diag.ports[' + i + '].mark' },
    tone: { $: 'data.diag.ports[' + i + '].tone' },
  })

  return {
    label: t('诊断', 'Diagnostics'),
    children: [
      {
        type: 'keyValue',
        items: [
          port(0, t('官方桥接', 'Bridge') + ' 8641'),
          port(1, t('策略 WS', 'Policy WS') + ' 8645'),
        ],
      },
      {
        type: 'callout',
        text: { $: en ? 'data.diag.errorTextEn' : 'data.diag.errorText' },
        tone: { $: 'data.diag.errorTone' },
      },
      { type: 'list', items: { $: en ? 'data.diag.rowsEn' : 'data.diag.rows' } },
      {
        type: 'collapsible',
        label: t('日志尾部（10 行）', 'Log tail (10 lines)'),
        expanded: false,
        children: [{ type: 'list', items: { $: 'data.diag.logRows' } }],
      },
      {
        type: 'actions',
        items: [
          { label: t('刷新', 'Refresh'), action: 'refresh', icon: 'refresh' },
          { label: t('重启', 'Restart'), action: 'restartStack', icon: 'restart' },
        ],
      },
    ],
  }
}
