// 错误码翻译与环形缓冲：三种输入抠码、retryable 判定、缓冲上限、对外文案不泄露路径。
// config.js 在 import 时读 env，所以先把日志指向临时目录、保留条数调小，再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-err-'))
const LOG = join(DIR, 'qqbot.log')
process.env.QQBOT_FISH_LOG = LOG
process.env.QQBOT_DIAG_ERROR_KEEP = '3'
const ec = await import('../lib/error-codes.js')

// ── 三种输入抠码 ──

test('Error 输入：code= 业务码优先于 HTTP 状态', () => {
  const e = new Error('官方接口调用失败 /v2/groups/x/messages：HTTP 403 code=40054007 正文过长')
  const r = ec.explainError(e)
  assert.equal(r.code, 40054007)
  assert.match(r.zh, /太长/)
  assert.equal(r.retryable, false)
})

test('Error 输入：只有 HTTP 状态时按平台层解释', () => {
  const auth = ec.explainError(new Error('官方 QQ 机器人鉴权失败（HTTP 401），检查 appId/appSecret'))
  assert.equal(auth.code, 401)
  assert.match(auth.zh, /鉴权/)
  assert.equal(auth.retryable, false)
})

test('字符串输入：裸的 8 位业务码、code= 形态都能抠出来', () => {
  const bare = ec.explainError('平台返回 40054007')
  assert.equal(bare.code, 40054007)
  assert.match(bare.zh, /太长/)

  const eq = ec.explainError('boom code=304082 at upload')
  assert.equal(eq.code, 304082)
  assert.match(eq.zh, /富媒体/)
  assert.equal(eq.retryable, true)
})

test('对象输入：{code, message} 与 {err_code, msg} 都认', () => {
  const dup = ec.explainError({ code: 40054005, message: 'duplicate message' })
  assert.equal(dup.code, 40054005)
  assert.match(dup.zh, /重复/)
  assert.equal(dup.retryable, false)

  const freq = ec.explainError({ err_code: 22009, msg: '频率限制' })
  assert.equal(freq.code, 22009)
  assert.match(freq.zh, /超频/)
  assert.equal(freq.retryable, true)
})

test('对象里的 3 位 code 按 HTTP 状态算，不当业务码', () => {
  const r = ec.explainError({ code: 403, message: 'no permission' })
  assert.equal(r.code, 403)
  assert.match(r.zh, /权限/)
  assert.equal(r.retryable, false)
})

test('HTTP 状态码不会被当成业务码扫出来', () => {
  const r = ec.explainError('HTTP 401 bad token')
  assert.equal(r.code, 401)
  assert.notEqual(r.code, 40100)
})

test('没收录的业务码落到「其它平台错误」，不编含义', () => {
  const r = ec.explainError('平台错误 code=49999999')
  assert.equal(r.code, 49999999)
  assert.equal(r.zh, '其它平台错误')
  assert.equal(r.retryable, false)
})

test('认不出的输入也只给兜底，不 throw', () => {
  for (const v of [null, undefined, 0, {}, [], '???', new Error('')]) {
    const r = ec.explainError(v)
    assert.equal(typeof r.code, 'number')
    assert.equal(typeof r.zh, 'string')
    assert.equal(typeof r.hint, 'string')
    assert.equal(typeof r.retryable, 'boolean')
  }
  assert.equal(ec.explainError('???').zh, '其它平台错误')
  assert.equal(ec.explainError(null).code, 0)
})

// ── retryable ──

test('retryable：限频 / 5xx / 超频 / 富媒体失败可重试，其余先别重发', () => {
  const yes = ['HTTP 429', 'HTTP 500', 'HTTP 503', 'code=22009', 'code=304082', 'code=304083']
  const no = [
    'HTTP 400', 'HTTP 401', 'HTTP 403', 'HTTP 404',
    'code=40054007', 'code=40054005', 'code=40034003', 'code=11244', 'code=11245',
  ]
  for (const s of yes) assert.equal(ec.explainError(s).retryable, true, s)
  for (const s of no) assert.equal(ec.explainError(s).retryable, false, s)
})

