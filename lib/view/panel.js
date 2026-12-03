import { buildDiagTab } from './diag.js'
import { buildRemindersTab } from './reminders.js'

const isEn = (locale) => String(locale || '').startsWith('en')
const pick = (locale, zh, en) => (isEn(locale) ? en : zh)

export { isEn, pick }

export function buildPanelView(caps) {
  const en = isEn(caps && caps.locale)
  const t = (zh, eng) => (en ? eng : zh)
  const tab = (label, children) => ({ label, children })
  const bind = (path) => ({ $: 'data.' + path })

  return {
    v: 2,
    type: 'stack',
    title: t('QQ 控制台', 'QQ console'),
    children: [
      {
        type: 'tabs',
        items: [
          tab(t('概览', 'Overview'), [
            { type: 'list', items: bind('setupRows') },
            { type: 'callout', text: bind('loginText'), tone: bind('loginTone') },
            {
              type: 'row',
              children: [
                { type: 'metric', label: t('账号', 'Account'), value: bind('selfId') },
                { type: 'metric', label: t('群', 'Groups'), value: bind('groupCount') },
                { type: 'metric', label: t('记忆', 'Memory'), value: bind('memory.totalCount') },
                { type: 'metric', label: t('门禁', 'Gate'), value: bind('masterText') },
              ],
            },
            { type: 'list', items: bind('issueRows') },
            { type: 'list', items: bind('gateRows') },
            { type: 'actions', items: [{ label: t('刷新', 'Refresh'), action: 'refresh', icon: 'refresh' }] },
          ]),

          tab(t('群', 'Groups'), [
            { type: 'text', text: bind('hint'), tone: 'muted' },
            { type: 'list', items: bind('rows') },
            { type: 'actions', items: [{ label: t('刷新', 'Refresh'), action: 'refresh', icon: 'refresh' }] },
          ]),

          tab(t('人设', 'Persona'), [
            { type: 'callout', text: bind('persona.hint'), tone: 'info' },
            {
              type: 'row',
              children: [
                { type: 'metric', label: t('当前', 'Current'), value: bind('persona.currentName'), tone: bind('persona.stateTone') },
                { type: 'metric', label: t('生效范围', 'Scope'), value: bind('persona.scopeText') },
              ],
            },
            {
              type: 'form',
              label: t('编辑人设', 'Edit persona'),
              submit: 'savePersona',
              submitLabel: t('保存人设', 'Save persona'),
              children: [
                { type: 'textField', label: t('名字', 'Name'), bind: 'data.persona.edit.name', maxLength: 40, required: true },
                { type: 'textField', label: t('一句话人设', 'One-line identity'), bind: 'data.persona.edit.anchor', maxLength: 80, multiline: true, maxLines: 2 },
                { type: 'textField', label: t('她是谁', 'Who she is'), bind: 'data.persona.edit.description', maxLength: 2000, multiline: true, maxLines: 8 },
                { type: 'textField', label: t('性格', 'Personality'), bind: 'data.persona.edit.personality', maxLength: 1000, multiline: true, maxLines: 5 },
                { type: 'textField', label: t('每轮提醒', 'Per-turn reminder'), bind: 'data.persona.edit.post_history_instructions', maxLength: 1000, multiline: true, maxLines: 5 },
              ],
            },
            { type: 'actions', items: [{ label: t('刷新', 'Refresh'), action: 'refreshPersona', icon: 'refresh' }] },
          ]),

          tab(t('记忆', 'Memory'), [
            {
              type: 'row',
              children: [
                { type: 'metric', label: t('人', 'People'), value: bind('memory.peopleCount') },
                { type: 'metric', label: t('条数', 'Items'), value: bind('memory.totalCount') },
                { type: 'metric', label: t('最近', 'Latest'), value: bind('memory.latest') },
              ],
            },
            {
              type: 'collapsible',
              label: t('最近记下的', 'Latest memory'),
              expanded: true,
              children: [{ type: 'text', text: bind('memory.latestText') }],
            },
            { type: 'list', items: bind('memory.rows') },
            {
              type: 'actions',
              items: [
                { label: t('导出记忆', 'Export memory'), action: 'exportMemory', icon: 'download' },
                { label: t('清空记忆', 'Clear memory'), action: 'purgeMemory', icon: 'delete', style: 'plain' },
              ],
            },
            {
              type: 'confirm',
              id: 'purgeMemory',
              confirmLabel: t('确认清空', 'Confirm'),
              cancelLabel: t('取消', 'Cancel'),
            },
            { type: 'actions', items: [{ label: t('刷新', 'Refresh'), action: 'refreshMemory', icon: 'refresh' }] },
          ]),

          buildRemindersTab(caps),

          buildDiagTab(caps),
        ],
      },
    ],
  }
}
