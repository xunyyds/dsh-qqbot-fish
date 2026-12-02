// 角色卡宏与字段覆盖：{{char}} 的各种写法、{{user}}、时间宏、备用开场白、深度提示、
// 新字段读写与未知键保留。config.js 在 import 时读 env，所以先把路径指到临时目录再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-persona-macros-'))
const CARD = join(DIR, 'persona.json')
process.env.FISH_PERSONA_FILE = CARD
process.env.FISH_PERSONA_BACKUP = CARD + '.bak'
process.env.FISH_SOUL_DB = join(DIR, 'soul.db') // 不存在：人设不依赖记忆库
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
const soul = await import('../lib/soul.js')

/** 卡片 data 的默认内容；每个测试按需覆盖，互不干扰。 */
function baseData(extra = {}) {
  return {
    name: '鱼小圆',
    description: '你在对{{user}}说话',
    personality: '嘴硬心软',
    scenario: '住在群聊里',
    system_prompt: '',
    first_mes: '',
    mes_example: '',
    post_history_instructions: '',
    extensions: { fish_soul: { anchor: '她是条胖鱼', routine: '', perspective: [], moods: {} } },
    ...extra,
  }
}

function card(extra = {}) {
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: baseData(extra),
    unknown_top: { keep: true },
  }
}

const write = (obj) => writeFileSync(CARD, JSON.stringify(obj, null, 2))
const reread = () => JSON.parse(readFileSync(CARD, 'utf8'))

// 固定时间：2026-12-02 是周三，避免跑测试的机器时区 / 日期影响断言
const AT = new Date(2026, 11, 2, 9, 5)

const KNOWN_MACRO = /\{\{\s*(char|charname|name|persona|user|username|time|date|weekday)\s*\}\}/i

test('char 的所有常见变体都替换成卡片名字', () => {
  write(card({
    description: 'A{{char}} B{{Char}} C{{CHAR}} D{{charName}} E{{CHARNAME}} F{{name}} G{{persona}}',
  }))
  const text = soul.personaStatic(AT, '老鱼')
  assert.match(text, /A鱼小圆 B鱼小圆 C鱼小圆 D鱼小圆 E鱼小圆 F鱼小圆 G鱼小圆/)
  assert.ok(!KNOWN_MACRO.test(text), '已知宏不能原样漏进提示词')
})

test('user 的各种写法都替换成说话人，宏里带空格也认', () => {
  write(card({ description: '你在对{{user}}、{{User}}、{{ user }}、{{username}}说话' }))
  const text = soul.personaStatic(AT, '老鱼')
  assert.match(text, /你在对老鱼、老鱼、老鱼、老鱼说话/)
  assert.ok(!KNOWN_MACRO.test(text))
})

test('不传说话人时 {{user}} 退回「你」（老调用方只传时间也照旧）', () => {
  write(card())
  assert.match(soul.personaStatic(AT), /你在对你说话/)
  assert.match(soul.personaStatic(), /你在对你说话/)
})

test('{{time}} / {{date}} / {{weekday}} 用传入的时间（补零、周三）', () => {
  write(card({ description: '现在{{time}}，{{date}}，{{weekday}}' }))
  const text = soul.personaStatic(AT, '老鱼')
  assert.match(text, /现在09:05，2026-12-02，周三/)
})

test('时间参数坏掉时退回当下，不 throw', () => {
  write(card())
  assert.doesNotThrow(() => soul.personaStatic('不是时间'))
  assert.match(soul.personaStatic('不是时间'), /你在对你说话/)
})

test('回归：userName 里含 {{char}} 时只扫一遍，不会被二次替换', () => {
  write(card({ description: '你在对{{user}}说话' }))
  const text = soul.personaStatic(AT, '{{char}}本人')
  // replacer 回调的返回值不参与重扫：这里必须原样留下 {{char}}，而不是变成「鱼小圆本人」
  assert.match(text, /你在对\{\{char\}\}本人说话/)
  assert.ok(!text.includes('你在对鱼小圆本人说话'), '发生二次替换了')
})

test('回归：卡片名字里含 {{user}} 时也不会被二次替换', () => {
  write(card({ name: '{{user}}', description: '我是{{char}}' }))
  const text = soul.personaStatic(AT, '老鱼')
  // {{char}} → 名字本身（字面量 {{user}}），不会接着展开成「老鱼」
  assert.match(text, /我是\{\{user\}\}/)
})

test('alternate_greetings 只在没有 first_mes 时取第一条，不整段塞进提示词', () => {
  write(card({ first_mes: '', alternate_greetings: ['第一句备用开场白', '第二句不该出现'] }))
  const text = soul.personaStatic(AT, '老鱼')
  assert.match(text, /初次见面语参考：第一句备用开场白/)
  assert.ok(!text.includes('第二句不该出现'), '备用开场白不能全塞进提示词')
  // 数组本身原样读出来，交给上层决定用不用
  assert.deepEqual(soul.readPersona().alternate_greetings, ['第一句备用开场白', '第二句不该出现'])

  // 有 first_mes 时优先正式开场白，备用一句都不加
  write(card({ first_mes: '正式开场白', alternate_greetings: ['备用不该用'] }))
  const withFirst = soul.personaStatic(AT, '老鱼')
  assert.match(withFirst, /初次见面语参考：正式开场白/)
  assert.ok(!withFirst.includes('备用不该用'))
})

