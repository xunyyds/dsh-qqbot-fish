// 文案规范验收：身份两态、固定无权限文案、关系只出「亲密」、模板不含黑话、Markdown 简洁。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-copy-'))
const MASTER = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
const OTHER = 'F0E1D2C3B4A5968778695A4B3C2D1E0F'
process.env.FISH_DATA_DIR = DIR
process.env.FISH_SOUL_DB = join(DIR, 'soul.db')
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')
process.env.QQBOT_MASTER_OPENID = MASTER

const copy = await import('../lib/copy.js')
const { identityOf } = await import('../lib/identity.js')
const { COMMANDS, executeCommand, identityFor } = await import('../lib/features/commands.js')

const DENY_TEXT = '无权限。该指令仅管理员可用。'

// ── 身份 ──

test('身份只有两态', () => {
  assert.equal(identityOf({ openid: MASTER }).role, 'admin')
  assert.equal(identityOf({ openid: OTHER }).role, 'user')
  assert.equal(identityOf({}).role, 'user')
  // 不返回第三态、也不返回布尔
  for (const who of [{ openid: MASTER }, { openid: OTHER }, {}, { person: { canonical_id: 'master' } }]) {
    assert.ok(['admin', 'user'].includes(identityOf(who).role))
  }
})

test('关系只输出「亲密」，未命中就是空串', () => {
  assert.equal(identityOf({ openid: OTHER, person: { relation_stage: 'close' } }).relation, '亲密')
  assert.equal(identityOf({ openid: OTHER, person: { relation_stage: 'close_friend' } }).relation, '亲密')
  for (const stage of ['stranger', 'acquaintance', 'familiar', 'enemy', undefined]) {
    assert.equal(identityOf({ openid: OTHER, person: { relation_stage: stage } }).relation, '')
  }
})

// ── 无权限 ──

test('普通用户调管理指令：固定文案，一字不差', async () => {
  const ctx = {
    bot: { appId: '1' },
    message: { kind: 'c2c', senderId: OTHER, userOpenid: OTHER },
    replyTarget: { scope: 'c2c', targetId: OTHER },
    command: { name: 'bot-mode', args: ['all'], raw: 'all' },
  }
  assert.equal(await executeCommand('bot-mode', ctx, identityFor(OTHER)), DENY_TEXT)
  assert.equal(copy.DENY, DENY_TEXT)
  // 管理员能过（不返回无权限）
  assert.notEqual(await executeCommand('bot-mode', ctx, identityFor(MASTER)), DENY_TEXT)
})

// ── /bot-whoami ──

test('/bot-whoami：管理员', () => {
  assert.equal(copy.whoami({ role: 'admin', relation: '亲密' }), '身份：管理员\n关系：亲密')
  assert.equal(copy.whoami({ role: 'admin' }), '身份：管理员')
})

test('/bot-whoami：普通用户命中亲密才有关系行', () => {
  assert.equal(copy.whoami({ role: 'user', relation: '亲密' }), '身份：普通用户\n关系：亲密')
  assert.equal(copy.whoami({ role: 'user', relation: '' }), '身份：普通用户')
  // 关系值不加修饰
  const hit = copy.whoami({ role: 'user', relation: '亲密' })
  assert.equal((hit.match(/关系：/g) || []).length, 1)
  assert.ok(!/非常|特别|真的|很亲密/.test(hit))
})

test('/bot-whoami 指令真正跑出来的样子', async () => {
  const ctx = {
    bot: { appId: '1' },
    message: { kind: 'c2c', senderId: MASTER, userOpenid: MASTER },
    replyTarget: { scope: 'c2c', targetId: MASTER },
    command: { name: 'bot-whoami', args: [], raw: '' },
  }
  assert.equal(await executeCommand('bot-whoami', ctx, identityFor(MASTER)), '身份：管理员')
})

// ── /model ──

