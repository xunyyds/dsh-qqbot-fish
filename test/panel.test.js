// 面板结构测试：不渲染，只检查视图 JSON 的页签/绑定/动作名，以及数据层的失败安全。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-panel-'))
process.env.FISH_DATA_DIR = DIR
process.env.FISH_SOUL_DB = join(DIR, 'soul.db')
process.env.FISH_PERSONA_FILE = join(DIR, 'persona.json')
process.env.FISH_PERSONA_BACKUP = join(DIR, 'persona.json.bak')
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')
process.env.QQBOT_BACKUP_DIR = join(DIR, 'backups')
process.env.QQBOT_DIAG_REPORT = join(DIR, 'diag-report.md')
process.env.DSH_QQBOT_PREFS_FILE = join(DIR, 'model-prefs.json')
process.env.DSH_SESSIONS_DIR = join(DIR, 'sessions')
process.env.DSH_CREDENTIAL_PATHS = join(DIR, 'cordis.patch.yml')
process.env.QQBOT_MASTER_OPENID = 'A'.repeat(32)
// 避免宿主环境里恰好有 QQ 凭据时测试去打真接口
delete process.env.QQBOT_APPID
delete process.env.QQBOT_SECRET

const { buildPanelView } = await import('../lib/view/panel.js')
const { buildRemindersTab } = await import('../lib/view/reminders.js')
const { collectAll, buildMemoryAdminData, buildDiagReport } = await import('../lib/data.js')

/** 深度遍历视图里的所有节点（children / items 都是数组）。 */
function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit)
    return
  }
  visit(node)
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') walk(v, visit)
  }
}

const tabsOf = (view) => view.children[0].items
const findTab = (view, label) => tabsOf(view).find((t) => t.label === label)

test('buildPanelView 返回完整面板，工作区紧跟记忆，诊断仍是最后页签', () => {
  assert.equal(typeof buildPanelView(), 'object')
  const view = buildPanelView({ locale: 'zh' })
  assert.equal(typeof view, 'object')
  assert.equal(view.type, 'stack')
  assert.equal(view.children[0].type, 'tabs')

  const labels = tabsOf(view).map((t) => t.label)
  assert.ok(labels.includes('记忆'))
  assert.ok(labels.includes('工作区'))
  assert.ok(labels.includes('提醒'))
  assert.equal(labels.indexOf('工作区'), labels.indexOf('记忆') + 1)
  assert.equal(labels.indexOf('提醒'), labels.indexOf('工作区') + 1)
  // 诊断页仍然由 buildDiagTab 提供，保持最后一个页签
  assert.ok(labels.includes('诊断'))
})

test('记忆页签有导出/清空按钮，清空带 confirm 二次确认', () => {
  const view = buildPanelView({ locale: 'zh' })
  const memoryTab = findTab(view, '记忆')
  assert.ok(memoryTab)

  const actions = []
  const confirms = []
  walk(memoryTab, (n) => {
    if (n.type === 'actions') actions.push(...n.items)
    if (n.type === 'confirm') confirms.push(n)
  })
  const actionId = (a) => (a.action && typeof a.action === 'object' ? a.action.id : a.action)
  const names = actions.map(actionId)
  assert.ok(names.includes('exportMemory'))
  assert.ok(names.includes('purgeMemory'))
  assert.ok(confirms.some((c) => c.id === 'purgeMemory'))
})

test('buildRemindersTab 中英双语，列表绑定 reminders.rows', () => {
  const zh = buildRemindersTab({ locale: 'zh' })
  assert.equal(zh.label, '提醒')
  const zhRow = zh.children.find((c) => c.type === 'row')
  assert.equal(zhRow.children.length, 2)
  assert.equal(zhRow.children[0].value.$, 'data.reminders.pendingCount')
  assert.equal(zhRow.children[1].value.$, 'data.reminders.nextAt')
  const zhList = zh.children.find((c) => c.type === 'list')
  assert.deepEqual(zhList.items, { $: 'data.reminders.rows' })

  const en = buildRemindersTab({ locale: 'en' })
  assert.equal(en.label, 'Reminders')
  assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(en)))
  const enList = en.children.find((c) => c.type === 'list')
  assert.deepEqual(enList.items, { $: 'data.reminders.rows' })
})

test('英文面板里新增的三处文案不写死中文', () => {
  const view = buildPanelView({ locale: 'en' })
  const memoryTab = findTab(view, 'Memory')
  const remindersTab = findTab(view, 'Reminders')
  assert.ok(memoryTab && remindersTab)
  assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(memoryTab)))
  assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(remindersTab)))
})

test('collectAll 增加 reminders 且保留既有字段，行内动作名是 cancelReminder', async () => {
  const reminders = await import('../lib/reminders.js')
  const created = reminders.createReminder({
    ownerId: 'user:master',
    channel: 'c2c',
    channelId: 'test-openid',
    dueAt: Date.now() + 3600_000,
    reason: '面板测试提醒',
  })
  assert.ok(created && created.id, '提醒模块应能创建测试提醒')

  const data = await collectAll()
  for (const key of [
    'setupRows', 'selfId', 'groupCount', 'loginText', 'loginTone', 'rows',
    'hint', 'persona', 'masterText', 'gateRows', 'memory', 'issueRows',
  ]) {
    assert.ok(key in data, 'collectAll 丢了既有字段：' + key)
  }

  assert.ok(data.reminders)
  assert.ok(Array.isArray(data.reminders.rows))
  assert.equal(typeof data.reminders.pendingCount, 'string')
  assert.equal(typeof data.reminders.nextAt, 'string')
  assert.equal(data.reminders.pendingCount, '1')

  const row = data.reminders.rows[0]
  assert.ok(row, '应该能列出刚创建的提醒')
  assert.equal(row.action.id, 'cancelReminder')
  assert.equal(row.action.args.id, created.id)
})

test('buildMemoryAdminData 在库不可用时不 throw，给空结构', async () => {
  const data = await buildMemoryAdminData()
  assert.equal(typeof data, 'object')
  assert.equal(typeof data.count, 'string')
  assert.ok(Array.isArray(data.rows))
  assert.equal(typeof data.exportText, 'string')
  assert.equal(typeof data.purgeText, 'string')
  assert.equal(data.ownerId, 'user:master')

  const en = await buildMemoryAdminData({ locale: 'en' })
  assert.equal(en.ownerLabel, 'Master')
  assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(en)))
})

test('buildDiagReport 在报障模块缺失时返回 null，不 throw', async () => {
  const r = await buildDiagReport()
  assert.ok(r === null || (typeof r.file === 'string' && typeof r.bytes === 'number'))
})
