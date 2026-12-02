// 入站媒体：附件解析、注入文案、下载落盘（超限分支）、索引查询与包装链共存。
// 不联网：下载走 file:// 或注入假 fetch；配置路径先指向临时目录再动态 import。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const DIR = mkdtempSync(join(tmpdir(), 'fish-inbound-'))
const MEDIA = join(DIR, 'media')
const PREFS = join(DIR, 'model-prefs.json')
const GROUP = 'B1C2D3E4F5A60718293A4B5C6D7E8F90'
process.env.FISH_DATA_DIR = DIR
process.env.QQBOT_FISH_CONFIG = join(DIR, 'qqbot-fish.json')
process.env.QQBOT_FISH_LOG = join(DIR, 'qqbot.log')
process.env.DSH_QQBOT_PREFS_FILE = PREFS
process.env.QQBOT_INBOUND_MEDIA_DIR = MEDIA
process.env.QQBOT_INBOUND_MEDIA = '1'
process.env.QQBOT_INBOUND_MEDIA_MAX_BYTES = '64'
const media = await import('../lib/inbound-media.js')

/** 等后台的 setImmediate + 落盘跑完。 */
const settle = () => new Promise((r) => setTimeout(r, 200))

// ── describeAttachments ──

test('认得出图片附件：只给 type / url / name / size 四个字段', () => {
  const msg = {
    kind: 'group',
    attachments: [{ content_type: 'image/png', url: 'https://x.test/a.png', filename: 'a.png', size: 1234, width: 800, height: 600 }],
  }
  assert.deepEqual(media.describeAttachments(msg), [
    { type: 'image', url: 'https://x.test/a.png', name: 'a.png', size: 1234 },
  ])
  // 契约就是这四个键：图片的宽高、语音转写这些额外信息不往外漏
  assert.deepEqual(Object.keys(media.describeAttachments(msg)[0]).sort(), ['name', 'size', 'type', 'url'])
})

test('附件只在 msg.raw.attachments 里也认', () => {
  const msg = { kind: 'c2c', raw: { attachments: [{ content_type: 'image/jpeg', url: 'https://x.test/b.jpg' }] } }
  assert.deepEqual(media.describeAttachments(msg), [
    { type: 'image', url: 'https://x.test/b.jpg', name: 'b.jpg', size: 0 },
  ])
})

test('语音优先存服务端转好的 wav，并带上文字转写', () => {
  const msg = {
    kind: 'group',
    attachments: [{
      content_type: 'voice',
      url: 'https://x.test/v.silk',
      voice_wav_url: 'https://x.test/v.wav',
      asr_refer_text: '今天下雨了',
      filename: 'v.silk',
      size: 5,
    }],
  }
  const [att] = media.describeAttachments(msg)
  assert.equal(att.type, 'voice')
  assert.equal(att.url, 'https://x.test/v.wav')
  assert.equal(att.name, 'v.silk')
  assert.equal(att.asr, '今天下雨了')
})

test('未知类型算文件，视频单独一类', () => {
  const msg = {
    attachments: [
      { content_type: 'application/zip', url: 'https://x.test/f.zip', filename: 'f.zip' },
      { content_type: 'video/mp4', url: 'https://x.test/v.mp4' },
    ],
  }
  const rows = media.describeAttachments(msg)
  assert.deepEqual(rows.map((r) => r.type), ['file', 'video'])
  assert.equal(rows[0].name, 'f.zip')
  assert.equal(rows[1].name, 'v.mp4')
})

test('缺字段不报错：没有 url / filename 也照给形状', () => {
  const rows = media.describeAttachments({ attachments: [{ content_type: 'image/jpeg' }] })
  assert.deepEqual(rows, [{ type: 'image', url: '', name: '', size: 0 }])
})

