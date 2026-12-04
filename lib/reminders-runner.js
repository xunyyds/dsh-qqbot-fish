import { REMINDER_TICK_MS, REMINDER_MAX_AHEAD_MS } from './config.js'
import { DAY_MS } from './constants.js'
import { alog } from './stack.js'
import { describeTime } from './reminders.js'

const TICK_BATCH = 10

export function channelTargetOf(row) {
  const id = String((row && row.channelId) || '').trim()
  if (!id) return ''
  const ch = String((row && row.channel) || '').toLowerCase()
  if (ch === 'group' || ch === 'guild') return 'group:' + id
  return 'private:' + id
}

export function reminderNotice(row, now = Date.now()) {
  const when = describeTime(row && row.dueAt, now)
  const what = String((row && row.reason) || '').trim() || '该做的事'
  const origin = String((row && row.origin) || '')
  const late = Number(row && row.dueAt) ? Math.max(0, now - Number(row.dueAt)) : 0
  const head = late > 10 * 60 * 1000 ? `（本来 ${when} 该提醒你）` : ''
  const tail = origin === 'remember' ? '' : ''
  return `${head}到点了：${what}${tail}`.trim()
}

export async function runOnce(deps, now = Date.now()) {
  const d = deps || {}
  const log = typeof d.log === 'function' ? d.log : alog
  const result = { scanned: 0, sent: 0, failed: 0, skipped: 0 }

  let listDue = d.listDue
  let markSent = d.markSent
  let markFailed = d.markFailed
  let send = d.send

  if (!listDue || !markSent || !markFailed) {
    try {
      const m = await import('./reminders.js')
      listDue = listDue || m.listDueReminders
      markSent = markSent || m.markReminderSent
      markFailed = markFailed || m.markReminderFailed
    } catch (e) {
      log('提醒调度：加载存储层失败 ' + String((e && e.message) || e).slice(0, 60))
      return result
    }
  }
  if (!send) {
    try {
      const m = await import('./active-send.js')
      send = async (target, text) => m.sendActive(target, text)
    } catch (e) {
      log('提醒调度：加载发送模块失败 ' + String((e && e.message) || e).slice(0, 60))
      return result
    }
  }

  let rows = []
  try {
    rows = await listDue(now, TICK_BATCH)
  } catch (e) {
    log('提醒调度：查到期失败 ' + String((e && e.message) || e).slice(0, 60))
    return result
  }
  if (!Array.isArray(rows)) return result

  for (const row of rows) {
    result.scanned++
    const target = channelTargetOf(row)
    if (!target) {
      result.skipped++
      log(`提醒 #${row && row.id} 没有可用的目标，跳过`)
      try { await markFailed(row.id, new Error('没有 channelId')) } catch {}
      continue
    }
    try {
      const r = await send(target, reminderNotice(row, now))
      if (r && r.ok === false) throw new Error(r.error || '发送返回失败')
      await markSent(row.id)
      result.sent++
    } catch (e) {
      result.failed++
      try { await markFailed(row.id, e) } catch {}
      log(`提醒 #${row && row.id} 发送失败：` + String((e && e.message) || e).slice(0, 80))
    }
  }
  return result
}

export function startReminderRunner(deps) {
  let running = false
  let stopped = false
  const log = (deps && typeof deps.log === 'function') ? deps.log : alog

  const tick = async () => {
    if (stopped || running) return
    running = true
    try {
      const r = await runOnce(deps, Date.now())
      if (r.sent || r.failed) log(`提醒调度：发出 ${r.sent} 条，失败 ${r.failed} 条`)
    } catch (e) {
      log('提醒调度：tick 异常 ' + String((e && e.message) || e).slice(0, 80))
    } finally {
      running = false
    }
  }

  const timer = setInterval(tick, REMINDER_TICK_MS)
  if (typeof timer.unref === 'function') timer.unref()
  void tick()

  return () => {
    stopped = true
    clearInterval(timer)
  }
}

export function maxAheadText() {
  const days = Math.round(REMINDER_MAX_AHEAD_MS / DAY_MS)
  return `最多能设到 ${days} 天以后`
}
