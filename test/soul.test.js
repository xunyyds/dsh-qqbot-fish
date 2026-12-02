// 角色卡：读 character-card v2（anchor 在 data.extensions.fish_soul），写回时保留其它键。
// config.js 在 import 时读 env，所以先把路径指向临时目录再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-persona-'))
const CARD = join(DIR, 'persona.json')
process.env.FISH_PERSONA_FILE = CARD
process.env.FISH_SOUL_DB = join(DIR, 'soul.db') // 不存在 → 记忆库打开失败但不影响人设
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
const soul = await import('../lib/soul.js')

function card() {
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: '旧名字',
      description: '旧描述',
      personality: '脾气',
      scenario: '场景',
      system_prompt: '',
      first_mes: '你好',
      mes_example: '<START>',
      post_history_instructions: '每轮提醒',
      extensions: {
        fish_soul: {
          anchor: '旧锚点',
          routine: '早上起得晚，晚上话多',
          perspective: ['答应的事要干完', '不确定就说不确定'],
          moods: { 开心: '连发两条', 犯困: '回得很短' },
        },
        other_ext: { keep: 1 },
      },
      character_book: { entries: [{ keys: ['鱼'] }] },
      tags: ['qq'],
    },
    unknown_top: { keep: true },
  }
}

const write = (obj) => writeFileSync(CARD, JSON.stringify(obj, null, 2))
const reread = () => JSON.parse(readFileSync(CARD, 'utf8'))

test('读 v2 卡：字段在 data 下，anchor 在 extensions.fish_soul', () => {
  write(card())
  const p = soul.readPersona()
  assert.equal(p.name, '旧名字')
  assert.equal(p.anchor, '旧锚点')
  assert.equal(p.personality, '脾气')
  assert.equal(p.spec, 'chara_card_v2')
  // 世界书原样带出（注入时的筛选交给上层）
  assert.deepEqual(p.characterBook, { entries: [{ keys: ['鱼'] }] })
  assert.equal(soul.personaReady(), true)
})

test('卡片没有 character_book 时 characterBook 是 null', () => {
  const c = card()
  delete c.data.character_book
  write(c)
  assert.equal(soul.readPersona().characterBook, null)
})

test('不是 v2 卡就当没人设，不猜旧格式', () => {
  write({ fields: { name: '老格式' }, enabled: true })
  assert.equal(soul.readPersona(), null)
  assert.equal(soul.personaReady(), false)
  assert.equal(soul.personaStatic(), '')
})

test('文件不存在时也不报错', () => {
  rmSync(CARD, { force: true })
  assert.equal(soul.readPersona(), null)
})

test('写回保持 character-card v2 结构，保留未知键', () => {
  write(card())
  const p = soul.writePersona({ name: '鱼小圆', anchor: '新锚点', description: '新描述' })
  assert.equal(p.name, '鱼小圆')
  assert.equal(p.anchor, '新锚点')

  const raw = reread()
  assert.equal(raw.spec, 'chara_card_v2')
  assert.equal(raw.spec_version, '2.0')
  assert.equal(raw.data.name, '鱼小圆')
  assert.equal(raw.data.description, '新描述')
  // anchor 只能落在扩展里，不能平铺到 data 或顶层
  assert.equal(raw.data.anchor, undefined)
  assert.equal(raw.anchor, undefined)
  assert.equal(raw.data.extensions.fish_soul.anchor, '新锚点')
  // 没传的字段与未知键原样保留
  assert.equal(raw.data.extensions.fish_soul.routine, '早上起得晚，晚上话多')
  assert.deepEqual(raw.data.extensions.fish_soul.moods, { 开心: '连发两条', 犯困: '回得很短' })
  assert.deepEqual(raw.data.extensions.other_ext, { keep: 1 })
  assert.deepEqual(raw.data.character_book, { entries: [{ keys: ['鱼'] }] })
  assert.deepEqual(raw.data.tags, ['qq'])
  assert.equal(raw.data.personality, '脾气')
  assert.deepEqual(raw.unknown_top, { keep: true })
})

