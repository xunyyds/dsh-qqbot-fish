// 官方 bot 的日志尾部；引擎托管官方插件，这里只读不启停。
import { appendFileSync, readFileSync, statSync } from 'node:fs'

export const STACK_LOG = '/root/.dsh/profiles/web/logs/qqbot.log'

export function alog(msg) {
  try { appendFileSync(STACK_LOG, new Date().toISOString() + ' [fish-kit] ' + msg + '\n') } catch {}
}

export function tailLog(file, lines = 10) {
  try {
    const txt = readFileSync(file, 'utf8')
    return txt.trimEnd().split('\n').slice(-lines)
  } catch { return [] }
}

export function lastError(file) {
  try {
    const rows = readFileSync(file, 'utf8').split('\n')
    for (let i = rows.length - 1; i >= 0; i--) {
      if (/error|失败|错误/i.test(rows[i])) return rows[i].slice(0, 160)
    }
    return ''
  } catch { return '' }
}
