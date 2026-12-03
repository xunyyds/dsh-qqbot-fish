// 诊断：脱敏（openid / 密钥 / 家目录）与报障包产物。
// config.js 在 import 时读 env，所以先把数据目录、日志、报障包路径指向临时目录再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = mkdtempSync(join(tmpdir(), 'fish-diag-'))
const REPORT = join(DIR, 'diag-report.md')
process.env.DSH_HOME = DIR
process.env.DSH_PROFILE_DIR = join(DIR, 'profile')
process.env.FISH_DATA_DIR = DIR
process.env.FISH_SOUL_DB = join(DIR, 'soul.db') // 不存在 → 记忆读不到但诊断照常
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')
process.env.QQBOT_DIAG_REPORT = REPORT
process.env.QQBOT_DIAG_ERROR_KEEP = '6'
process.env.QQBOT_DIAG_CACHE_MS = '1' // 诊断缓存压到 1ms，测试里每次都能重新收集
process.env.DSH_CREDENTIAL_PATHS = join(DIR, 'nope.yml') // 指到不存在的文件，别读真实凭据
process.env.DSH_VERSION = '9.9.9-test'
delete process.env.QQBOT_APPID
delete process.env.QQBOT_SECRET

const rep = await import('../lib/features/diag-report.js')
const diag = await import('../lib/features/diag.js')

const OPENID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'

// ── 脱敏函数 ──

test('openid 打码：32 位 hex 只留前 6 位', () => {
  assert.equal(rep.maskOpenids('openid=' + OPENID), 'openid=A1B2C3…')
  assert.equal(rep.maskOpenid(OPENID), 'A1B2C3…')
  assert.equal(rep.maskOpenid(OPENID.toLowerCase()), 'a1b2c3…')
  // 不是 32 位 hex 就不动
  assert.equal(rep.maskOpenid('ABC123'), 'ABC123')
  const longer = OPENID + 'F'
  assert.equal(rep.maskOpenids(longer), longer)
})

test('密钥打码：appSecret 的值换成 ***', () => {
  const yaml = rep.maskSecrets('appSecret: SuperSecretValue')
  assert.ok(!yaml.includes('SuperSecretValue'))
  assert.ok(yaml.includes('appSecret: ***'))

  const json = rep.maskSecrets('{"appSecret": "SuperSecretValue"}')
  assert.ok(!json.includes('SuperSecretValue'))
  assert.ok(json.includes('***'))

  // 普通文本不受影响
  assert.equal(rep.maskSecrets('这一行没有密钥'), '这一行没有密钥')
})

test('路径归家：/root 与 /home/<用户> 换成 ~', () => {
  assert.equal(rep.tildify('/root/.dsh/fish-soul/soul.db'), '~/.dsh/fish-soul/soul.db')
  assert.equal(rep.tildify('在 /home/alice/projects/x 里'), '在 ~/projects/x 里')
  assert.equal(rep.tildify('/Users/bob/Library/x'), '~/Library/x')
  // 不是家目录的绝对路径保持原样
  assert.equal(rep.tildify('/opt/dsh/node_modules/x'), '/opt/dsh/node_modules/x')
})

test('sanitizeText 一次做完全部脱敏', () => {
  const s = rep.sanitizeText(
    'openid ' + OPENID + ' appSecret: s3cret /root/x/y /home/bob/z',
    '1234567890',
  )
  assert.ok(!s.includes(OPENID))
  assert.ok(!s.includes('s3cret'))
  assert.ok(!s.includes('/root'))
  assert.ok(!s.includes('/home/bob'))
  assert.ok(s.includes('A1B2C3…'))
  assert.ok(s.includes('~'))
})

// ── 报障包 ──

test('renderReport 对空数据也不 throw，小节标题齐全', () => {
  let text = ''
  assert.doesNotThrow(() => { text = rep.renderReport(null) })
  for (const h of ['## 环境', '## 能力矩阵', '## 配置摘要', '## 记忆与提醒', '## 最近错误', '## 日志尾部', '## 复现步骤']) {
    assert.ok(text.includes(h), '缺少小节 ' + h)
  }
})