test('没有附件、结构不认识时返回空数组', () => {
  assert.deepEqual(media.describeAttachments(), [])
  assert.deepEqual(media.describeAttachments(null), [])
  assert.deepEqual(media.describeAttachments('随便什么'), [])
  assert.deepEqual(media.describeAttachments({}), [])
  assert.deepEqual(media.describeAttachments({ attachments: [] }), [])
  assert.deepEqual(media.describeAttachments({ attachments: 'nope' }), [])
  // 数组里混着垃圾值：只跳过坏的那几个
  assert.deepEqual(media.describeAttachments({ attachments: [null, 3, {}, [], { content_type: 'image/png', url: 'https://x.test/ok.png' }] })
    .map((r) => r.url), ['https://x.test/ok.png'])
})

test('同一份附件在 msg 和 msg.raw 里各一份时只算一次', () => {
  const att = { content_type: 'image/png', url: 'https://x.test/same.png' }
  const msg = { kind: 'group', attachments: [att], raw: { attachments: [att] } }
  assert.equal(media.describeAttachments(msg).length, 1)
})

test('引用消息里的附件不算这条消息的', () => {
  const msg = {
    kind: 'group',
    refMsgIdx: 'q1',
    msgElements: [
      { msg_idx: 'q1', attachments: [{ content_type: 'image/png', url: 'https://x.test/quote.png' }] },
      { msg_idx: 'm2', attachments: [{ content_type: 'image/png', url: 'https://x.test/now.png' }] },
    ],
  }
  assert.deepEqual(media.describeAttachments(msg).map((r) => r.url), ['https://x.test/now.png'])
})

// ── mediaNoteFor ──

test('注入文案：群里 / 对方，按类型说清楚，一行一个附件', () => {
  const group = { kind: 'group', attachments: [{ content_type: 'image/png', url: 'https://x.test/a.png' }] }
  assert.equal(media.mediaNoteFor(group, [{ path: '/tmp/a.png', type: 'image' }]), '[群里发来一张图 /tmp/a.png]')
  const c2c = { kind: 'c2c', attachments: [{ content_type: 'voice', url: 'https://x.test/v.wav' }] }
  assert.equal(media.mediaNoteFor(c2c, [{ path: '/tmp/v.wav', type: 'voice' }]), '[对方发来一段语音 /tmp/v.wav]')
  assert.equal(media.mediaNoteFor({}, [{ path: '/tmp/f.pdf', type: 'file' }]), '[有人发来一个文件 /tmp/f.pdf]')
  const two = media.mediaNoteFor(group, [
    { path: '/tmp/1.jpg', type: 'image' },
    { path: '/tmp/2.mp4', type: 'video' },
  ])
  assert.equal(two, '[群里发来一张图 /tmp/1.jpg]\n[群里发来一段视频 /tmp/2.mp4]')
})

test('语音有转写时把转写也带上', () => {
  const msg = { kind: 'group', attachments: [{ content_type: 'voice', voice_wav_url: 'https://x.test/v.wav', asr_refer_text: '晚安' }] }
  assert.equal(media.mediaNoteFor(msg, [{ path: '/tmp/v.wav', type: 'voice' }]), '[群里发来一段语音 /tmp/v.wav]（语音转写：晚安）')
})

test('没有附件 / 没有落地结果时是空串', () => {
  assert.equal(media.mediaNoteFor({ kind: 'group' }, []), '')
  assert.equal(media.mediaNoteFor({ kind: 'group' }, null), '')
  assert.equal(media.mediaNoteFor(null, undefined), '')
  assert.equal(media.mediaNoteFor({ kind: 'group' }, [{ type: 'image' }]), '')
})

// ── saveAttachment ──

test('file:// 源下载到 images/，文件名是时间戳 + 随机 6 位', async () => {
  const src = join(DIR, 'small.png')
  writeFileSync(src, Buffer.alloc(20, 7))
  const saved = await media.saveAttachment(
    { type: 'image', name: 'small.png', url: pathToFileURL(src).href, size: 20 },
    MEDIA,
  )
  assert.ok(saved)
  assert.equal(saved.type, 'image')
  assert.equal(saved.bytes, 20)
  assert.match(saved.path, /[\\/]images[\\/]\d{8}-\d{6}-[0-9a-f]{6}\.png$/)
  assert.equal(existsSync(saved.path), true)
  assert.equal(statSync(saved.path).size, 20)
  assert.deepEqual(readFileSync(saved.path), Buffer.alloc(20, 7))
})

