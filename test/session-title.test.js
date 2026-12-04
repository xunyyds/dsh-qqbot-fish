// 会话标题规范：标题生成、合规判定、绑定反查，以及 installSessionTitle 的监听行为。
// 配置与偏好文件全部指向临时目录，避免碰真实数据与真实宿主服务。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-title-'))
const FISH_CWD = join(DIR, 'workspace')
const GROUP_OPENID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
const C2C_OPENID = 'B1C2D3E4F5A60718293A4B5C6D7E8F90'
const GROUP_SESSION = 'session-g1'
const C2C_SESSION = 'session-c1'
const PREFS = join(DIR, 'model-prefs.json')

process.env.FISH_WORKSPACE = FISH_CWD
process.env.DSH_HOME = DIR
process.env.DSH_QQBOT_PREFS_FILE = PREFS

writeFileSync(PREFS, JSON.stringify({
  sessionIds: {
    ['qqbot:app1:group:' + GROUP_OPENID]: GROUP_SESSION,
    ['qqbot:app1:c2c:' + C2C_OPENID]: C2C_SESSION,
  },
}))

const {
  TITLE_GROUP_PREFIX, TITLE_PRIVATE_PREFIX, titleFor, titleCompliant,
  isFishSession, bindingOf, installSessionTitle,
} = await import('../lib/session-title.js')

// 假宿主服务：记录 rename 调用，get 返回已改名的标题。
function makeService(opts = {}) {
  const titles = new Map()
  const renames = []
  return {
    renames,
    titles,
    get: (session) => ({ title: titles.get(String((session && session.id) || '')) || '' }),
    rename: async (session, title) => {
      const id = String((session && session.id) || '')
      renames.push({ id, title: String(title) })
      titles.set(id, String(title))
      if (opts.renameError) throw opts.renameError
    },
  }
}

// 假 ctx：get 只认 sessionTitle 服务，on 捕获 session/event 处理器。
function makeCtx(service) {
  const handlers = []
  return {
    handlers,
    get: (name) => (name === 'sessionTitle' ? service : undefined),
    on: (event, handler) => { if (event === 'session/event') handlers.push(handler) },
  }
}

const groupSession = () => ({ id: GROUP_SESSION, header: { cwd: FISH_CWD } })
const c2cSession = () => ({ id: C2C_SESSION, header: { cwd: FISH_CWD } })
const namedOptions = {
  resolveGroupName: async () => '测试群',
  resolveSpeakerName: async () => '小鱼',
}

test('titleFor：群与私聊的有名标题', () => {
  assert.equal(TITLE_GROUP_PREFIX, 'QQ群')
  assert.equal(TITLE_PRIVATE_PREFIX, '私聊')
  assert.equal(titleFor('group', '测试群', GROUP_OPENID), 'QQ群测试群')
  assert.equal(titleFor('c2c', '小鱼', C2C_OPENID), '私聊小鱼')
})

test('titleFor：无名时用 OpenID 末六位兜底，内部统一大写', () => {
  assert.equal(titleFor('group', '', GROUP_OPENID), 'QQ群群' + GROUP_OPENID.slice(-6))
  assert.equal(titleFor('c2c', '', C2C_OPENID), '私聊用户' + C2C_OPENID.slice(-6))
  // 小写 OpenID 也要按大写兜底
  assert.equal(titleFor('group', '', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'), 'QQ群群7E8F90')
  assert.equal(titleFor('c2c', '', 'a1b2c3d4e5f60718293a4b5c6d7e8f90'), '私聊用户7E8F90')
})

test('titleFor：去掉换行并截断到 40 字', () => {
  assert.equal(titleFor('group', '群\n名', GROUP_OPENID), 'QQ群群名')
  const longName = 'x'.repeat(45)
  const out = titleFor('group', longName, GROUP_OPENID)
  assert.equal(out.length, 40)
  assert.equal(out, 'QQ群' + 'x'.repeat(37))
  const outC2c = titleFor('c2c', longName, C2C_OPENID)
  assert.equal(outC2c.length, 40)
  assert.equal(outC2c, '私聊' + 'x'.repeat(38))
  // 先去换行再截断：60 字带一个换行，截完应是前 30 字加 7 字
  const messy = 'a'.repeat(30) + '\n' + 'b'.repeat(30)
  assert.equal(titleFor('group', messy, GROUP_OPENID), 'QQ群' + 'a'.repeat(30) + 'b'.repeat(7))
})

test('titleCompliant：群与私聊的正反例', () => {
  assert.equal(titleCompliant('QQ群测试群', 'group'), true)
  assert.equal(titleCompliant('QQ群群D7E8F90', 'group'), true)
  assert.equal(titleCompliant('QQ群', 'group'), false)
  assert.equal(titleCompliant('', 'group'), false)
  assert.equal(titleCompliant('私聊小鱼', 'c2c'), true)
  assert.equal(titleCompliant('私聊用户D7E8F90', 'c2c'), true)
  assert.equal(titleCompliant('私聊', 'c2c'), false)
  assert.equal(titleCompliant('', 'c2c'), false)
  // 前缀与范围对不上
  assert.equal(titleCompliant('QQ群测试群', 'c2c'), false)
  assert.equal(titleCompliant('私聊小鱼', 'group'), false)
})

test('isFishSession：看工作目录或会话 id 前缀', () => {
  assert.equal(isFishSession({ id: 'session-1', header: { cwd: FISH_CWD } }), true)
  assert.equal(isFishSession({ id: 'qqbot-whatever', header: { cwd: join(DIR, 'other') } }), true)
  assert.equal(isFishSession({ id: 'session-1', header: { cwd: join(DIR, 'other') } }), false)
  assert.equal(isFishSession({ id: 'session-1', header: {} }), false)
})

test('bindingOf：先反查 prefs，再解析会话 id 片段', () => {
  assert.deepEqual(bindingOf(GROUP_SESSION), { scope: 'group', openid: GROUP_OPENID })
  assert.deepEqual(bindingOf(C2C_SESSION), { scope: 'c2c', openid: C2C_OPENID })
  const lower = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const parsed = bindingOf('qqbot-102030:group:' + lower)
  assert.equal(parsed.scope, 'group')
  assert.equal(parsed.openid.toUpperCase(), lower.toUpperCase())
  assert.equal(bindingOf('qqbot-102030:c2c:' + lower).scope, 'c2c')
  assert.equal(bindingOf('session-not-there'), null)
})

test('安装：群会话按群名改名为 QQ群测试群', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  assert.equal(ctx.handlers.length, 1)
  await ctx.handlers[0](groupSession(), { type: 'user/message' })
  assert.deepEqual(service.renames, [{ id: GROUP_SESSION, title: 'QQ群测试群' }])
})

test('安装：私聊会话按说话人改名为 私聊小鱼', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  await ctx.handlers[0](c2cSession(), { type: 'user/message' })
  assert.deepEqual(service.renames, [{ id: C2C_SESSION, title: '私聊小鱼' }])
})

