import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SDK_PATHS, PROFILE_DIR } from './config.js'
import { alog } from './stack.js'

let cache = null

function readVersion(file) {
  try { return String(JSON.parse(readFileSync(file, 'utf8')).version || '') } catch { return '' }
}

export function dshVersion() {
  const fromEnv = String(process.env.DSH_VERSION || '').trim()
  if (fromEnv) return fromEnv
  return readVersion('/opt/dsh/package.json') || readVersion(join(PROFILE_DIR, 'package.json'))
}

export function pluginVersion() {
  return readVersion(new URL('../package.json', import.meta.url).pathname)
}

async function loadSDK() {
  for (const p of SDK_PATHS) {
    try {
      const m = await import(p)
      if (m && m.QQBot) return { QQBot: m.QQBot, path: p, mod: m }
    } catch {}
  }
  return null
}

export async function detectFeatures(ctx, opts) {
  const o = opts || {}
  const probe = o.probe || {}
  const warnings = []

  const guard = probe.guard !== undefined
    ? !!probe.guard
    : !!(ctx && ctx.tools && typeof ctx.tools.guard === 'function')
  if (!guard) warnings.push('宿主没开放 tools.guard：门禁退化成系统提示词规则，防护强度下降')

  let sdk = null
  let sdkFound = false
  let sdkPath = ''
  if (probe.sdk !== undefined) {
    sdkFound = !!probe.sdk
    sdkPath = probe.sdk ? '(注入)' : ''
  } else {
    sdk = await loadSDK()
    sdkFound = !!sdk
    sdkPath = sdk ? sdk.path : ''
  }
  if (!sdkFound) warnings.push('没找到官方 QQ 插件（@tencent-connect/dsh-qqbot）：发消息、指令、入站处理都会失效')

  const proto = sdk && sdk.QQBot && sdk.QQBot.prototype
  const sendMarkdown = probe.sdk !== undefined
    ? !!probe.sdk
    : !!(proto && typeof proto.sendMarkdown === 'function')
  const inbound = probe.sdk !== undefined
    ? !!probe.sdk
    : !!(proto && typeof proto.handleInboundMessage === 'function')
  if (sdkFound && !sendMarkdown) warnings.push('SDK 没有 sendMarkdown：分条与长度切分不生效')
  if (sdkFound && !inbound) warnings.push('SDK 没有 handleInboundMessage：指令与入站处理不生效')

  const dshGo = probe.dshGo !== undefined ? !!probe.dshGo : !!(ctx && ctx.dshGo)
  if (!dshGo) warnings.push('没有 dsh-go 桥：面板与状态条不显示，工具照常可用')

  let dshTools = false
  if (probe.defineTool !== undefined) dshTools = !!probe.defineTool
  else {
    try {
      const { loadDefineTool } = await import('./dsh-tools.js')
      dshTools = !!(await loadDefineTool())
    } catch { dshTools = false }
  }
  if (!dshTools) warnings.push('拿不到 defineTool：工具按裸定义注册，部分宿主会拒绝')

  return {
    guard, sendMarkdown, inbound, dshGo, dshTools,
    sdkPath, sdkFound,
    dshVersion: dshVersion(),
    pluginVersion: pluginVersion(),
    warnings,
  }
}

export async function detectCached(ctx, opts) {
  const now = Date.now()
  if (cache && now - cache.at < 30_000) return cache.value
  if (cache && cache.pending) return cache.pending
  const p = detectFeatures(ctx, opts)
  cache = { at: now, value: null, pending: p }
  try {
    const value = await p
    cache = { at: Date.now(), value, pending: null }
    return value
  } catch (e) {
    cache = { at: Date.now(), value: null, pending: null }
    alog('能力探测失败：' + String((e && e.message) || e).slice(0, 80))
    return null
  }
}

export function compatRows(state) {
  const s = state || {}
  const row = (title, ok, missing) => ({
    title,
    subtitle: ok ? '可用' : missing,
    tone: ok ? 'good' : 'warn',
  })
  return [
    row('工具门禁', s.guard, '缺失 → 退化成提示词规则，群友可能越权'),
    row('官方 QQ 插件', s.sdkFound, '缺失 → 发消息与指令不可用，先装 @tencent-connect/dsh-qqbot'),
    row('消息切分', s.sendMarkdown, '缺失 → 长回复不会自动分条'),
    row('入站钩子', s.inbound, '缺失 → /bot-* 指令与收图收语音不可用'),
    row('dsh-go 面板', s.dshGo, '缺失 → 无面板与状态条，工具照常'),
    row('工具定义器', s.dshTools, '缺失 → 工具按裸定义注册'),
  ]
}

export function assertUsable(feature) {
  const ok = !!feature
  return { ok, why: ok ? '' : '宿主没有提供这项能力，已降级运行' }
}

export function resetFeatureCache() {
  cache = null
}
