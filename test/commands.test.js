// 指令板块：/bot-mode 的解析、触发方式判定、帮助注入，以及 /bot-export、/bot-memory 的定义与权限。
// 配置路径先用临时目录，避免碰到真实数据。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-cmd-'))
const MASTER = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
const OTHER = 'F0E1D2C3B4A5968778695A4B3C2D1E0F'
const GROUP = 'B1C2D3E4F5A60718293A4B5C6D7E8F90'
const PREFS = join(DIR, 'model-prefs.json')
process.env.FISH_DATA_DIR = DIR
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_COMMANDS_FILE = join(DIR, 'fish-commands.json')
process.env.QQBOT_MASTER_OPENID = MASTER
process.env.DSH_QQBOT_PREFS_FILE = PREFS
process.env.DSH_SESSIONS_DIR = join(DIR, 'sessions')
// 记忆库用不存在的临时路径：/bot-memory 走「还没建立」分支，不碰真实 soul.db
process.env.FISH_SOUL_DB = join(DIR, 'soul.db')
const { parseCommand, parseExtraCommand, triggerAction, triggerMode, commandsEnabled, appendHelp, COMMANDS } =
  await import('../lib/features/commands.js')
const { writeLocalConfig, readLocalConfig } = await import('../lib/local-config.js')

const CMD = Object.fromEntries(COMMANDS.map((c) => [c.name, c]))

/** 造一个和官方 handler 同形的上下文，够两个新指令用。 */
function makeCtx(cmd, { senderId = MASTER, args = [], kind = 'group', peer = GROUP, sendFile, appId = '102030' } = {}) {
  const sent = []
  const bot = { appId, sendText: async (_target, text) => { sent.push(String(text)) } }
  if (sendFile) bot.sendFile = sendFile
  return {
    sent,
    ctx: {
      bot,
      message: { kind, senderId, groupOpenid: kind === 'group' ? peer : '', userOpenid: kind === 'c2c' ? peer : '' },
      replyTarget: { scope: kind, targetId: peer },
      command: { name: cmd.name, args, raw: args.join(' ') },
    },
  }
}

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
  // 三个指令都出现在帮助里
  for (const name of ['bot-mode', 'bot-export', 'bot-memory']) {
    assert.match(out, new RegExp(`<qqbot-cmd-input text="/${name}" show="/${name}"/>`))
  }
  // 版本行仍然是最后一行
  assert.equal(out.trimEnd().split('\n').pop(), '> dsh-qqbot v0.5.5')
  // 官方原有条目没被动过
  assert.match(out, /<qqbot-cmd-input text="\/bot-ping"/)
})

test('三个指令的定义都与官方写法一致', () => {
  // 0.6 起指令板块扩到 8 个：前三个是原有指令，后面是提醒与自查
  assert.deepEqual(COMMANDS.map((c) => c.name), [
    'bot-mode', 'bot-export', 'bot-memory',
    'bot-remind', 'bot-reminders', 'bot-cancel', 'bot-forget', 'bot-whoami',
  ])
  for (const cmd of COMMANDS) {
    assert.equal(typeof cmd.name, 'string')
    assert.equal(cmd.category, 'qqbot')
    assert.equal(cmd.scope, 'all')
    assert.equal(typeof cmd.description, 'string')
    assert.ok(cmd.description.length > 0)
    assert.equal(typeof cmd.usage, 'string')
    assert.ok(cmd.usage.startsWith('/' + cmd.name))
    assert.equal(typeof cmd.handler, 'function')
  }
})

test('入站补丁只认 /bot-mode，两个新指令由自己的匹配接住', () => {
  // parseCommand 不认它们：它们在官方 slash 中间件那边
  assert.equal(parseCommand('/bot-export'), null)
  assert.equal(parseCommand('/bot-export 30'), null)
  assert.equal(parseCommand('/bot-memory'), null)
  assert.deepEqual(parseExtraCommand('/bot-export 30'), { name: 'bot-export', args: ['30'], raw: '30' })
  assert.deepEqual(parseExtraCommand('/bot-memory'), { name: 'bot-memory', args: [], raw: '' })
  assert.deepEqual(parseExtraCommand('<@!102030> /BOT-MEMORY A1B2'),
    { name: 'bot-memory', args: ['A1B2'], raw: 'A1B2' })
  assert.equal(parseExtraCommand('/bot-mode all'), null)
  assert.equal(parseExtraCommand('/bot-ping'), null)
  assert.equal(parseExtraCommand('随便说说 /bot-export'), null)
})

test('/bot-export 只有老大能用', async () => {
  const { ctx } = makeCtx(CMD['bot-export'], { senderId: OTHER })
  assert.equal(await CMD['bot-export'].handler(ctx), '⚠️ 无权限执行此命令')
})

test('/bot-export 认不到会话、或会话里没记录时都回一句中文提示', async () => {
  const first = await CMD['bot-export'].handler(makeCtx(CMD['bot-export']).ctx)
  assert.match(first, /还没落到本地会话/)
  // 官方 model-prefs.json 里登记了会话，但那个会话目录不存在 → 「没有记录」
  writeFileSync(PREFS, JSON.stringify({ sessionIds: { [`qqbot:102030:group:${GROUP}`]: 'session-not-there' } }))
  const second = await CMD['bot-export'].handler(makeCtx(CMD['bot-export']).ctx)
  assert.match(second, /还没有记录可导出/)
})

test('/bot-memory：查别人要老大，参数拼错就当查自己', async () => {
  const denied = await CMD['bot-memory'].handler(makeCtx(CMD['bot-memory'], { senderId: OTHER, args: [MASTER] }).ctx)
  assert.equal(denied, '⚠️ 无权限执行此命令')
  // 没有 soul.db 时认不出人，自己的也按「还没建立」处理
  const mine = await CMD['bot-memory'].handler(makeCtx(CMD['bot-memory'], { senderId: OTHER }).ctx)
  assert.match(mine, /记忆还没建立/)
  // 参数不是 32 位 openid 就当没写：查自己，不报权限
  const junk = await CMD['bot-memory'].handler(makeCtx(CMD['bot-memory'], { senderId: OTHER, args: ['abc'] }).ctx)
  assert.match(junk, /记忆还没建立/)
})