test('安装：非鱼会话（目录不同且 id 不匹配前缀）不触发', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  const session = { id: 'session-plain', header: { cwd: join(DIR, 'other') } }
  await ctx.handlers[0](session, { type: 'user/message' })
  await ctx.handlers[0](session, { type: 'session/title' })
  assert.equal(service.renames.length, 0)
})

test('安装：绑定反查不到的会话不改名', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  const session = { id: 'qqbot-not-bound', header: { cwd: FISH_CWD } }
  await ctx.handlers[0](session, { type: 'user/message' })
  assert.equal(service.renames.length, 0)
})

test('安装：已有合规标题且取不到名字时，不拿兜底名覆盖', async () => {
  const service = makeService()
  service.titles.set(GROUP_SESSION, 'QQ群已有标题')
  const ctx = makeCtx(service)
  installSessionTitle(ctx, {
    resolveGroupName: async () => '',
    resolveSpeakerName: async () => '',
  })
  await ctx.handlers[0](groupSession(), { type: 'user/message' })
  assert.equal(service.renames.length, 0)
  assert.equal(service.titles.get(GROUP_SESSION), 'QQ群已有标题')
})

test('安装：session/title 事件重复触发只改一次', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  const session = groupSession()
  await ctx.handlers[0](session, { type: 'session/title' })
  await ctx.handlers[0](session, { type: 'session/title' })
  assert.equal(service.renames.length, 1)
  assert.equal(service.renames[0].title, 'QQ群测试群')
})

test('安装：同一会话并发事件去重，只改一次', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  installSessionTitle(ctx, {
    resolveGroupName: async () => { await gate; return '测试群' },
    resolveSpeakerName: async () => { await gate; return '小鱼' },
  })
  const session = groupSession()
  const first = ctx.handlers[0](session, { type: 'user/message' })
  const second = ctx.handlers[0](session, { type: 'session/title' })
  release()
  await Promise.all([first, second])
  assert.equal(service.renames.length, 1)
})

test('安装：宿主 rename 抛错只记日志，不外抛', async () => {
  const service = makeService({ renameError: new Error('rename 炸了') })
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  await assert.doesNotReject(ctx.handlers[0](groupSession(), { type: 'user/message' }))
})

test('安装：名字解析抛错同样不外抛', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, {
    resolveGroupName: async () => { throw new Error('接口炸了') },
    resolveSpeakerName: async () => '小鱼',
  })
  await assert.doesNotReject(ctx.handlers[0](groupSession(), { type: 'user/message' }))
  assert.equal(service.renames.length, 0)
})

test('安装：非用户消息与标题事件不处理', async () => {
  const service = makeService()
  const ctx = makeCtx(service)
  installSessionTitle(ctx, namedOptions)
  await ctx.handlers[0](groupSession(), { type: 'other/event' })
  await ctx.handlers[0](groupSession(), {})
  assert.equal(service.renames.length, 0)
})

test('安装：宿主缺少 sessionTitle 服务或 rename 时不注册监听', () => {
  const noService = makeCtx(null)
  installSessionTitle(noService, namedOptions)
  assert.equal(noService.handlers.length, 0)

  const noRename = makeCtx({ get: (session) => ({ title: '' }) })
  installSessionTitle(noRename, namedOptions)
  assert.equal(noRename.handlers.length, 0)
})