test('按类型分目录：语音进 voices/，文件进 files/', async () => {
  const wav = join(DIR, 'v.wav')
  writeFileSync(wav, Buffer.alloc(10, 1))
  const voice = await media.saveAttachment({ content_type: 'voice', url: pathToFileURL(wav).href }, MEDIA)
  assert.match(voice.path, /[\\/]voices[\\/]/)
  assert.match(voice.path, /\.wav$/)

  const pdf = join(DIR, 'f.pdf')
  writeFileSync(pdf, Buffer.alloc(9, 2))
  const file = await media.saveAttachment({ content_type: 'application/pdf', url: pathToFileURL(pdf).href }, MEDIA)
  assert.equal(file.type, 'file')
  assert.match(file.path, /[\\/]files[\\/]/)
  assert.match(file.path, /\.pdf$/)
})

test('声明大小就超限：不下载，直接 null', async () => {
  const src = join(DIR, 'tiny.png')
  writeFileSync(src, Buffer.alloc(5, 1))
  const saved = await media.saveAttachment(
    { content_type: 'image/png', url: pathToFileURL(src).href, size: 9999 },
    MEDIA,
  )
  assert.equal(saved, null)
})

test('下下来才发现超限：丢弃、不落盘，返回 null', async () => {
  const big = join(DIR, 'big.png')
  writeFileSync(big, Buffer.alloc(200, 3))
  const saved = await media.saveAttachment({ content_type: 'image/png', url: pathToFileURL(big).href }, MEDIA)
  assert.equal(saved, null)
})

test('注入假 fetch：正常读字节，content-length 超限则不下载', async () => {
  let hit = 0
  const ok = async (url, init) => {
    hit++
    assert.ok(init && init.signal, '要带超时信号')
    return { ok: true, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([1, 2, 3]) }
  }
  const saved = await media.saveAttachment({ content_type: 'image/png', url: 'https://x.test/a.png' }, MEDIA, { fetch: ok })
  assert.equal(saved.bytes, 3)
  assert.equal(hit, 1)

  const big = async () => ({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? '999999' : null) },
    arrayBuffer: async () => { throw new Error('不该走到这里') },
  })
  assert.equal(await media.saveAttachment({ content_type: 'image/png', url: 'https://x.test/big.png' }, MEDIA, { fetch: big }), null)
})

test('下载失败 / 协议不认 / 字段不对：一律 null，不 throw', async () => {
  const bad = async () => { throw new Error('网络挂了') }
  assert.equal(await media.saveAttachment({ content_type: 'image/png', url: 'https://x.test/x.png' }, MEDIA, { fetch: bad }), null)
  const notOk = async () => ({ ok: false, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([1]) })
  assert.equal(await media.saveAttachment({ content_type: 'image/png', url: 'https://x.test/x.png' }, MEDIA, { fetch: notOk }), null)
  assert.equal(await media.saveAttachment({ content_type: 'image/png', url: 'ftp://x.test/x.png' }, MEDIA), null)
  assert.equal(await media.saveAttachment({ content_type: 'image/png' }, MEDIA), null)
  assert.equal(await media.saveAttachment(null, MEDIA), null)
})

// ── 索引 / recentMediaFor / mediaStats ──

