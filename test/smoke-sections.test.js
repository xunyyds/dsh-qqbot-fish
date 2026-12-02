// 冒烟：三个提示词段落在各种上下文下都必须返回字符串、不抛异常。
// 这条测试是为一个真实故障加的 —— 段落里引用了一个没定义的常量，
// 每轮对话都抛 ReferenceError，整轮直接断掉，而单测只覆盖纯函数，照不出来。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-sections-'))
process.env.FISH_DATA_DIR = DIR
process.env.FISH_SOUL_DB = join(DIR, 'soul.db')
process.env.FISH_PERSONA_FILE = join(DIR, 'persona.json')
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')

const memory = await import('../lib/memory.js')
const patches = await import('../lib/features/official-patches.js')
const config = await import('../lib/config.js')

/** 收集一个 install 函数注册进来的所有段落。 */
function collectSections(install) {
  const sections = []
  const sp = {
    systemPrompt: {
      section: (def) => { sections.push(def); return { dispose() {} } },
    },
    effect: (fn) => fn(),
  }
  install({ inject: (deps, fn) => fn(sp) })
  return sections
}

const ctxs = () => [
  ['空上下文', {}],
  ['QQ 会话（无日志）', { agent: { session: { header: { cwd: config.FISH_WORKSPACE, id: 'qqbot-test' } } } }],
  ['QQ 会话（只有 id 前缀）', { agent: { session: { header: { id: 'qqbot-abc' } } } }],
  ['普通会话', { agent: { session: { header: { cwd: '/tmp/x', id: 'session-1' } } } }],
]

test('说话人段落：所有上下文都返回字符串，不抛', () => {
  const sections = collectSections(memory.installSpeakerSection)
  assert.equal(sections.length, 1)
  for (const [name, ctx] of ctxs()) {
    let out
    assert.doesNotThrow(() => { out = sections[0].text(ctx) }, '说话人段落在「' + name + '」抛了')
    assert.equal(typeof out, 'string', '说话人段落在「' + name + '」没返回字符串')
  }
})

test('人设段落：所有上下文都返回字符串，不抛', () => {
  const sections = collectSections(memory.installPersonaSections)
  assert.equal(sections.length, 1)
  for (const [name, ctx] of ctxs()) {
    let out
    assert.doesNotThrow(() => { out = sections[0].text(ctx) }, '人设段落在「' + name + '」抛了')
    assert.equal(typeof out, 'string', '人设段落在「' + name + '」没返回字符串')
  }
})

test('适配规则段落：所有上下文都返回字符串，不抛', () => {
  const sections = collectSections((c) => patches.applyOfficialPatches(c, c.inject ? undefined : undefined))
  // applyOfficialPatches 自己 inject(systemPrompt)，换一种收集方式
  const got = []
  const sp = {
    systemPrompt: { section: (def) => { got.push(def); return { dispose() {} } } },
    effect: (fn) => fn(),
  }
  patches.applyOfficialPatches({}, sp)
  assert.equal(got.length, 1)
  for (const [name, ctx] of ctxs()) {
    let out
    assert.doesNotThrow(() => { out = got[0].text(ctx) }, '适配规则在「' + name + '」抛了')
    assert.equal(typeof out, 'string')
  }
})

test('段落内部抛异常时只返回空串，不影响这一轮（safeSection 兜底）', () => {
  // 造一个必然出错的上下文：header 的 getter 直接抛
  const boom = {
    get agent() { throw new Error('模拟读取会话头失败') },
  }
  const sections = collectSections(memory.installSpeakerSection)
  let out
  assert.doesNotThrow(() => { out = sections[0].text(boom) })
  assert.equal(out, '')
})
