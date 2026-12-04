import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-guard-'))
process.env.FISH_DATA_DIR = DIR
process.env.DSH_HOME = join(DIR, 'dsh-home')
process.env.QQBOT_SESSION_MANAGER_PATHS = join(DIR, 'missing.js')
const { patchSessionManager } = await import('../lib/session-guard.js')

function makeProto() {
  return {
    cwdSeen: '',
    getOrCreate(x) { this.cwdSeen = this.config.cwd; return 'raw:' + x },
    workspaceDirCache: 'old',
    workspaceDir() { return this.workspaceDirCache },
    mayCreateAfterResumeFailure: async () => false,
    modelResolver: {
      id: 'session-abc',
      getSessionId() { return this.id },
      clearSessionId() { this.id = '' },
    },
    config: { cwd: '/old/path' },
  }
}

test('接管后每次取会话都把工作区纠正为当前工作区', async () => {
  const proto = makeProto()
  assert.equal(patchSessionManager(proto), true)
  assert.equal(await proto.getOrCreate('k'), 'raw:k')
  assert.notEqual(proto.cwdSeen, '/old/path')
  assert.ok(proto.cwdSeen.endsWith('workspace'))
})

test('接管后工作目录永远返回当前工作区并自动建目录', async () => {
  const proto = makeProto()
  patchSessionManager(proto)
  const dir = proto.workspaceDir()
  assert.ok(dir.endsWith('workspace'))
  const { existsSync } = await import('node:fs')
  assert.equal(existsSync(dir), true)
})

test('指向的会话不在盘上时放行重建并清掉映射', async () => {
  const proto = makeProto()
  patchSessionManager(proto)
  const verdict = await proto.mayCreateAfterResumeFailure('key', 'session-abc', new Error('x'))
  assert.equal(verdict, true)
  assert.equal(proto.modelResolver.id, '')
})

test('会话还在盘上时不放行重建', async () => {
  const proto = makeProto()
  patchSessionManager(proto)
  const sid = 'session-' + 'a'.repeat(8)
  const sessionsRoot = mkdtempSync(join(tmpdir(), 'fish-sess-'))
  const dir = join(sessionsRoot, sid)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl'), '')
  const guard = await import('../lib/session-guard.js')
  guard.__setTestSessionsRoot(sessionsRoot)
  proto.modelResolver.id = sid
  const verdict = await proto.mayCreateAfterResumeFailure('key', sid, new Error('x'))
  guard.__setTestSessionsRoot('')
  assert.equal(verdict, false)
  assert.equal(proto.modelResolver.id, sid)
})

test('重复接管被挡住', () => {
  const proto = makeProto()
  assert.equal(patchSessionManager(proto), true)
  assert.equal(patchSessionManager(proto), false)
  assert.equal(patchSessionManager(null), false)
  assert.equal(patchSessionManager({}), false)
})
