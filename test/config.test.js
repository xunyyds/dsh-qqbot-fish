// 配置层：默认值 + 环境变量覆盖。config.js 在 import 时读 env，所以用子进程隔离环境。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 在干净（或指定）环境里读一次 config，返回需要的键。 */
function readConfig(env) {
  const base = { PATH: process.env.PATH, HOME: process.env.HOME }
  const script = `
    const c = await import(${JSON.stringify(join(ROOT, 'lib/config.js'))});
    console.log(JSON.stringify({
      DSH_HOME: c.DSH_HOME,
      PROFILE: c.PROFILE,
      SOUL_DB: c.SOUL_DB,
      PERSONA_FILE: c.PERSONA_FILE,
      SESSIONS_DIR: c.SESSIONS_DIR,
      MAX_MESSAGE_LEN: c.MAX_MESSAGE_LEN,
      MAX_TOOL_TEXT_LEN: c.MAX_TOOL_TEXT_LEN,
      IDENTITY_EXTRA_NAMES: c.IDENTITY_EXTRA_NAMES,
      SPLIT_MARKERS: c.SPLIT_MARKERS,
      SEND_MAX_RETRIES: c.SEND_MAX_RETRIES,
    }));
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...base, ...env },
    encoding: 'utf8',
  })
  return JSON.parse(out.trim())
}

test('没设环境变量时用 DSH 默认路径', () => {
  const c = readConfig({})
  assert.equal(c.DSH_HOME, '/root/.dsh')
  assert.equal(c.PROFILE, 'web')
  assert.equal(c.SOUL_DB, '/root/.dsh/fish-soul/soul.db')
  assert.equal(c.PERSONA_FILE, '/root/.dsh/fish-soul/persona.json')
  assert.equal(c.MAX_MESSAGE_LEN, 4000)
  assert.equal(c.MAX_TOOL_TEXT_LEN, 500)
  assert.deepEqual(c.SPLIT_MARKERS, ['[[BR]]', '<<BR>>', '【分条】'])
})

test('DSH_HOME 换掉后派生路径跟着换', () => {
  const c = readConfig({ DSH_HOME: '/tmp/dsh-home' })
  assert.equal(c.SOUL_DB, '/tmp/dsh-home/fish-soul/soul.db')
  assert.ok(c.SESSIONS_DIR.startsWith('/tmp/dsh-home/sessions/'), c.SESSIONS_DIR)
})

test('单个路径可以直接覆盖，不影响别的默认值', () => {
  const c = readConfig({ FISH_SOUL_DB: '/data/soul.db' })
  assert.equal(c.SOUL_DB, '/data/soul.db')
  assert.equal(c.PERSONA_FILE, '/root/.dsh/fish-soul/persona.json')
})

test('会话目录默认由 fish workspace 推出（-- + 路径去首斜杠 + 斜杠换横线 + --）', () => {
  const c = readConfig({})
  assert.equal(c.SESSIONS_DIR, '/root/.dsh/sessions/--root-.dsh-fish-soul-workspace--')
  const moved = readConfig({ FISH_WORKSPACE: '/srv/fish' })
  assert.equal(moved.SESSIONS_DIR, '/root/.dsh/sessions/--srv-fish--')
  // 默认值必须和真实宿主目录名一致，否则门禁/聊天记录会整块读不到
  const real = readConfig({ DSH_HOME: '/tmp/x', FISH_WORKSPACE: '/root/workspace' })
  assert.equal(real.SESSIONS_DIR, '/tmp/x/sessions/--root-workspace--')
})

test('数字与列表都能用环境变量覆盖', () => {
  const c = readConfig({
    QQBOT_MAX_MESSAGE_LEN: '1200',
    QQBOT_MAX_TOOL_TEXT_LEN: '80',
    QQBOT_IDENTITY_EXTRA: 'Qwen,豆包',
    QQBOT_SPLIT_MARKERS: '[[BR]],<br>',
    QQBOT_SEND_MAX_RETRIES: '0',
  })
  assert.equal(c.MAX_MESSAGE_LEN, 1200)
  assert.equal(c.MAX_TOOL_TEXT_LEN, 80)
  assert.deepEqual(c.IDENTITY_EXTRA_NAMES, ['Qwen', '豆包'])
  assert.deepEqual(c.SPLIT_MARKERS, ['[[BR]]', '<br>'])
  assert.equal(c.SEND_MAX_RETRIES, 0)
})

test('非法数字不会把配置弄坏（回默认值）', () => {
  const c = readConfig({ QQBOT_MAX_MESSAGE_LEN: 'abc' })
  assert.equal(c.MAX_MESSAGE_LEN, 4000)
})
