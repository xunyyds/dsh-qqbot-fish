import { DatabaseSync } from 'node:sqlite'
import { DAY_MS, HOUR_MS, MINUTE_MS } from './constants.js'
import {
  SOUL_DB, CHARACTER_ID, REMINDER_MAX_AHEAD_MS, REMINDER_MAX_ATTEMPTS,
  REMINDER_RETRY_MS, REMINDER_GRACE_MS,
} from './config.js'
import { alog } from './stack.js'

let db = null
let dbFailed = false

function open() {
  if (db) return db
  if (dbFailed) return null
  try {
    db = new DatabaseSync(SOUL_DB)
    db.exec(`CREATE TABLE IF NOT EXISTS pending (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id TEXT,
      owner_id TEXT,
      channel TEXT,
      channel_id TEXT,
      due_at INTEGER,
      reason TEXT,
      status TEXT,
      created_at INTEGER,
      attempts INTEGER,
      origin TEXT
    )`)
    try { db.exec('PRAGMA journal_mode = WAL') } catch {}
    return db
  } catch (e) {
    dbFailed = true
    alog('提醒库打不开（soul.db 缺失或不可写）：' + String((e && e.message) || e).slice(0, 80))
    return null
  }
}

const now0 = () => Date.now()

export function createReminder({ ownerId, channel, channelId, dueAt, reason, origin }) {
  const owner = String(ownerId || '').trim()
  const at = Number(dueAt) || 0
  if (!owner || !at) return null
  const now = now0()
  if (at <= now + 1000) return null
  if (at - now > REMINDER_MAX_AHEAD_MS) return null
  const d = open()
  if (!d) return null
  try {
    const r = d.prepare(`INSERT INTO pending (character_id, owner_id, channel, channel_id, due_at, reason, status, created_at, attempts, origin)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?)`)
      .run(CHARACTER_ID, owner, String(channel || 'qq'), String(channelId || ''), at,
        String(reason || '').slice(0, 500), now, String(origin || 'manual'))
    return { id: Number(r.lastInsertRowid), dueAt: at }
  } catch (e) {
    alog('提醒写入失败：' + String((e && e.message) || e).slice(0, 80))
    return null
  }
}

function toRow(r) {
  return {
    id: Number(r.id),
    ownerId: String(r.owner_id || ''),
    channel: String(r.channel || ''),
    channelId: String(r.channel_id || ''),
    dueAt: Number(r.due_at) || 0,
    reason: String(r.reason || ''),
    attempts: Number(r.attempts) || 0,
    status: String(r.status || ''),
  }
}

export function listDueReminders(now = now0(), limit = 10) {
  const d = open()
  if (!d) return []
  try {
    const rows = d.prepare(`SELECT * FROM pending
      WHERE status = 'pending' AND due_at <= ?
      ORDER BY due_at ASC LIMIT ?`).all(now, Math.max(1, Number(limit) || 10))
    const out = []
    const expire = d.prepare("UPDATE pending SET status = 'expired' WHERE id = ?")
    for (const r of rows) {
      const row = toRow(r)
      if (now - row.dueAt > REMINDER_GRACE_MS) {
        try { expire.run(row.id) } catch {}
        continue
      }
      out.push(row)
    }
    return out
  } catch (e) {
    alog('提醒查询失败：' + String((e && e.message) || e).slice(0, 80))
    return []
  }
}

export function listRemindersFor(ownerId, opts) {
  const d = open()
  const owner = String(ownerId || '').trim()
  if (!d || !owner) return []
  const o = opts || {}
  const limit = Math.max(1, Number(o.limit) || 20)
  try {
    const sql = o.includeDone
      ? `SELECT * FROM pending WHERE owner_id = ? ORDER BY due_at DESC LIMIT ?`
      : `SELECT * FROM pending WHERE owner_id = ? AND status = 'pending' ORDER BY due_at ASC LIMIT ?`
    return d.prepare(sql).all(owner, limit).map(toRow)
  } catch { return [] }
}

