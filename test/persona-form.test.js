// 面板「保存人设」：表单字段 → character-card v2。表单键可能是裸名也可能是 bind 路径。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-form-'))
const CARD = join(DIR, 'persona.json')
process.env.FISH_PERSONA_FILE = CARD
process.env.FISH_SOUL_DB = join(DIR, 'soul.db')
const { savePersonaFromForm } = await import('../lib/index.js')

function seed() {
  writeFileSync(CARD, JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: '旧名字',
      description: '旧描述',
      extensions: { fish_soul: { anchor: '旧锚点', routine: '作息' } },
      character_book: { entries: [] },
    },
  }, null, 2))
}

const reread = () => JSON.parse(readFileSync(CARD, 'utf8'))

test('裸字段名（name/anchor/…）能写进卡里', () => {
  seed()
  const r = savePersonaFromForm({
    name: '鱼小圆',
    anchor: '她是胖鱼',
    description: '住在群里',
    personality: '傲娇',
    post_history_instructions: '别自报模型',
  })
  assert.match(r.toast, /人设已保存/)
  assert.equal(r.refresh, true)
  const raw = reread()
  assert.equal(raw.data.name, '鱼小圆')
  assert.equal(raw.data.extensions.fish_soul.anchor, '她是胖鱼')
  assert.equal(raw.data.extensions.fish_soul.routine, '作息')
  assert.equal(raw.data.description, '住在群里')
  assert.equal(raw.data.personality, '傲娇')
  assert.equal(raw.data.post_history_instructions, '别自报模型')
})

test('bind 路径（data.persona.edit.name）也能认', () => {
  seed()
  savePersonaFromForm({
    'data.persona.edit.name': '绑定路径鱼',
    'data.persona.edit.anchor': '锚点从路径来',
  })
  const raw = reread()
  assert.equal(raw.data.name, '绑定路径鱼')
  assert.equal(raw.data.extensions.fish_soul.anchor, '锚点从路径来')
})

test('名字为空或全空白时拒绝写入，卡片不动', () => {
  seed()
  const before = readFileSync(CARD, 'utf8')
  for (const v of [{}, { name: '' }, { name: '   ' }]) {
    const r = savePersonaFromForm(v)
    assert.equal(r.toast, '名字不能为空')
    assert.equal(r.refresh, undefined)
  }
  assert.equal(readFileSync(CARD, 'utf8'), before)
})