test('索引 jsonl 解析：坏行跳过、没 path 的跳过、按会话取最近的几条', () => {
  mkdirSync(MEDIA, { recursive: true })
  writeFileSync(join(MEDIA, 'index.jsonl'), [
    JSON.stringify({ at: '2026-12-01T00:00:00.000Z', session_id: 'session-a', type: 'image', path: '/x/a.jpg', bytes: 100 }),
    '这不是 json',
    '',
    JSON.stringify({ at: '2026-12-01T00:01:00.000Z', session_id: 'session-b', type: 'voice', path: '/x/b.wav', bytes: 20 }),
    JSON.stringify({ at: '2026-12-01T00:02:00.000Z', session_id: 'session-a', type: 'file', path: '/x/c.pdf', bytes: 30 }),
    JSON.stringify({ session_id: 'session-a', type: 'image', bytes: 5 }),
  ].join('\n') + '\n')

  assert.deepEqual(media.recentMediaFor('session-a', 5).map((r) => r.path), ['/x/a.jpg', '/x/c.pdf'])
  assert.deepEqual(media.recentMediaFor('session-a', 1).map((r) => r.path), ['/x/c.pdf'])
  assert.deepEqual(media.recentMediaFor('session-b', 5).map((r) => r.type), ['voice'])
  assert.deepEqual(media.recentMediaFor('session-z', 5), [])
  assert.deepEqual(media.recentMediaFor('', 5), [])
  // 条数写 0 / 乱写就当没传，按默认 5 条
  assert.deepEqual(media.recentMediaFor('session-a', 0).map((r) => r.path), ['/x/a.jpg', '/x/c.pdf'])

  const stat = media.mediaStats()
  assert.deepEqual(stat, { count: 3, bytes: 150 })
})

// ── 包装：链式共存 + 后台落盘 ──

test('installOn：先走原链并原样返回，再异步落盘、写索引', async () => {
  writeFileSync(PREFS, JSON.stringify({ sessionIds: { [`qqbot:102030:group:${GROUP}`]: 'session-g' } }))
  const src = join(DIR, 'group.png')
  writeFileSync(src, Buffer.alloc(10, 9))
  const calls = []
  const proto = {
    handleInboundMessage: async function (raw) { calls.push({ self: this, raw }); return 'ok' },
  }
  const stop = media.installOn(proto, { dir: MEDIA })
  assert.equal(typeof stop, 'function')

  const bot = { appId: '102030' }
  const msg = {
    kind: 'group',
    groupOpenid: GROUP,
    messageId: 'm-1',
    attachments: [{ content_type: 'image/png', url: pathToFileURL(src).href, filename: 'group.png', size: 10 }],
  }
  const before = media.mediaStats().count
  assert.equal(await proto.handleInboundMessage.call(bot, msg), 'ok')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].self, bot)

  await settle()
  const rows = media.recentMediaFor('session-g', 5)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].type, 'image')
  assert.equal(rows[0].bytes, 10)
  assert.equal(existsSync(rows[0].path), true)
  assert.equal(media.mediaStats().count, before + 1)

  // 停掉之后：原链照走，但不再落盘
  stop()
  assert.equal(await proto.handleInboundMessage.call(bot, msg), 'ok')
  await settle()
  assert.equal(media.mediaStats().count, before + 1)
  assert.equal(calls.length, 2)
})

test('与别的包装共存：装两层也总是调用上一版，不丢链', async () => {
  const order = []
  const proto = { handleInboundMessage: async function () { order.push('原链'); return 'a' } }
  const stop1 = media.installOn(proto, { dir: join(DIR, 'chain') })
  const stop2 = media.installOn(proto, { dir: join(DIR, 'chain') })
  assert.equal(await proto.handleInboundMessage.call({}, { kind: 'group' }), 'a')
  assert.deepEqual(order, ['原链'])
  stop1()
  stop2()
})

test('装不上的情况都返回 null / 空 stop，不 throw', async () => {
  assert.equal(media.installOn(null), null)
  assert.equal(media.installOn({}), null)
  assert.equal(media.installOn({ handleInboundMessage: 'nope' }), null)
  const stop = await media.installInboundMedia({ dir: join(DIR, 'sdk') })
  assert.equal(typeof stop, 'function')
  stop()
})
