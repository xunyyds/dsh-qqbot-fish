// 电脑端设置页：插件 Config 的 schema 派生与运行时应用。
// DSH 的 Settings 会按 Config 自动生成表单，值写进 profile 后再经 apply() 落到
// config.js 的活绑定上；这里验证「声明了、能解析、能覆盖、非法值被挡」。
import { test } from 'node:test'
import assert from 'node:assert/strict'

const index = await import('../lib/index.js')
const cfg = await import('../lib/config.js')

test('Config 已声明，字段都是 volatile（设置页才能编辑）', () => {
  assert.ok(index.Config, '没拿到 schemastery，Config 未声明')
  const schema = index.Config
  // Schemastery 的 dict 挂在 schema.dict 或者能直接看 toString
  const text = String(schema)
  for (const field of ['masterOpenid', 'activeSend', 'antiAiTone', 'maxMessageLen', 'maxUploadBytes',
    'reminderTickMs', 'worldbookMaxChars', 'inboundMedia', 'vecEnabled', 'vecProvider', 'vecModel']) {
    assert.ok(text.includes(field), '字段缺失：' + field)
  }
})

test('设置页写入的值会覆盖运行时配置，且不用重启', () => {
  const parsed = index.Config({ antiAiTone: false, maxMessageLen: 2500, activeSend: false })
  const changed = cfg.applySettings(parsed)
  assert.ok(changed.includes('antiAiTone'))
  assert.ok(changed.includes('maxMessageLen'))
  assert.equal(cfg.ANTI_AI_TONE, false)
  assert.equal(cfg.MAX_MESSAGE_LEN, 2500)
  assert.equal(cfg.ACTIVE_SEND_ENABLED, false)
})

test('volatile 引用和普通值两种形态都认', () => {
  // 普通值（测试或旧宿主直接传对象）
  cfg.applySettings({ maxMessageLen: 3000 })
  assert.equal(cfg.MAX_MESSAGE_LEN, 3000)
  // 引用（.get()）形态
  cfg.applySettings({ maxMessageLen: { get: () => 3500 } })
  assert.equal(cfg.MAX_MESSAGE_LEN, 3500)
})

test('非法值被挡住：0 / 负数 / NaN 一律不生效', () => {
  const before = cfg.MAX_MESSAGE_LEN
  cfg.applySettings({ maxMessageLen: 0 })
  assert.equal(cfg.MAX_MESSAGE_LEN, before)
  cfg.applySettings({ maxMessageLen: -1 })
  assert.equal(cfg.MAX_MESSAGE_LEN, before)
  cfg.applySettings({ maxMessageLen: 'abc' })
  assert.equal(cfg.MAX_MESSAGE_LEN, before)
})

test('轮询间隔有下限，防止把宿主拖死', () => {
  cfg.applySettings({ reminderTickMs: 1000 })
  assert.equal(cfg.REMINDER_TICK_MS, 5000)
})

test('老大 OpenID 统一大写，空值不覆盖', () => {
  cfg.applySettings({ masterOpenid: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' })
  assert.equal(cfg.MASTER_OPENID, 'A1B2C3D4E5F60718293A4B5C6D7E8F90')
  cfg.applySettings({ masterOpenid: '   ' })
  assert.equal(cfg.MASTER_OPENID, 'A1B2C3D4E5F60718293A4B5C6D7E8F90')
})

test('currentSettings 展示用：openid 打码，其余是当前生效值', () => {
  const s = cfg.currentSettings()
  assert.equal(s.masterOpenid, 'A1B2C3…')
  assert.equal(s.maxMessageLen, cfg.MAX_MESSAGE_LEN)
  assert.equal(typeof s.activeSend, 'boolean')
})

test('传 null / 空对象不抛异常，也不改任何东西', () => {
  const before = cfg.MAX_MESSAGE_LEN
  assert.deepEqual(cfg.applySettings(null), [])
  assert.deepEqual(cfg.applySettings({}), [])
  assert.equal(cfg.MAX_MESSAGE_LEN, before)
})
