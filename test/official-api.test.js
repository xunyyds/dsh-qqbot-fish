// target 解析：group:/private:/c2c:/guild: 前缀、纯 openid、QQ 号映射。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveTarget, messagePath } from '../lib/official-api.js'

const OPENID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'

test('group: 前缀解析成群消息', () => {
  assert.deepEqual(resolveTarget('group:' + OPENID), { scope: 'group', targetId: OPENID })
})

test('private:/c2c: 前缀都按私聊', () => {
  assert.deepEqual(resolveTarget('private:' + OPENID), { scope: 'c2c', targetId: OPENID })
  assert.deepEqual(resolveTarget('c2c:' + OPENID), { scope: 'c2c', targetId: OPENID })
})

test('guild: 前缀按群口径处理', () => {
  assert.deepEqual(resolveTarget('guild:' + OPENID), { scope: 'group', targetId: OPENID })
})

test('裸 openid 默认私聊', () => {
  assert.deepEqual(resolveTarget(OPENID), { scope: 'c2c', targetId: OPENID })
})

test('纯数字 QQ 号必须查映射，查不到就报错', () => {
  assert.throws(() => resolveTarget('123456789'), /OpenID/)
})

test('纯数字 QQ 号有映射时才放行（带 scope 的键优先）', () => {
  const map = { '123456789': OPENID, 'group:987654321': 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF' }
  assert.deepEqual(resolveTarget('123456789', map), { scope: 'c2c', targetId: OPENID })
  assert.deepEqual(resolveTarget('group:987654321', map), {
    scope: 'group',
    targetId: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF',
  })
})

test('空 target 直接报错，不猜', () => {
  assert.throws(() => resolveTarget(''), /target/)
  assert.throws(() => resolveTarget('   '), /target/)
})

test('消息路径按 scope 拼', () => {
  assert.equal(messagePath('group', OPENID), '/v2/groups/' + OPENID + '/messages')
  assert.equal(messagePath('c2c', OPENID), '/v2/users/' + OPENID + '/messages')
})
