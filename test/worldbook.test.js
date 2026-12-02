// 世界书：按关键词从 character_book 选条目，按预算拼成 markdown。
// config.js 在 import 时读 env，所以先把预算指到小值再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.QQBOT_WORLDBOOK_MAX_CHARS = '40'
const { selectWorldbook } = await import('../lib/worldbook.js')

const book = (entries) => ({ entries })

test('中文关键词命中，拼成 markdown 列表项', () => {
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '鱼是主角' }]), '今天想吃鱼'), '- 鱼是主角')
})

test('关键词不在文本里就不出', () => {
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '鱼是主角' }]), '今天天气不错'), '')
})

test('英文关键词忽略大小写', () => {
  assert.equal(selectWorldbook(book([{ keys: ['Alice'], content: '爱丽丝是妹妹' }]), '刚刚 ALICE 来了'), '- 爱丽丝是妹妹')
})

test('多个关键词任一命中就算', () => {
  assert.equal(selectWorldbook(book([{ keys: ['猫', '狗'], content: '会说话' }]), '我家的狗'), '- 会说话')
})

test('constant 条目不用触发词，空文本也出', () => {
  assert.equal(selectWorldbook(book([{ keys: ['没人提'], content: '基础设定', constant: true }]), ''), '- 基础设定')
})

test('enabled:false 的条目跳过，哪怕关键词命中', () => {
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '关掉的设定', enabled: false }]), '说鱼'), '')
})

test('enabled:false 比 constant 优先，也跳过', () => {
  assert.equal(selectWorldbook(book([{ content: '藏起来的设定', constant: true, enabled: false }]), '随便'), '')
})

test('没有正文的条目跳过', () => {
  const entries = [{ keys: ['鱼'], content: '   ' }, { keys: ['鱼'], content: null }]
  assert.equal(selectWorldbook(book(entries), '说鱼'), '')
})

test('按 insertion_order 升序，相同顺序保持原顺序', () => {
  const entries = [
    { keys: ['鱼'], content: '第三', insertion_order: 2 },
    { keys: ['鱼'], content: '第一', insertion_order: 0 },
    { keys: ['鱼'], content: '第二甲', insertion_order: 1 },
    { keys: ['鱼'], content: '第二乙', insertion_order: 1 },
  ]
  assert.equal(selectWorldbook(book(entries), '鱼'), '- 第一\n- 第二甲\n- 第二乙\n- 第三')
})

test('缺 insertion_order 按 0 排，在最前面', () => {
  const entries = [
    { keys: ['鱼'], content: '有顺序', insertion_order: 5 },
    { keys: ['鱼'], content: '没顺序' },
  ]
  assert.equal(selectWorldbook(book(entries), '鱼'), '- 没顺序\n- 有顺序')
})

test('多行正文缩进对齐', () => {
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '第一行\n第二行' }]), '鱼'), '- 第一行\n  第二行')
})

test('放不下的条目跳过，后面更短的还能进', () => {
  const entries = [
    { keys: ['鱼'], content: 'x'.repeat(100), insertion_order: 0 },
    { keys: ['鱼'], content: '短设定', insertion_order: 1 },
  ]
  const out = selectWorldbook(book(entries), '鱼', { maxChars: 20 })
  assert.equal(out, '- 短设定')
  assert.ok(out.length <= 20)
})

test('总字数不超过 maxChars', () => {
  const entries = [
    { keys: ['鱼'], content: 'a'.repeat(10) },
    { keys: ['鱼'], content: 'b'.repeat(10) },
    { keys: ['鱼'], content: 'c'.repeat(10) },
  ]
  const out = selectWorldbook(book(entries), '鱼', { maxChars: 25 })
  assert.ok(out.length <= 25)
  // 一条 12 字（含 '- '），两条加换行正好 25 字，第三条放不下
  assert.equal(out.split('\n').length, 2)
})

test('默认预算来自 config 的 WORLDBOOK_MAX_CHARS（这里设成 40）', () => {
  const entries = [
    { keys: ['鱼'], content: 'x'.repeat(20), insertion_order: 0 },
    { keys: ['鱼'], content: 'y'.repeat(20), insertion_order: 1 },
  ]
  const out = selectWorldbook(book(entries), '鱼')
  assert.ok(out.length <= 40)
  // 两条要 45 字，超预算，只放第一条
  assert.equal(out, '- ' + 'x'.repeat(20))
})

test('bad maxChars 回落到默认预算，不返回空', () => {
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '设定' }]), '鱼', { maxChars: 0 }), '- 设定')
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '设定' }]), '鱼', { maxChars: 'abc' }), '- 设定')
})

test('参数缺失、坏结构都安全返回空串', () => {
  assert.equal(selectWorldbook(), '')
  assert.equal(selectWorldbook(null, '鱼'), '')
  assert.equal(selectWorldbook({}, '鱼'), '')
  assert.equal(selectWorldbook({ entries: 'x' }, '鱼'), '')
  assert.equal(selectWorldbook({ entries: [null, 42, 'x'] }, '鱼'), '')
  assert.equal(selectWorldbook(book([{ keys: '鱼', content: '设定' }]), '鱼'), '')
  assert.equal(selectWorldbook(book([{ keys: [''], content: '设定' }]), '鱼'), '')
})

test('文本为空或不是字符串时按无触发词处理', () => {
  assert.equal(selectWorldbook(book([{ keys: ['鱼'], content: '设定' }])), '')
  assert.equal(selectWorldbook(book([{ keys: ['12'], content: '设定' }]), 123), '- 设定')
})

test('直接给条目数组也认', () => {
  assert.equal(selectWorldbook([{ keys: ['鱼'], content: '设定' }], '鱼'), '- 设定')
})
