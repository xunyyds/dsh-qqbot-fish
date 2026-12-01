// 指令板块：/bot-mode 的解析、触发方式判定、帮助注入。
// 配置路径先用临时目录，避免碰到真实数据。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-cmd-'))
process.env.FISH_DATA_DIR = DIR
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')
const { parseCommand, triggerAction, triggerMode, commandsEnabled, appendHelp, COMMANDS } =
  await import('../lib/features/commands.js')
const { writeLocalConfig, readLocalConfig } = await import('../lib/local-config.js')

test('只认 /bot-mode，其它斜杠指令不拦', () => {
  assert.deepEqual(parseCommand('/bot-mode all'), { name: 'bot-mode', arg: 'all' })
  assert.deepEqual(parseCommand('  /BOT-MODE Mention '), { name: 'bot-mode', arg: 'mention' })
  assert.deepEqual(parseCommand('/bot-mode'), { name: 'bot-mode', arg: '' })
  assert.equal(parseCommand('/bot-ping'), null)
  assert.equal(parseCommand('你好 /bot-mode'), null)
  assert.equal(parseCommand('/bot-modexxx all'), null)
  assert.equal(parseCommand(''), null)
})

test('去掉服务器加的 @ 标记再解析', () => {
  assert.deepEqual(parseCommand('<@!1906461805> /bot-mode all'), { name: 'bot-mode', arg: 'all' })
})

test('触发方式：@ 才回 / 全部消息都回', () => {
  const plain = { kind: 'group', rawEventType: 'GROUP_MESSAGE_CREATE' }
  const at = { kind: 'group', rawEventType: 'GROUP_AT_MESSAGE_CREATE' }
  // 没配就完全跟随官方
  assert.equal(triggerAction('', plain), 'pass')
  assert.equal(triggerAction('mention', plain), 'drop')
  assert.equal(triggerAction('mention', at), 'pass')
  assert.equal(triggerAction('all', plain), 'force')
  assert.equal(triggerAction('all', at), 'pass')
  // 私聊永远放行
  assert.equal(triggerAction('mention', { kind: 'c2c' }), 'pass')
})

test('触发方式存在本地配置里，写进去立刻可读', () => {
  assert.equal(triggerMode(), '')
  writeLocalConfig({ triggerMode: 'all' })
  assert.equal(triggerMode(), 'all')
  assert.equal(readLocalConfig().triggerMode, 'all')
  writeLocalConfig({ triggerMode: 'mention' })
  assert.equal(triggerMode(), 'mention')
  // 非法值当作跟随官方
  writeLocalConfig({ triggerMode: '随便什么' })
  assert.equal(triggerMode(), '')
})

test('可拆卸：fish-commands.json 写 enabled:false 就停用', () => {
  assert.equal(commandsEnabled(), true) // 默认开
  writeFileSync(join(DIR, 'fish-commands.json'), JSON.stringify({ enabled: false }))
  assert.equal(commandsEnabled(), false)
  writeFileSync(join(DIR, 'fish-commands.json'), JSON.stringify({ enabled: true, note: 'x' }))
  assert.equal(commandsEnabled(), true)
})

test('帮助注入：插在官方版本行之前，用官方标记', () => {
  const help = '### 🤖 QQ 机器人指令\n\n**插件内置指令**\n\n<qqbot-cmd-input text="/bot-ping" show="/bot-ping"/> 测延迟\n\n> dsh-qqbot v0.5.5'
  const out = appendHelp(help)
  assert.match(out, /<qqbot-cmd-input text="\/bot-mode" show="\/bot-mode"\/> 切换群聊触发方式/)
  // 版本行仍然是最后一行
  assert.equal(out.trimEnd().split('\n').pop(), '> dsh-qqbot v0.5.5')
  // 官方原有条目没被动过
  assert.match(out, /<qqbot-cmd-input text="\/bot-ping"/)
})

test('指令定义与官方写法一致', () => {
  const cmd = COMMANDS[0]
  assert.equal(cmd.name, 'bot-mode')
  assert.equal(cmd.category, 'qqbot')
  assert.equal(cmd.scope, 'all')
  assert.equal(typeof cmd.description, 'string')
  assert.equal(typeof cmd.usage, 'string')
  assert.equal(typeof cmd.handler, 'function')
})
