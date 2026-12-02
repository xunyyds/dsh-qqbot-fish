// 主动发送通道：只测纯逻辑与错误分支。全部走 dryRun 或本地 mock fetch，绝不发真实网络请求。
// config.js 在 import 时读 env，所以先把 process.env 设好再动态 import。
// 总开关是 import 时定死的，所以「关闭」分支放在子进程里测（同一个进程改不了已缓存的配置）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const DIR = mkdtempSync(join(tmpdir(), 'fish-active-send-'))
process.env.DSH_PROFILE_DIR = DIR
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')
process.env.QQBOT_BASE_URL = 'https://api.bot.qq.com'
process.env.FISH_OPENID_MAP_FILE = join(DIR, 'qq-to-openid.json') // 不存在 → 映射为空
process.env.QQBOT_APPID = 'test-appid'
process.env.QQBOT_SECRET = 'test-secret'
process.env.QQBOT_ACTIVE_SEND = '1'
process.env.QQBOT_SEND_MIN_INTERVAL_MS = '20'
process.env.QQBOT_MAX_MESSAGE_LEN = '50'
process.env.QQBOT_SEND_MAX_RETRIES = '0'

const { sendActive, sendMany, isActiveSendAvailable, describeActiveSend } = await import(
  '../lib/active-send.js'
)
const { MAX_MESSAGE_LEN } = await import('../lib/config.js')

const OPENID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── mock fetch：只认 token 与发消息两类请求，记录顺序与并发 ──
function jsonResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async text() { return JSON.stringify(obj) },
    async json() { return obj },
  }
}

let calls = [] // 只记发消息的请求（token 请求不算）
let live = 0 // 当前在跑的发送数
let maxLive = 0
let msgSeq = 0
let msgDelayMs = 5
let replyOverride = null // 非 null 时用它当平台返回，模拟报错

globalThis.fetch = async (url, init) => {
  const u = String(url)
  if (u.includes('/app/getAppAccessToken')) {
    return jsonResponse({ access_token: 'fake-token', expires_in: 7200 })
  }
  const body = init && init.body ? JSON.parse(init.body) : {}
  calls.push({ url: u, body })
  live++
  if (live > maxLive) maxLive = live
  try {
    await sleep(msgDelayMs)
    if (replyOverride) return jsonResponse(replyOverride.body, replyOverride.status || 200)
    return jsonResponse({ id: 'msg-' + (++msgSeq) })
  } finally {
    live--
  }
}

function reset() {
  calls = []
  live = 0
  maxLive = 0
  msgSeq = 0
  replyOverride = null
}

// ── 入参校验（不发任何请求）──

test('空文本直接返回错误，不发请求', async () => {
  reset()
  const r1 = await sendActive('group:' + OPENID, '')
  assert.equal(r1.ok, false)
  assert.equal(r1.code, 'EMPTY_TEXT')
  assert.match(r1.error, /不能为空/)

  const r2 = await sendActive('group:' + OPENID, '  \n\t ')
  assert.equal(r2.ok, false)
  assert.equal(r2.code, 'EMPTY_TEXT')
  assert.equal(calls.length, 0)
})

test('target 解析出错时返回错误对象，不 throw 也不发请求', async () => {
  reset()
  const r1 = await sendActive('123456789', '你好') // 纯 QQ 号没有映射
  assert.equal(r1.ok, false)
  assert.equal(r1.code, 'BAD_TARGET')
  assert.match(r1.error, /OpenID/)

  const r2 = await sendActive('   ', '你好') // 空 target
  assert.equal(r2.ok, false)
  assert.equal(r2.code, 'BAD_TARGET')
  assert.match(r2.error, /target/)

  assert.equal(calls.length, 0)
})

// ── dryRun：只解析 + 校验长度 ──

test('dryRun 只解析 target，不发网络请求', async () => {
  reset()
  const r = await sendActive('group:' + OPENID, '你好', { dryRun: true })
  assert.deepEqual(r, {
    ok: true,
    dryRun: true,
    target: 'group:' + OPENID,
    scope: 'group',
    targetId: OPENID,
    length: 2,
  })
  assert.equal(calls.length, 0)
})

test('dryRun 把 c2c: 前缀归一成 private:', async () => {
  reset()
  const r = await sendActive('c2c:' + OPENID, '哈', { dryRun: true })
  assert.equal(r.ok, true)
  assert.equal(r.scope, 'c2c')
  assert.equal(r.target, 'private:' + OPENID)
  assert.equal(calls.length, 0)
})

test('dryRun 按 MAX_MESSAGE_LEN 裁剪长度', async () => {
  reset()
  const r = await sendActive('private:' + OPENID, 'x'.repeat(200), { dryRun: true })
  assert.equal(r.ok, true)
  assert.equal(r.length, MAX_MESSAGE_LEN)
})

// ── 真实发送路径（mock fetch，不出网）──