test('超时 / 中断：提示消息可能已发出，别急着重发', () => {
  const byName = Object.assign(new Error('timer'), { name: 'TimeoutError' })
  const aborted = Object.assign(new Error('aborted by signal'), { name: 'AbortError' })
  // official-api 会把 TimeoutError 转成普通 Error，只剩中文「超时」可认
  const byText = '官方接口请求失败 /v2/users/x/messages：超时'
  for (const e of [byName, aborted, byText]) {
    const r = ec.explainError(e)
    assert.match(r.zh, /超时/, String(e))
    assert.match(r.hint, /已发出|重发/, String(e))
    assert.equal(r.retryable, true, String(e))
  }
})

// ── 环形缓冲 ──

test('环形缓冲只留最近 DIAG_ERROR_KEEP 条，最新在前', () => {
  ec.clearErrors()
  for (const code of [22009, 304082, 40054007, 40054005, 40034003]) {
    ec.recordError('code=' + code, 'send')
  }
  const rows = ec.recentErrors()
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map((r) => r.code), [40034003, 40054005, 40054007])
  for (const r of rows) {
    assert.equal(r.where, 'send')
    assert.equal(typeof r.at, 'number')
    assert.equal(typeof r.zh, 'string')
    assert.ok(r.zh.length > 0)
  }

  // n 截取；返回副本，改副本不影响缓冲
  assert.deepEqual(ec.recentErrors(2).map((r) => r.code), [40034003, 40054005])
  rows[0].code = -1
  assert.equal(ec.recentErrors()[0].code, 40034003)
})

test('clearErrors 清空缓冲', () => {
  ec.clearErrors()
  assert.deepEqual(ec.recentErrors(), [])
  ec.recordError(new Error('HTTP 500'), 'panel')
  assert.equal(ec.recentErrors().length, 1)
  ec.clearErrors()
  assert.equal(ec.recentErrors().length, 0)
  assert.equal(ec.recentErrors(5).length, 0)
})

test('recordError 往插件日志补一行，坏入参也不抛', () => {
  ec.clearErrors()
  assert.doesNotThrow(() => ec.recordError(new Error('官方接口调用失败 /v2/x：HTTP 500'), 'group-send'))
  assert.doesNotThrow(() => ec.recordError(null))
  const rows = ec.recentErrors()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].where, '') // 最新那条没传 where
  assert.equal(rows[1].where, 'group-send')
  assert.equal(rows[1].code, 500)

  const log = readFileSync(LOG, 'utf8')
  assert.match(log, /\[错误\] group-send code=500/)
  assert.match(log, /未知位置/)
})

// ── 对外文案 ──

test('formatErrorForUser：一句说明 + 一句怎么办，不泄露本机路径', () => {
  const e = new Error('官方接口调用失败 /root/.dsh/fish-soul/workspace/qqbot.log：HTTP 500')
  const text = ec.formatErrorForUser(e)
  assert.match(text, /平台在抖动/)
  assert.match(text, /错误码 500/)
  for (const leak of ['/root', '.dsh', 'fish-soul', 'workspace', 'qqbot.log']) {
    assert.ok(!text.includes(leak), '不该出现 ' + leak)
  }
  assert.ok(!text.includes('\n'), '不能带换行')
  assert.ok(text.length <= 200, '文案别太长')
  assert.match(text, /。$/)
})

test('formatErrorForUser 覆盖超时、业务码与兜底', () => {
  assert.match(ec.formatErrorForUser(Object.assign(new Error('x'), { name: 'TimeoutError' })), /超时/)
  assert.match(ec.formatErrorForUser('code=40054007'), /太长/)
  assert.match(ec.formatErrorForUser({ code: 429 }), /限频|等几秒/)
  assert.match(ec.formatErrorForUser(null), /其它平台错误/)
})