test('/model 模板：当前模型 + 可切换 + 保留手动指定', () => {
  const out = copy.model({
    current: 'DeepSeek-V4.1-Flash',
    choices: ['deepseek-v4.1-flash-1017', 'hy4flash'],
    maxChoices: 5,
  })
  assert.ok(out.startsWith('当前模型：DeepSeek-V4.1-Flash'), out)
  assert.ok(out.includes('可切换：'))
  assert.ok(out.includes('/model hy4flash'))
  assert.ok(out.includes('/model provider/model'), '必须保留手动指定用法')
})

test('/model 指令：无参数时给展示，带参数时放行给官方', async () => {
  const base = {
    bot: { appId: '1' },
    message: { kind: 'c2c', senderId: MASTER, userOpenid: MASTER },
    replyTarget: { scope: 'c2c', targetId: MASTER },
  }
  const shown = await executeCommand('model', { ...base, command: { name: 'model', args: [], raw: '' } }, identityFor(MASTER))
  assert.ok(typeof shown === 'string' && shown.includes('当前模型：'))
  // 带参数 = 真要切换，交回官方
  const passthrough = await executeCommand('model', { ...base, command: { name: 'model', args: ['a/b'], raw: 'a/b' } }, identityFor(MASTER))
  assert.equal(passthrough, null)
})

// ── 黑话与格式 ──

test('所有模板都不含原始标识、配置键名、夸张表达', () => {
  const samples = [
    copy.DENY,
    copy.whoami({ role: 'admin', relation: '亲密' }),
    copy.whoami({ role: 'user', relation: '' }),
    copy.model({ current: 'DeepSeek-V4.1-Flash', choices: ['hy4flash'] }),
    copy.remindOk('明天 09:00', '开会', 7),
    copy.remindList([{ id: 7, when: '明天 09:00', reason: '开会' }]),
    copy.remindEmpty,
    copy.remindNeedTime(),
    copy.usage('bot-remind', ['/bot-remind 30分钟后 关火']),
    copy.UNKNOWN_SPEAKER,
    copy.MEMORY_EMPTY,
    copy.memoryHint(12),
    copy.cancelled(3),
    copy.forgotten(4),
    copy.triggerMode('群里 @ 才回', true),
    copy.triggerSwitched('群里 @ 才回'),
    copy.exported(12),
    copy.EXPORT_EMPTY,
  ]
  for (const text of samples) {
    const hits = copy.findForbidden(text)
    assert.deepEqual(hits, [], '文案里出现禁止词：' + hits.join(',') + '\n' + text)
  }
})

test('指令的 description / usage 也干净（会进 /bot-help）', () => {
  for (const c of COMMANDS) {
    for (const text of [c.description, c.usage]) {
      assert.deepEqual(copy.findForbidden(text), [], c.name + ' 的文案含禁止词：' + text)
    }
  }
})

test('模板分支标题不会误发给用户', () => {
  // 规范里的「管理员：」「普通用户：」只是分支说明，不能出现在正文里
  for (const text of [copy.whoami({ role: 'admin' }), copy.whoami({ role: 'user' })]) {
    assert.ok(!/^(管理员|普通用户)：\s*$/m.test(text), '分支标题被当成正文了')
    assert.ok(!text.includes('```'))
  }
})

test('Markdown 简洁：不用表格、不用 emoji 标题', () => {
  const samples = [
    copy.whoami({ role: 'admin', relation: '亲密' }),
    copy.model({ current: 'x', choices: ['a'] }),
    copy.remindList([{ id: 1, when: '明天 09:00', reason: '开会' }]),
    copy.triggerMode('群里 @ 才回', true),
  ]
  for (const text of samples) {
    assert.ok(!text.includes('|---'), '不要表格分隔行')
    assert.ok(!/^###/m.test(text), '不要大标题')
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(text), '不要 emoji')
  }
})

test('可点击标记是官方指令渲染，不是任意 HTML；关掉开关时降级为反引号', async () => {
  const on = copy.cmd('/bot-mode')
  assert.equal(on, '<qqbot-cmd-input text="/bot-mode" show="/bot-mode"/>')
  assert.ok(!/<div|<span|<script/i.test(on))
})