test('depth_prompt 追加在提示词末尾，并注明是深度提示', () => {
  const d = baseData()
  d.extensions = { ...d.extensions, depth_prompt: { prompt: '回答短一点，别展开', depth: 4 }, other_ext: { keep: 1 } }
  write({ spec: 'chara_card_v2', spec_version: '2.0', data: d })

  const text = soul.personaStatic(AT, '老鱼')
  assert.match(text, /深度提示/)
  assert.match(text, /回答短一点，别展开/)
  // 必须在末尾：顺序上晚于性格 / 背景，且整段以它收尾
  assert.ok(text.indexOf('回答短一点') > text.indexOf('性格：嘴硬心软'))
  assert.ok(text.trimEnd().endsWith('回答短一点，别展开'))
  // 读出来的结构是 { prompt, depth }
  assert.deepEqual(soul.readPersona().depth_prompt, { prompt: '回答短一点，别展开', depth: 4 })
})

test('读卡片：alternate_greetings / tags / creator_notes / character_version / depth_prompt', () => {
  const d = baseData({
    alternate_greetings: ['备用一'],
    tags: ['qq', '鱼'],
    creator_notes: '作者备注',
    character_version: '1.2.3',
  })
  d.extensions.depth_prompt = { prompt: '深一点', depth: 2 }
  write({ spec: 'chara_card_v2', spec_version: '2.0', data: d })

  const p = soul.readPersona()
  assert.deepEqual(p.alternate_greetings, ['备用一'])
  assert.deepEqual(p.tags, ['qq', '鱼'])
  assert.equal(p.creator_notes, '作者备注')
  assert.equal(p.character_version, '1.2.3')
  assert.deepEqual(p.depth_prompt, { prompt: '深一点', depth: 2 })
})

test('writePersona 写回 alternate_greetings / creator_notes，未知键原样保留', () => {
  const d = baseData({
    tags: ['qq'],
    creator_notes: '旧备注',
    character_book: { entries: [{ keys: ['鱼'] }] },
  })
  d.extensions = { ...d.extensions, other_ext: { keep: 1 }, depth_prompt: { prompt: '原深度', depth: 3 } }
  write({ spec: 'chara_card_v2', spec_version: '2.0', data: d, unknown_top: { keep: true } })

  const p = soul.writePersona({
    alternate_greetings: ['新开场一', ' 新开场二 ', ''],
    creator_notes: '新备注',
  })
  assert.deepEqual(p.alternate_greetings, ['新开场一', '新开场二'])
  assert.equal(p.creator_notes, '新备注')

  const raw = reread()
  assert.deepEqual(raw.data.alternate_greetings, ['新开场一', '新开场二'])
  assert.equal(raw.data.creator_notes, '新备注')
  // 没传的字段和未知键完全不动
  assert.deepEqual(raw.data.tags, ['qq'])
  assert.deepEqual(raw.unknown_top, { keep: true })
  assert.deepEqual(raw.data.extensions.other_ext, { keep: 1 })
  assert.deepEqual(raw.data.extensions.depth_prompt, { prompt: '原深度', depth: 3 })
  assert.deepEqual(raw.data.character_book, { entries: [{ keys: ['鱼'] }] })

  // 再写一次别的字段：新增的两个字段也不能丢
  soul.writePersona({ name: '改个名字' })
  const again = reread()
  assert.equal(again.data.name, '改个名字')
  assert.deepEqual(again.data.alternate_greetings, ['新开场一', '新开场二'])
  assert.equal(again.data.creator_notes, '新备注')
})

test('personaFor：显式 speakerName 优先，其次 context，认不出退回「你」', () => {
  write(card())
  assert.match(soul.personaFor({ now: AT }, '老鱼'), /你在对老鱼说话/)
  // context 里的明确字段
  assert.match(soul.personaFor({ now: AT, speakerName: '小鱼干' }), /你在对小鱼干说话/)
  // 会话头昵称（不可靠，但认得出来就用）
  assert.match(soul.personaFor({ now: AT, agent: { session: { header: { nickname: '群友甲' } } } }), /你在对群友甲说话/)
  // 第二参数压过 context
  assert.match(soul.personaFor({ now: AT, speakerName: '小鱼干' }, '老鱼'), /你在对老鱼说话/)
  // 认不出：退回「你」
  assert.match(soul.personaFor({ now: AT }), /你在对你说话/)
  // 会话 id / openid / 群标题都不是人名
  assert.match(soul.personaFor({ now: AT, speakerName: 'qqbot-abc' }), /你在对你说话/)
  assert.match(soul.personaFor({ now: AT, speakerName: 'A'.repeat(32) }), /你在对你说话/)
  assert.match(soul.personaFor({ now: AT, speakerName: 'QQ群 钓鱼佬' }), /你在对你说话/)
  // 怪 context 也不能 throw
  assert.doesNotThrow(() => soul.personaFor(undefined))
  assert.match(soul.personaFor('不是对象'), /你在对你说话/)
})

test('personaFor 认 context.now：补发历史消息 / 测试可以固定时间', () => {
  write(card({ description: '{{date}} {{weekday}} 你在对{{user}}说话' }))
  const text = soul.personaFor({ now: AT }, '老鱼')
  assert.match(text, /2026-12-02 周三 你在对老鱼说话/)
})

test('卡片坏掉时全部失败安全：返回空串不 throw', () => {
  writeFileSync(CARD, '{ 这不是 JSON')
  assert.equal(soul.readPersona(), null)
  assert.equal(soul.personaStatic(), '')
  assert.equal(soul.personaFor({}), '')
  assert.equal(soul.personaFor(null), '')
})