export function cancelReminder(id, ownerId, isMaster) {
  const d = open()
  const rid = Number(id)
  if (!d || !Number.isInteger(rid)) return '编号不对，说一下要取消哪一条。'
  try {
    const row = d.prepare('SELECT * FROM pending WHERE id = ?').get(rid)
    if (!row) return `没有找到提醒 #${rid}。`
    const st = String(row.status || '')
    if (st === 'sent') return `提醒 #${rid} 已经发过了。`
    if (st === 'cancelled') return `提醒 #${rid} 之前就取消过了。`
    if (!isMaster && String(row.owner_id) !== String(ownerId || '')) return `提醒 #${rid} 不是你的，不能取消。`
    d.prepare("UPDATE pending SET status = 'cancelled' WHERE id = ?").run(rid)
    return `已取消提醒 #${rid}。`
  } catch (e) {
    return '取消失败（记忆库忙），稍后再试。'
  }
}

export function markReminderSent(id) {
  const d = open()
  const rid = Number(id)
  if (!d || !Number.isInteger(rid)) return false
  try {
    d.prepare("UPDATE pending SET status = 'sent' WHERE id = ?").run(rid)
    return true
  } catch { return false }
}

export function markReminderFailed(id, err) {
  const d = open()
  const rid = Number(id)
  if (!d || !Number.isInteger(rid)) return false
  try {
    const row = d.prepare('SELECT attempts FROM pending WHERE id = ?').get(rid)
    if (!row) return false
    const attempts = (Number(row.attempts) || 0) + 1
    if (attempts >= REMINDER_MAX_ATTEMPTS) {
      d.prepare("UPDATE pending SET attempts = ?, status = 'failed' WHERE id = ?").run(attempts, rid)
    } else {
      d.prepare("UPDATE pending SET attempts = ?, due_at = due_at + ? WHERE id = ?")
        .run(attempts, REMINDER_RETRY_MS, rid)
    }
    alog(`提醒 #${rid} 发送失败（第 ${attempts} 次）：` + String((err && err.message) || err).slice(0, 80))
    return true
  } catch { return false }
}

export function reminderStats(now = now0()) {
  const d = open()
  if (!d) return { pending: 0, due: 0, sent: 0, failed: 0, nextAt: 0 }
  try {
    const one = (sql) => Number((d.prepare(sql).get() || {}).n) || 0
    const next = d.prepare("SELECT MIN(due_at) AS t FROM pending WHERE status = 'pending'").get()
    return {
      pending: one("SELECT COUNT(*) AS n FROM pending WHERE status = 'pending'"),
      due: one("SELECT COUNT(*) AS n FROM pending WHERE status = 'pending' AND due_at <= " + Number(now)),
      sent: one("SELECT COUNT(*) AS n FROM pending WHERE status = 'sent'"),
      failed: one("SELECT COUNT(*) AS n FROM pending WHERE status = 'failed'"),
      nextAt: Number(next && next.t) || 0,
    }
  } catch { return { pending: 0, due: 0, sent: 0, failed: 0, nextAt: 0 } }
}

const CN_NUM = { 零: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }

function cnToNum(s) {
  const t = String(s || '').trim()
  if (!t) return NaN
  if (/^\d+$/.test(t)) return Number(t)
  if (t === '半') return 0.5
  if (t.length === 1) return CN_NUM[t] ?? NaN
  if (t.startsWith('十')) return 10 + (CN_NUM[t[1]] || 0)
  if (t.endsWith('十')) return (CN_NUM[t[0]] || 0) * 10
  if (t.includes('十')) {
    const [a, b] = t.split('十')
    return (CN_NUM[a] || 0) * 10 + (CN_NUM[b] || 0)
  }
  return NaN
}

const TIME_UNIT = { m: MINUTE_MS, h: HOUR_MS, d: DAY_MS }
const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }

function atClock(base, hour, minute) {
  const d = new Date(base)
  d.setHours(hour, minute, 0, 0)
  let ts = d.getTime()
  if (ts <= base) ts += DAY_MS
  return ts
}