test('不带 msgId 就是主动发送，body 里没有 msg_id', async () => {
  reset()
  const r = await sendActive('group:' + OPENID, '你好')
  assert.equal(r.ok, true)
  assert.equal(r.message_id, 'msg-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.bot.qq.com/v2/groups/' + OPENID + '/messages')
  assert.equal(calls[0].body.msg_type, 2)
  assert.equal(calls[0].body.msg_id, undefined)
  assert.equal(calls[0].body.markdown.content, '你好')
})

test('带 msgId 走被动回复，并透传 msg_id；正文按上限裁剪', async () => {
  reset()
  const r = await sendActive('group:' + OPENID, 'y'.repeat(200), { msgId: 'msg_abc' })
  assert.equal(r.ok, true)
  assert.equal(calls[0].body.msg_id, 'msg_abc')
  assert.ok(Number(calls[0].body.msg_seq) >= 1)
  assert.equal(calls[0].body.markdown.content.length, MAX_MESSAGE_LEN)
})

test('平台报错时翻译成人话返回，不 throw', async () => {
  reset()
  replyOverride = { body: { code: 40054007, message: 'max length exceeded' } }
  const r = await sendActive('group:' + OPENID, '你好')
  assert.equal(r.ok, false)
  assert.ok(String(r.code || '').length > 0)
  assert.ok(String(r.error || '').length > 0)
  assert.equal(typeof r.hint, 'string')
  assert.equal(r.message_id, undefined)
})

test('超时按 opts.timeoutMs 收口，返回失败而不是抛错', async () => {
  reset()
  msgDelayMs = 100
  const r = await sendActive('group:' + OPENID, '你好', { timeoutMs: 10 })
  msgDelayMs = 5
  assert.equal(r.ok, false)
  assert.match(String(r.code) + String(r.error) + String(r.hint), /超时|TIMEOUT/)
  await sleep(150) // 等那条迟到的请求收尾，别污染后面的并发计数
})

// ── 群发 ──

test('sendMany 串行发送、顺序不变、条间有延迟', async () => {
  reset()
  const ids = ['A'.repeat(32), 'B'.repeat(32), 'C'.repeat(32)]
  const targets = ids.map((i) => 'group:' + i)
  const t0 = Date.now()
  const res = await sendMany(targets, '你好')
  const elapsed = Date.now() - t0

  assert.equal(res.length, 3)
  assert.deepEqual(res.map((x) => x.ok), [true, true, true])
  assert.deepEqual(res.map((x) => x.target), targets)
  assert.equal(maxLive, 1, '同一时刻只应该有一条在发')
  assert.deepEqual(
    calls.map((c) => c.url),
    ids.map((i) => 'https://api.bot.qq.com/v2/groups/' + i + '/messages'),
  )
  assert.ok(elapsed >= 30, '三条之间应有两段小延迟，实际 ' + elapsed + 'ms')
})

test('sendMany 一条失败不影响后面', async () => {
  reset()
  const a = 'A'.repeat(32)
  const b = 'B'.repeat(32)
  const res = await sendMany(['group:' + a, '123456789', 'group:' + b], '你好')
  assert.equal(res.length, 3)
  assert.equal(res[0].ok, true)
  assert.equal(res[1].ok, false)
  assert.equal(res[1].code, 'BAD_TARGET')
  assert.equal(res[2].ok, true)
  assert.equal(calls.length, 2, '失败的那条不该发请求')
})

test('sendMany 收到非数组时返回空数组', async () => {
  reset()
  assert.deepEqual(await sendMany(null, '你好'), [])
  assert.deepEqual(await sendMany(undefined, '你好'), [])
  assert.equal(calls.length, 0)
})

// ── 开关状态 ──

test('总开关打开时 isActiveSendAvailable / describeActiveSend 一致', () => {
  assert.equal(isActiveSendAvailable(), true)
  const d = describeActiveSend()
  assert.equal(d.enabled, true)
  assert.equal(d.supported, true)
  assert.equal(typeof d.note, 'string')
  assert.ok(d.note.length > 0)
})

test('总开关关闭时一律返回关闭错误（子进程，避免配置缓存）', () => {
  const mod = new URL('../lib/active-send.js', import.meta.url).href
  const script = `
import { isActiveSendAvailable, sendActive, describeActiveSend } from ${JSON.stringify(mod)}
const r = await sendActive('group:${OPENID}', '你好')
const d = await sendActive('group:${OPENID}', '你好', { dryRun: true })
process.stdout.write(JSON.stringify({ avail: isActiveSendAvailable(), r, d, desc: describeActiveSend() }))
`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, QQBOT_ACTIVE_SEND: '0' },
    encoding: 'utf8',
  })
  const j = JSON.parse(out)
  assert.equal(j.avail, false)
  assert.equal(j.r.ok, false)
  assert.equal(j.r.code, 'ACTIVE_SEND_DISABLED')
  assert.match(j.r.error, /关闭/)
  assert.equal(typeof j.r.hint, 'string')
  assert.equal(j.d.ok, false)
  assert.equal(j.d.code, 'ACTIVE_SEND_DISABLED')
  assert.equal(j.desc.enabled, false)
  assert.equal(j.desc.supported, true)
  assert.match(j.desc.note, /关闭/)
})
