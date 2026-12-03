// 可点击指令：与官方同一套 <qqbot-cmd-input .../> 标记，且切分不会把标记切半。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-link-'))
process.env.FISH_SOUL_DB = join(DIR, 'soul.db')
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')

const { cmdLink, linkCommands } = await import('../lib/commands-link.js')
const { splitReply } = await import('../lib/outbound-filter.js')
const { COMMANDS } = await import('../lib/features/commands.js')

const MARKER = /<qqbot-cmd-input text="\/[^"]+" show="[^"]*"\/>/

test('cmdLink 生成官方同款标记', () => {
  assert.equal(cmdLink('/bot-mode'), '<qqbot-cmd-input text="/bot-mode" show="/bot-mode"/>')
  const withArgs = cmdLink('/bot-remind 明天9点 开会')
  assert.match(withArgs, MARKER)
  assert.ok(withArgs.includes('text="/bot-remind 明天9点 开会"'))
})

test('cmdLink 不是指令就原样返回，属性里的引号/尖括号被清掉', () => {
  assert.equal(cmdLink('普通文字'), '普通文字')
  const dirty = cmdLink('/bot-mode"><script>')
  assert.ok(!dirty.includes('"><'), '尖括号和引号不能被原样带进属性')
  // 两个属性各一对引号，别多出来
  assert.equal((dirty.match(/"/g) || []).length, 4)
})

test('linkCommands 只链接指令名本身，参数和路径都不吞', () => {
  const out = linkCommands('试试 /bot-remind 明天9点 开会 和 /etc/passwd', ['bot-remind'])
  assert.ok(out.includes('<qqbot-cmd-input text="/bot-remind" show="/bot-remind"/>'))
  assert.ok(out.includes('明天9点 开会'), '正文不能被吞进气泡')
  assert.ok(out.includes('/etc/passwd'), '路径不该被链接')
  // 前缀相似但名字不同的不误伤
  const out2 = linkCommands('/bot-remember 和 /bot-remind', ['bot-remind'])
  assert.ok(out2.includes('/bot-remember'))
})

test('每条指令的 usage 都以自己的名字开头（官方 /bot-help 的约定）', () => {
  for (const c of COMMANDS) {
    assert.ok(c.usage.startsWith('/' + c.name), c.name + ' 的 usage 开头不对')
  }
})

test('help 列表用的是可点击标记', async () => {
  const { appendHelp } = await import('../lib/features/commands.js')
  const out = appendHelp('### 🤖 QQ 机器人指令\n\n> dsh-qqbot v0.5.5')
  for (const c of COMMANDS) {
    assert.ok(out.includes(`<qqbot-cmd-input text="/${c.name}" show="/${c.name}"/>`), '缺 ' + c.name)
  }
})

test('超长切分不会把标记切成半截', () => {
  const link = cmdLink('/bot-remind 明天9点 交作业')
  for (const head of [3980, 3990, 3995, 4000, 4005]) {
    const parts = splitReply('啊'.repeat(head) + link + '尾巴', 4000)
    for (const p of parts) {
      const lt = (p.match(/</g) || []).length
      const gt = (p.match(/>/g) || []).length
      assert.equal(lt, gt, `偏移 ${head} 时标签被切断：${p.slice(-80)}`)
    }
    assert.ok(parts.some((p) => p.includes('qqbot-cmd-input')), `偏移 ${head} 时标记整个丢了`)
  }
})

test('指令回复里提到指令时是可点的，不是纯文本', () => {
  // /bot-mode 不带参数：回「当前触发方式 + 两个可点切换」
  const mode = COMMANDS.find((c) => c.name === 'bot-mode')
  const reply = mode.handler({
    message: { senderId: 'A1B2C3D4E5F60718293A4B5C6D7E8F90' },
    command: { args: [] },
  })
  // handler 可能是 async，但这条路径没有 await
  return Promise.resolve(reply).then((text) => {
    assert.ok(text.includes('<qqbot-cmd-input'), '回复里没有可点击标记：' + text)
    assert.ok(!/切换：\/bot-mode/.test(text), '还在用纯文本写指令')
  })
})
