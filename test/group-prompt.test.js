// 每群额外设定（qqbot-groups.json）：纯函数与配置读取的单测。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// config.js 在 import 的一刻就把 GROUP_PROMPT_FILE 算好了，
// 所以这个环境变量必须赶在 import group-prompt.js 之前设（下面用动态 import）。
const dir = mkdtempSync(join(tmpdir(), 'qqbot-groups-'))
const file = join(dir, 'qqbot-groups.json')
process.env.QQBOT_GROUP_PROMPT_FILE = file

const { selectGroupPrompt, groupOpenidOf, loadGroupPrompts } = await import('../lib/group-prompt.js')

const OPENID = 'ABCDEF0123456789ABCDEF0123456789'
const HEX = 'abcdef0123456789abcdef0123456789'

after(() => rmSync(dir, { recursive: true, force: true }))

// ── selectGroupPrompt ──

test('selectGroupPrompt：键不分大小写', () => {
  const map = { [OPENID.toLowerCase()]: '本群只聊游戏，不聊工作' }
  assert.equal(selectGroupPrompt(map, OPENID), '本群只聊游戏，不聊工作')
  assert.equal(selectGroupPrompt({ [OPENID]: '反着写也行' }, OPENID.toLowerCase()), '反着写也行')
  assert.equal(selectGroupPrompt({ [OPENID]: '混写' }, 'AbCdEf0123456789abcdef0123456789'), '混写')
})

test('selectGroupPrompt：值 trim 掉首尾空白', () => {
  assert.equal(selectGroupPrompt({ [OPENID]: '  本群规矩  \n' }, OPENID), '本群规矩')
})

test('selectGroupPrompt：空值 / 全空格当没配', () => {
  assert.equal(selectGroupPrompt({ [OPENID]: '' }, OPENID), '')
  assert.equal(selectGroupPrompt({ [OPENID]: '   \n\t ' }, OPENID), '')
  assert.equal(selectGroupPrompt({ [OPENID]: '有的' }, 'F'.repeat(32)), '')
})

test('selectGroupPrompt：参数坏掉一律返回空串', () => {
  assert.equal(selectGroupPrompt(null, OPENID), '')
  assert.equal(selectGroupPrompt(undefined, OPENID), '')
  assert.equal(selectGroupPrompt('不是对象', OPENID), '')
  assert.equal(selectGroupPrompt([OPENID], OPENID), '')
  assert.equal(selectGroupPrompt({}, OPENID), '')
  // 群 OpenID 空 / 坏掉：不猜，直接不注入
  assert.equal(selectGroupPrompt({ [OPENID]: '有内容' }, ''), '')
  assert.equal(selectGroupPrompt({ [OPENID]: '有内容' }, null), '')
  // 值不是字符串（JSON 里写错类型）当没配
  assert.equal(selectGroupPrompt({ [OPENID]: 123 }, OPENID), '')
  assert.equal(selectGroupPrompt({ [OPENID]: { text: 'x' } }, OPENID), '')
})

// ── groupOpenidOf ──

test('groupOpenidOf：群会话取出大写 OpenID', () => {
  assert.equal(groupOpenidOf(`qqbot:1906461805:group:${HEX}`), HEX.toUpperCase())
  assert.equal(groupOpenidOf(`qqbot:1906461805:group:${HEX.toUpperCase()}`), HEX.toUpperCase())
})

test('groupOpenidOf：私聊 / 乱串返回空串', () => {
  assert.equal(groupOpenidOf(`qqbot:1906461805:c2c:${HEX}`), '')
  assert.equal(groupOpenidOf(''), '')
  assert.equal(groupOpenidOf(null), '')
  assert.equal(groupOpenidOf(undefined), '')
  assert.equal(groupOpenidOf(12345), '')
  assert.equal(groupOpenidOf('group'), '')
  assert.equal(groupOpenidOf('qqbot-1906461805'), '')
  // 位数不够 / 多了都不算，避免截半截当 OpenID
  assert.equal(groupOpenidOf(`qqbot:1906461805:group:${HEX.slice(0, 31)}`), '')
  assert.equal(groupOpenidOf(`qqbot:1906461805:group:${HEX}0`), '')
})

// ── loadGroupPrompts ──

test('loadGroupPrompts：文件不存在返回空对象', () => {
  // 临时目录是新建的，这时文件还没写过
  assert.deepEqual(loadGroupPrompts(), {})
})

test('loadGroupPrompts：读到的配置能直接喂给 selectGroupPrompt', () => {
  writeFileSync(file, JSON.stringify({ [OPENID.toLowerCase()]: '  这个群禁止刷屏  ' }) + '\n', 'utf8')
  assert.equal(selectGroupPrompt(loadGroupPrompts(), OPENID), '这个群禁止刷屏')
})

test('loadGroupPrompts：文件内容不是对象时返回空对象', () => {
  writeFileSync(file, '["不是对象"]\n', 'utf8')
  assert.deepEqual(loadGroupPrompts(), {})
})

test('loadGroupPrompts：坏 JSON 不抛错', () => {
  writeFileSync(file, '{ 这不是 JSON', 'utf8')
  assert.doesNotThrow(() => loadGroupPrompts())
  assert.equal(typeof loadGroupPrompts(), 'object')
})

// ── memory.js 的接线 ──

// 注入点跑整条链路要 soul.js（node:sqlite + 真实角色卡），单测里只核对源码确实接上了。
test('memory.js：persona 段落末尾追加「——本群设定——」', () => {
  const src = readFileSync(new URL('../lib/memory.js', import.meta.url), 'utf8')
  assert.match(src, /from '\.\/group-prompt\.js'/)
  assert.match(src, /groupOpenidOf\(sessionIdOf\(/)
  assert.match(src, /——本群设定——/)
})