test('buildReport 落盘：关键小节齐全、不含明文 secret 与 openid、权限 0600', async () => {
  const data = {
    version: { plugin: '9.9.9', node: 'v24.0.0', host: '1.2.3', platform: 'linux x64' },
    features: [
      { title: '工具门禁', subtitle: '可用', tone: 'good' },
      { title: 'dsh-go 面板', subtitle: '可用', tone: 'good' },
    ],
    featuresNote: '',
    config: {
      configured: true,
      appIdPrefix: '1234567890', // 故意给长值：报告里必须只剩前 4 位
      secretConfigured: true,
      apiOk: true,
      apiNote: '',
      memoryDb: true,
      reminderDb: true,
    },
    memory: { ok: true, total: 12, people: 2, top: [{ owner: OPENID, count: 7 }] },
    reminders: { ok: true, pending: 3, due: 1, nextAt: 0 },
    errors: [{ at: 0, where: 'send', code: 40034003, zh: '发送超频', hint: '等几秒再发', retryable: true }],
    logTail: [
      '2026-12-02T00:00:00Z [fish-kit] appSecret: SuperSecretValue',
      'openid ' + OPENID + ' 在 /root/.dsh/fish-soul 里',
    ],
  }

  // 先放一个权限更宽的旧文件：报障包必须把它收紧回 0600
  writeFileSync(REPORT, '旧内容', { mode: 0o644 })
  const res = await rep.buildReport({ data })
  assert.equal(res.file, REPORT)
  assert.ok(res.bytes > 0)
  assert.ok(existsSync(res.file))

  const text = readFileSync(res.file, 'utf8')
  for (const h of ['## 环境', '## 能力矩阵', '## 配置摘要', '## 记忆与提醒', '## 最近错误', '## 日志尾部', '## 复现步骤']) {
    assert.ok(text.includes(h), '缺少小节 ' + h)
  }
  // 顺序：环境在能力矩阵前，配置摘要在记忆前
  assert.ok(text.indexOf('## 环境') < text.indexOf('## 能力矩阵'))
  assert.ok(text.indexOf('## 配置摘要') < text.indexOf('## 记忆与提醒'))
  // 版本、能力、错误都写进去了
  assert.ok(text.includes('9.9.9'))
  assert.ok(text.includes('工具门禁'))
  assert.ok(text.includes('发送超频'))
  // 不许出现明文 secret / 完整 openid / 超长 appId
  assert.ok(!text.includes('SuperSecretValue'))
  assert.ok(!text.includes(OPENID))
  assert.ok(!text.includes('1234567890'))
  assert.ok(text.includes('1234****'))
  // 路径归家
  assert.ok(text.includes('~/.dsh/fish-soul'))
  assert.ok(!text.includes('/root'))
  // 文件权限：Windows 只有只读位，不适用 POSIX mode
  if (process.platform !== 'win32') assert.equal(statSync(res.file).mode & 0o777, 0o600)
  assert.equal(res.bytes, Buffer.byteLength(text, 'utf8'))
})

test('buildReport 不带参数也能产出（入口 re-export 可用）', async () => {
  const res = await diag.buildReport()
  assert.equal(typeof res.file, 'string')
  assert.ok(res.file.length > 0, '报障包路径不该为空')
  assert.ok(res.bytes > 0)
  assert.ok(existsSync(res.file))
  const text = readFileSync(res.file, 'utf8')
  assert.ok(text.startsWith('# QQ 机器人报障包'))
})

test('日志尾部脱敏后进诊断数据，原文不外泄', async () => {
  writeFileSync(
    process.env.QQBOT_FISH_LOG,
    '2026-12-02T00:00:00Z [fish-kit] appSecret: SuperSecretValue openid ' + OPENID + ' /root/.dsh/x\n',
  )
  // 诊断有 1ms 缓存，等一下确保这次真的重新读日志
  await new Promise((r) => setTimeout(r, 5))
  const d = await diag.collectDiag()
  assert.ok(Array.isArray(d.logTail))
  const joined = d.logTail.join('\n')
  assert.ok(!joined.includes('SuperSecretValue'))
  assert.ok(!joined.includes(OPENID))
  assert.ok(!joined.includes('/root'))
  // 老字段还在，面板不会因为升级拿不到东西
  assert.ok(Array.isArray(d.rows))
  assert.ok(Array.isArray(d.logRows))
  assert.equal(typeof d.errorText, 'string')
  assert.ok(Array.isArray(d.errors))
  assert.equal(typeof d.version.plugin, 'string')
  assert.ok('reminders' in d)
  assert.ok('memory' in d)
})