export function parseWhen(text, now = now0()) {
  const s = String(text || '').trim()
  if (!s) return null

  const iso = Date.parse(s)
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s) && Number.isFinite(iso)) return iso > now ? iso : null

  let m = /^\+?\s*(\d+(?:\.\d+)?)\s*(m|min|分钟?|h|小时?|d|天)$/i.exec(s)
  if (m) {
    const n = Number(m[1])
    const unit = m[2].toLowerCase()
    const ms = unit.startsWith('m') ? TIME_UNIT.m : unit.startsWith('h') ? TIME_UNIT.h : TIME_UNIT.d
    return now + n * ms
  }

  if (/^(半|一个半?)小时$/.test(s)) return now + 0.5 * HOUR_MS

  m = /^([零一两二三四五六七八九十\d]+)\s*个?\s*(分钟|小时|天)(?:之后|以后|后)?$/.exec(s)
  if (m) {
    const n = cnToNum(m[1])
    if (Number.isFinite(n)) {
      const unit = m[2] === '分钟' ? TIME_UNIT.m : m[2] === '小时' ? TIME_UNIT.h : TIME_UNIT.d
      return now + n * unit
    }
  }

  m = /^(大后天|后天|明天|今日|今天)\s*(?:的)?\s*(?:(\d{1,2})[:：.点时](\d{1,2})?\s*分?)?$/.exec(s)
  if (m) {
    const dayOff = m[1] === '后天' ? 2 : m[1] === '大后天' ? 3 : 0
    const base = new Date(now)
    base.setDate(base.getDate() + dayOff)
    const start = base.getTime()
    if (m[2] === undefined) {
      if (dayOff === 0) return now + HOUR_MS
      const d = new Date(start)
      d.setHours(9, 0, 0, 0)
      return d.getTime()
    }
    const h = Number(m[2])
    const mi = m[3] === undefined ? 0 : Number(m[3])
    if (h > 23 || mi > 59) return null
    const d = new Date(start)
    d.setHours(h, mi, 0, 0)
    return d.getTime() > now ? d.getTime() : d.getTime() + DAY_MS
  }

  m = /^(?:周|星期|礼拜)([一二三四五六日天])\s*(?:(\d{1,2})[:：.点时](\d{1,2})?\s*分?)?$/.exec(s)
  if (m) {
    const target = WEEKDAY[m[1]]
    const d = new Date(now)
    const cur = d.getDay()
    let diff = (target - cur + 7) % 7
    if (diff === 0) diff = 7
    d.setDate(d.getDate() + diff)
    const h = m[2] === undefined ? 9 : Number(m[2])
    const mi = m[3] === undefined ? 0 : Number(m[3])
    if (h > 23 || mi > 59) return null
    d.setHours(h, mi, 0, 0)
    return d.getTime()
  }

  m = /^(\d{1,2})\s*[:：.点时]\s*(\d{1,2})?\s*分?$/.exec(s)
  if (m) {
    const h = Number(m[1]); const mi = m[2] === undefined ? 0 : Number(m[2])
    if (h > 23 || mi > 59) return null
    return atClock(now, h, mi)
  }

  return null
}

const pad2 = (n) => String(n).padStart(2, '0')
const WEEK_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function describeTime(ts, now = now0()) {
  const t = Number(ts) || 0
  if (!t) return ''
  const d = new Date(t)
  const base = new Date(now)
  const day0 = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime()
  const dayX = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((dayX - day0) / DAY_MS)
  const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  if (diffDays === 0) return '今天 ' + hm
  if (diffDays === 1) return '明天 ' + hm
  if (diffDays === 2) return '后天 ' + hm
  if (diffDays === -1) return '昨天 ' + hm
  if (diffDays > 2 && diffDays < 7) return WEEK_ZH[d.getDay()] + ' ' + hm
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm}`
}

export function describeReminder(row, now = now0()) {
  if (!row) return ''
  const when = describeTime(row.dueAt, now)
  const what = String(row.reason || '').trim()
  const st = String(row.status || 'pending')
  const tail = st === 'pending' ? '' : st === 'sent' ? '（已发）' : st === 'cancelled' ? '（已取消）' : st === 'failed' ? '（没发出去）' : '（已过期）'
  return `${when}${tail}：${what}`.trim()
}

export function resetReminderDb() {
  db = null
  dbFailed = false
}
