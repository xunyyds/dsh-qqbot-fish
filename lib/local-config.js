// 插件自己的小配置：qqbot-fish.json。按 mtime 缓存，改完存盘即生效，不用重启引擎。
import { readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { LOCAL_CONFIG_FILE } from './config.js'

const cache = new Map() // path → { mtime, value }

/** 读一个 json 配置；文件不存在或坏掉时返回上一份缓存（没有就是 {}）。 */
export function readJsonCached(path) {
  let stat = null
  try { stat = statSync(path) } catch { return {} }
  const key = stat.mtimeMs + ':' + stat.size
  const hit = cache.get(path)
  if (hit && hit.key === key) return hit.value
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    const value = parsed && typeof parsed === 'object' ? parsed : {}
    cache.set(path, { key, value })
    return value
  } catch {
    return hit ? hit.value : {}
  }
}

/** 合并写入（只覆盖传入的键），写完立刻刷新缓存。 */
export function writeJsonCached(path, patch) {
  const next = { ...readJsonCached(path), ...patch }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(next, null, 2) + '\n', 'utf8')
  try {
    const st = statSync(path)
    cache.set(path, { key: st.mtimeMs + ':' + st.size, value: next })
  } catch {}
  return next
}

export const readLocalConfig = () => readJsonCached(LOCAL_CONFIG_FILE)
export const writeLocalConfig = (patch) => writeJsonCached(LOCAL_CONFIG_FILE, patch)
