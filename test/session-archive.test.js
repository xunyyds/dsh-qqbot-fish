// session-archive：绑定快照、变更比对、归档调用与轮询安装。
// config.js 在 import 时读 env，路径与轮询间隔要先设好再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-archive-'))
const PREFS = join(DIR, 'prefs.json')

process.env.DSH_HOME = DIR
process.env.DSH_QQBOT_PREFS_FILE = PREFS
process.env.QQBOT_BINDING_POLL_MS = '20'

const {
  bindingSnapshot,
  changedBindings,
  archiveSessionId,
  installSessionArchive,
} = await import('../lib/session-archive.js')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const K_GROUP = 'qqbot:app:group:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const K_C2C = 'qqbot:app:c2c:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function writePrefs(sessionIds) {
  writeFileSync(PREFS, JSON.stringify({ sessionIds }, null, 2) + '\n', 'utf8')
}

test('bindingSnapshot 收非空字符串值，忽略空值', () => {
  writePrefs({
    [K_GROUP]: 'sid-keep',
    [K_C2C]: '',
    'qqbot:app:group:ccccccccccccccccccccccccccccccc': null,
  })
  const snap = bindingSnapshot()
  assert.equal(snap.size, 1)
  assert.equal(snap.get(K_GROUP), 'sid-keep')
  assert.equal(snap.has(K_C2C), false)
})

test('changedBindings 只返回值变化的 key 的旧 sessionId', () => {
  const prev = new Map([[K_GROUP, 'sid-a'], [K_C2C, 'sid-b']])
  const next = new Map([[K_GROUP, 'sid-a'], [K_C2C, 'sid-x']])
  assert.deepEqual(changedBindings(prev, next), ['sid-b'])
})

test('changedBindings 键消失与新增不返回，结果去重', () => {
  const K_GONE = 'qqbot:app:group:dddddddddddddddddddddddddddddddd'
  const K_DUP = 'qqbot:app:c2c:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
  const K_NEW = 'qqbot:app:group:ffffffffffffffffffffffffffffffffff'
  const prev = new Map([
    [K_GROUP, 'sid-same'],
    [K_GONE, 'sid-gone'],
    [K_C2C, 'sid-dup'],
    [K_DUP, 'sid-dup'],
  ])
  const next = new Map([
    [K_GROUP, 'sid-same'],
    [K_C2C, 'sid-new'],
    [K_NEW, 'sid-new2'],
  ])
  assert.deepEqual(changedBindings(prev, next), ['sid-dup'])
})

test('archiveSessionId 正常归档并记录参数，缺方法返回 false，抛错不冒泡', async () => {
  const calls = []
  const ok = await archiveSessionId({
    archiveSession: (sid, opts) => { calls.push([sid, opts]) },
  }, 'sid-1')
  assert.equal(ok, true)
  assert.deepEqual(calls, [['sid-1', { stopActivity: true }]])

  assert.equal(await archiveSessionId({}, 'sid-2'), false)
  assert.equal(await archiveSessionId(null, 'sid-3'), false)

  assert.equal(await archiveSessionId({
    archiveSession: () => { throw new Error('归档炸了') },
  }, 'sid-4'), false)
})

test('installSessionArchive 轮询归档变更会话，stop 后不再轮询', async () => {
  const archived = []
  const registry = {
    archiveSession: (sid, opts) => { archived.push([sid, opts]); return Promise.resolve() },
  }
  let stopFn = null
  const ctx = {
    get: (name) => (name === 'workspaceRegistry' ? registry : undefined),
    effect: (fn) => { stopFn = fn },
    on: () => {},
  }

  writePrefs({ [K_GROUP]: 'old-sid-0001' })
  installSessionArchive(ctx)
  assert.equal(archived.length, 0)

  writePrefs({ [K_GROUP]: 'new-sid-000002' })
  await sleep(100)
  assert.deepEqual(archived, [['old-sid-0001', { stopActivity: true }]])

  stopFn()
  archived.length = 0
  writePrefs({ [K_GROUP]: 'after-stop-00003' })
  await sleep(80)
  assert.equal(archived.length, 0)
})
