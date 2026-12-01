// 出站处理：分条 / 静默 / 身份保密。标记与名单都来自 config，这里只测行为。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { splitReply, isSilentReply, scrubIdentity, processOutbound } from '../lib/outbound-filter.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('没有标记就整条返回', () => {
  assert.deepEqual(splitReply('就一句话'), ['就一句话'])
})

test('[[BR]] / <<BR>> / 【分条】 都能分条，两侧空白被吃掉', () => {
  assert.deepEqual(splitReply('第一段 [[BR]] 第二段'), ['第一段', '第二段'])
  assert.deepEqual(splitReply('第一段\n<<BR>>\n第二段'), ['第一段', '第二段'])
  assert.deepEqual(splitReply('第一段【分条】第二段'), ['第一段', '第二段'])
})

test('空段被丢掉，全是标记时退回原文', () => {
  assert.deepEqual(splitReply('甲[[BR]][[BR]]乙'), ['甲', '乙'])
  assert.deepEqual(splitReply('[[BR]]'), ['[[BR]]'])
})

test('连着调两次结果一致（回归：带 /g 的 test 会推进 lastIndex）', () => {
  assert.deepEqual(splitReply('a[[BR]]b'), ['a', 'b'])
  assert.deepEqual(splitReply('a[[BR]]b'), ['a', 'b'])
  assert.deepEqual(splitReply('x[[BR]]y'), ['x', 'y'])
})

test('超过上限的段按 maxLen 硬切', () => {
  assert.deepEqual(splitReply('abcdef', 3), ['abc', 'def'])
  assert.deepEqual(splitReply('a[[BR]]123456', 4), ['a', '1234', '56'])
})

test('默认上限来自配置（4000）', () => {
  const long = 'x'.repeat(4100)
  const parts = splitReply(long)
  assert.equal(parts.length, 2)
  assert.equal(parts[0].length, 4000)
  assert.equal(parts[1].length, 100)
})

test('超长但没标记也照样切（回归：原来只在有标记时才切）', () => {
  const parts = splitReply('字'.repeat(9000))
  assert.ok(parts.length >= 3, String(parts.length))
  for (const p of parts) assert.ok(p.length <= 4000, String(p.length))
})

test('切分优先落在段落/句子边界，不把一句话劈开', () => {
  const sentence = '第一句话说完了。'
  const text = sentence.repeat(400) // 3600 字
  const parts = splitReply(text)
  assert.ok(parts.length >= 1)
  for (const p of parts) assert.ok(p.endsWith('。'), JSON.stringify(p.slice(-8)))
})

test('按字节切时不切断汉字（纯文本路径用）', () => {
  const text = '鱼'.repeat(1000) // 3000 字节
  const parts = splitReply(text, 4000, 2000)
  assert.equal(parts.length, 2)
  assert.equal(parts[0], '鱼'.repeat(666)) // 2000 字节 = 666 个三字节汉字
  for (const p of parts) assert.ok(Buffer.byteLength(p, 'utf8') <= 2000)
})

test('[不回] 类标记整条静默，大小写无关', () => {
  assert.equal(isSilentReply('[不回]'), true)
  assert.equal(isSilentReply('  [沉默]。 '), true)
  assert.equal(isSilentReply('[SKIP]'), true)
  assert.equal(isSilentReply('[沉默]()。'), true)
})

test('带正文或普通方括号不算静默', () => {
  assert.equal(isSilentReply('[不回] 但是我还是要说'), false)
  assert.equal(isSilentReply('[skip]（嗯）'), false)
  assert.equal(isSilentReply('[图] 你看这个'), false)
  assert.equal(isSilentReply(''), false)
})

test('模型名 / 厂商名被替换成「内部设定」，出现几次换几次', () => {
  assert.equal(scrubIdentity('我是 DeepSeek-V3'), '我是 内部设定')
  assert.equal(scrubIdentity('DeepSeek 和 DeepSeek'), '内部设定 和 内部设定')
  assert.equal(scrubIdentity('用 GPT-4 和 Claude'), '用 内部设定 和 内部设定')
  assert.equal(scrubIdentity('腾讯混元大模型'), '腾讯内部设定大模型')
  assert.equal(scrubIdentity('今天群里很热闹'), '今天群里很热闹')
})

test('processOutbound：静默返回 null，正常返回分条并清洗', () => {
  assert.equal(processOutbound('[不回]'), null)
  const parts = processOutbound('我是 DeepSeek[[BR]]第二段', {})
  assert.deepEqual(parts, ['我是 内部设定', '第二段'])
})

test('用户可以在环境变量里追加要抹掉的名字', () => {
  const script = `
    const m = await import(${JSON.stringify(join(ROOT, 'lib/outbound-filter.js'))});
    console.log(m.scrubIdentity('Qwen 和 豆包 都在'));
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, QQBOT_IDENTITY_EXTRA: 'Qwen,豆包' },
    encoding: 'utf8',
  })
  assert.equal(out.trim(), '内部设定 和 内部设定 都在')
})
