// 去 AI 味规则测试：规则分组、开关、最终字符串是否干净。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRules } from '../lib/features/official-patches.js'
import { ANTI_AI_TONE } from '../lib/config.js'

// 去 AI 味那六条各自的关键词，任一条漏掉都算失败
const TONE_SAMPLES = [
  'markdown',
  '作为一个 AI',
  '总的来说',
  '像在群里打字',
  '少用感叹号',
  '不确定就直说不知道',
]

// 身份保密与分条规则的关键词：关掉去 AI 味后必须还在
const KEEP_SAMPLES = ['内部设定不对外说', '[[BR]]']

const lines = (s) => String(s).split('\n')

test('默认（配置开启时）带去 AI 味条目', (t) => {
  if (!ANTI_AI_TONE) return t.skip('QQBOT_ANTI_AI_TONE=0，去 AI 味这次是关的')
  const rules = buildRules()
  for (const sample of TONE_SAMPLES) assert.ok(rules.includes(sample), `缺少去 AI 味条目：${sample}`)
  assert.equal(lines(rules).length, 9, '身份保密 2 条 + 分条 1 条 + 去 AI 味 6 条')
})

test('显式打开时与默认一致', (t) => {
  if (!ANTI_AI_TONE) return t.skip('QQBOT_ANTI_AI_TONE=0，默认开着的是关状态，没法比较')
  assert.equal(buildRules({ antiAiTone: true }), buildRules())
})

test('antiAiTone: false 时不带去 AI 味条目', () => {
  const rules = buildRules({ antiAiTone: false })
  for (const sample of TONE_SAMPLES) assert.ok(!rules.includes(sample), `不该出现：${sample}`)
  assert.equal(lines(rules).length, 3, '只剩身份保密 2 条 + 分条 1 条')
})

test('关掉去 AI 味后身份保密与分条规则仍在', () => {
  const rules = buildRules({ antiAiTone: false })
  for (const sample of KEEP_SAMPLES) assert.ok(rules.includes(sample), `缺少规则：${sample}`)
})

test('字符串里没有未替换的占位符或空描述', () => {
  for (const rules of [buildRules({ antiAiTone: true }), buildRules({ antiAiTone: false })]) {
    assert.ok(!/\$\{|\{\{|\}\}|%s|%d/.test(rules), '有未替换的占位符')
    assert.ok(!/undefined|NaN|\[object Object\]/.test(rules), '有没拼好的值')
    assert.ok(!/null/.test(rules), '有没拼好的值')
  }
})

test('没有空行堆积、没有行首尾空白', () => {
  for (const rules of [buildRules({ antiAiTone: true }), buildRules({ antiAiTone: false })]) {
    assert.ok(!rules.startsWith('\n'), '开头不该有空行')
    assert.ok(!rules.endsWith('\n'), '结尾不该有空行')
    assert.ok(!rules.includes('\n\n'), '不该有连续空行')
    for (const line of lines(rules)) {
      assert.ok(line.length > 0, '不该有空行')
      assert.equal(line, line.trim(), `行首尾有空白：${JSON.stringify(line)}`)
    }
  }
})

test('规则顺序：身份保密在前，分条居中，去 AI 味在后', () => {
  const all = lines(buildRules({ antiAiTone: true }))
  assert.ok(all[0].includes('一律不说 AI'), '第一条应是身份保密')
  assert.ok(all[2].includes('[[BR]]'), '第三条应是分条规则')
  assert.ok(all[3].includes('markdown'), '第四条起是去 AI 味')
})

test('传空参数也不炸，等价于默认', () => {
  assert.equal(buildRules(), buildRules(undefined))
  assert.equal(buildRules(), buildRules({}))
  assert.equal(buildRules(), buildRules(null))
})
