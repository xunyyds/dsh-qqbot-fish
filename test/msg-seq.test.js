// msg_seq：同一个 msg_id 内递增，不同 msg_id 各自计数，没有 msg_id 时不给序号。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextSeq, resetSeq } from '../lib/msg-seq.js'

test('同一个 msg_id 的序号递增', () => {
  resetSeq()
  assert.equal(nextSeq('m1'), 1)
  assert.equal(nextSeq('m1'), 2)
  assert.equal(nextSeq('m1'), 3)
})

test('不同 msg_id 各自从 1 开始', () => {
  resetSeq()
  assert.equal(nextSeq('a'), 1)
  assert.equal(nextSeq('b'), 1)
  assert.equal(nextSeq('a'), 2)
})

test('没有 msg_id（主动消息）不发序号', () => {
  resetSeq()
  assert.equal(nextSeq(''), undefined)
  assert.equal(nextSeq(undefined), undefined)
  assert.equal(nextSeq(null), undefined)
})

test('号数不会因为表满而回退（只淘汰最旧的条目）', () => {
  resetSeq()
  for (let i = 0; i < 250; i++) nextSeq('k' + i)
  assert.equal(nextSeq('k249'), 2) // 最近的还在
  assert.equal(nextSeq('k0'), 1) // 最旧的被淘汰，重新从 1 开始
})