test('写之前留一份 .bak', () => {
  write(card())
  soul.writePersona({ name: '再改一次' })
  assert.ok(existsSync(CARD + '.bak'), '应该生成 persona.json.bak')
  const bak = JSON.parse(readFileSync(CARD + '.bak', 'utf8'))
  assert.equal(bak.data.name, '旧名字')
})

test('空目录里也能写出合规的 v2 卡', () => {
  rmSync(CARD, { force: true })
  rmSync(CARD + '.bak', { force: true })
  soul.writePersona({ name: '第一条鱼', anchor: '一句话人设' })
  const raw = reread()
  assert.equal(raw.spec, 'chara_card_v2')
  assert.equal(raw.spec_version, '2.0')
  assert.equal(raw.data.name, '第一条鱼')
  assert.equal(raw.data.extensions.fish_soul.anchor, '一句话人设')
})

test('masterOpenid 认本地配置文件（大写返回）', () => {
  writeFileSync(join(DIR, 'qqbot-fish.json'), JSON.stringify({ masterOpenid: 'aabbccddeeff00112233445566778899' }))
  assert.equal(soul.masterOpenid(), 'AABBCCDDEEFF00112233445566778899')
})

test('personaStatic 把 anchor 与名字都带上', () => {
  write(card())
  soul.writePersona({ name: '鱼小圆', anchor: '她是胖鱼' })
  const text = soul.personaStatic()
  assert.match(text, /她是胖鱼/)
  assert.match(text, /你是鱼小圆/)
  assert.match(text, /性格：脾气/)
})

test('人设扩展生效：作息接当前时段，看法和心情都进提示词', () => {
  write(card())
  const morning = new Date(2026, 11, 1, 7, 30)
  const text = soul.personaStatic(morning)
  assert.match(text, /现在是早上/)
  assert.match(text, /作息：早上起得晚，晚上话多/)
  assert.match(text, /- 答应的事要干完/)
  assert.match(text, /- 开心：连发两条/)
})

test('宏替换：{{char}} 换卡片名，{{user}} 换说话人名字（没传就「你」）', () => {
  const c = card()
  c.data.name = '鱼小圆'
  c.data.description = '我是{{char}}，你在对{{user}}说话'
  write(c)

  const text = soul.personaStatic(new Date(), '老鱼')
  assert.match(text, /我是鱼小圆，你在对老鱼说话/)
  // 宏不能原样漏进提示词，模型会照着念
  assert.ok(!text.includes('{{char}}'), '提示词里不该留下 {{char}}')
  assert.ok(!text.includes('{{user}}'), '提示词里不该留下 {{user}}')

  // 老调用方只传时间（或什么都不传）也照旧：{{user}} 退回「你」
  assert.match(soul.personaStatic(new Date()), /我是鱼小圆，你在对你说话/)
  assert.match(soul.personaStatic(), /我是鱼小圆，你在对你说话/)
})

test('记忆打分：重要度 >=3 不衰减，其余按 30 天半衰', () => {
  const now = Date.now()
  const day = 86400000
  const old = (importance, days) => ({ importance, created_at: now - days * day })
  // 重要度 3 挡在衰减外，放 200 天还是 3 分
  assert.equal(soul.scoreMemory(old(3, 200), now), 3)
  // 重要度 1 放 120 天（4 个半衰）只剩 1/16
  assert.ok(Math.abs(soul.scoreMemory(old(1, 120), now) - 0.0625) < 0.001)
  // 昨天的低重要度还比 120 天前的高
  assert.ok(soul.scoreMemory(old(2, 1), now) > soul.scoreMemory(old(1, 120), now))
})

test('时段标签按时钟分档', () => {
  const at = (h) => soul.timeLabel(new Date(2026, 11, 1, h, 0))
  assert.equal(at(3), '凌晨')
  assert.equal(at(8), '早上')
  assert.equal(at(10), '上午')
  assert.equal(at(12), '中午')
  assert.equal(at(15), '下午')
  assert.equal(at(20), '晚上')
  assert.equal(at(23), '深夜')
})
