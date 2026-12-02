// 面板视图：只拼 JSON。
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
            // 配置引导：未绑定时由数据层给出条目，配置正确后数组为空，整块自然消失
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
            // 待处理项：正常时是空数组，整块不显示
            { type: 'list', items: bind('issueRows') },
            // 还没设老大时这里会列出最近说话人的 OpenID，方便复制到配置里
            { type: 'list', items: bind('gateRows') },
            { type: 'actions', items: [{ label: t('刷新', 'Refresh'), action: 'refresh', icon: 'refresh' }] },
            { type: 'text', text: t('群里 @ 机器人就能说话。', 'Mention the bot in a group to talk.'), tone: 'muted' },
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
                { label: t('导出记忆', 'Export memory'), action: { id: 'exportMemory', args: { owner: 'user:master' } }, icon: 'download' },
                { label: t('清空我的记忆（需确认）', 'Clear memory (confirm)'), action: { id: 'purgeMemory', args: { owner: 'user:master' } }, icon: 'delete', style: 'plain' },
              ],
            },
            // 清空是破坏性操作：再加一层 confirm，动作处理器应只在 event.value.confirmed 时真删
            {
              type: 'confirm',
              id: 'purgeMemory',
              confirmLabel: t('确认清空', 'Confirm'),
              cancelLabel: t('取消', 'Cancel'),
            },
            { type: 'text', text: t('清空只做软删除，不会动聊天记录；需要再点一次确认。', 'Clearing is a soft delete and keeps chat logs; confirm once more below.'), tone: 'muted' },
            { type: 'actions', items: [{ label: t('刷新', 'Refresh'), action: 'refreshMemory', icon: 'refresh' }] },
          ]),

          buildRemindersTab(caps),

          buildDiagTab(caps),
        ],
      },
    ],
  }
}
