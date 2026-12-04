import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { LOG_FILE } from './config.js'

export const STACK_LOG = LOG_FILE

let logDirReady = false

export function alog(msg) {
  try {
    if (!logDirReady) {
      mkdirSync(dirname(STACK_LOG), { recursive: true })
      logDirReady = true
    }
    appendFileSync(STACK_LOG, new Date().toISOString() + ' [fish-kit] ' + msg + '\n')
  } catch {}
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
