import { alog } from './stack.js'
import * as copy from './copy.js'
import { MASTER_OWNER } from './constants.js'
import { registerQQTools } from './tools.js'
import { installToolGuard, toolVerdict, isQQSession, isMasterTurn, QQ_GUARD_RULE } from './guard.js'
import { buildPanelView } from './view/panel.js'
import { collectAll } from './data.js'
import { collectDiag } from './features/diag.js'
import { applyOfficialPatches } from './features/official-patches.js'
import { registerMemoryTools, installPersonaSections, installSpeakerSection } from './memory.js'
import { installOutboundHook } from './qqbot-hook.js'
import { installCommands } from './features/commands.js'
import { installSessionGuard } from './session-guard.js'
import { registerReminderTools } from './reminder-tools.js'
import { startReminderRunner } from './reminders-runner.js'
import { detectFeatures } from './compat.js'
import { writePersona } from './soul.js'
import {
  PANEL_REFRESH_MS, STRIP_REFRESH_MS, applySettings, PROFILE_DIR, DSH_HOME,
  MAX_MESSAGE_LEN, MAX_UPLOAD_BYTES, REMINDER_TICK_MS, WORLDBOOK_MAX_CHARS,
  ACTIVE_SEND_ENABLED, ANTI_AI_TONE, INBOUND_MEDIA_ENABLED, VEC_ENABLED,
} from './config.js'
import { initWorkspace, pickWorkspaceDir, saveWorkspaceInput, setPickerAvailable } from './workspace.js'
import { installSessionTitle } from './session-title.js'
import { installSessionArchive } from './session-archive.js'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'dsh-qqbot-fish'

async function loadSchema() {
  const cands = [
    '@deepseek-ai/schemastery',
    '@deepseek-ai/cordis',
    join(PROFILE_DIR, 'node_modules/@deepseek-ai/schemastery/lib/index.mjs'),
    join(PROFILE_DIR, 'node_modules/@deepseek-ai/cordis/lib/index.js'),
    join(DSH_HOME, 'profiles', 'desktop', 'node_modules/@deepseek-ai/schemastery/lib/index.mjs'),
    '/opt/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs',
    '/opt/dsh/node_modules/@deepseek-ai/cordis/lib/index.js',
  ]
  for (const p of cands) {
    try {
      const m = await import(p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) ? pathToFileURL(p).href : p)
      const S = (m && (m.default || m.Schema))
      if (S && typeof S.object === 'function') return S
    } catch {}
  }
  return null
}

const Schema = await loadSchema()

export const Config = Schema ? Schema.object({
  masterOpenid: Schema.string()
    .description('32 位十六进制的 OpenID，只有这个人能操作 QQ 账号')
    .volatile(),
  activeSend: Schema.boolean().default(ACTIVE_SEND_ENABLED)
    .description('允许主动发消息，提醒依赖它')
    .volatile(),
  antiAiTone: Schema.boolean().default(ANTI_AI_TONE)
    .description('去 AI 味：不写 markdown、不自我介绍、不用套话')
    .volatile(),
  maxMessageLen: Schema.number().default(MAX_MESSAGE_LEN)
    .description('单条回复的字数上限，超了自动分条')
    .volatile(),
  maxUploadBytes: Schema.number().default(MAX_UPLOAD_BYTES)
    .description('单次直传上限，单位字节')
    .volatile(),
  reminderTickMs: Schema.number().default(REMINDER_TICK_MS)
    .description('提醒轮询间隔，最小 5000 毫秒')
    .volatile(),
  worldbookMaxChars: Schema.number().default(WORLDBOOK_MAX_CHARS)
    .description('世界书注入的字数预算')
    .volatile(),
  inboundMedia: Schema.boolean().default(INBOUND_MEDIA_ENABLED)
    .description('保存群里的图片和语音到本地')
    .volatile(),
  vecEnabled: Schema.boolean().default(VEC_ENABLED)
    .description('启用向量召回')
    .volatile(),
  vecProvider: Schema.string().default('')
    .description('OpenAI 兼容的 /embeddings 地址，留空关闭')
    .volatile(),
  vecModel: Schema.string().default('')
    .description('embedding 模型名')
    .volatile(),
  workspace: Schema.string().default('')
    .description('鱼的工作区目录，留空用默认（~/.dsh/插件名/workspace）')
    .volatile(),
}) : undefined

let compatState = null

export function compatSnapshot() {
  return compatState
}

export function apply(ctx, config) {
  try {
    initWorkspace()
    const changed = applySettings(config)
    if (changed.length) alog('设置页已应用：' + changed.join('、'))
  } catch (e) {
    alog('应用设置失败：' + String((e && e.message) || e).slice(0, 80))
  }

  void installOutboundHook().then(() => installCommands())
  void installSessionGuard()
  registerQQTools(ctx)
  registerMemoryTools(ctx)
  registerReminderTools(ctx)
  installPersonaSections(ctx)
  installSpeakerSection(ctx)

  try {
    const stop = startReminderRunner()
    if (typeof ctx.effect === 'function') ctx.effect(() => stop, 'dsh-qqbot-fish: reminders')
    else if (typeof ctx.on === 'function') ctx.on('dispose', stop)
  } catch (e) {
    alog('提醒调度器没起来：' + String((e && e.message) || e).slice(0, 80))
  }

  void detectFeatures(ctx).then((s) => {
    compatState = s
    if (s && s.warnings && s.warnings.length) alog('能力探测：' + s.warnings.join('；'))
  }).catch(() => {})

  void (async () => {
    try {
      const m = await import('./inbound-media.js')
      const stop = await m.installInboundMedia()
      if (typeof ctx.effect === 'function' && typeof stop === 'function') ctx.effect(() => stop, 'dsh-qqbot-fish: inbound media')
    } catch (e) {
      alog('入站媒体没装上：' + String((e && e.message) || e).slice(0, 80))
    }
  })()

  ctx.inject(['tools'], (scope) => {
    const guarded = installToolGuard(scope.tools, (exec) => {
      const toolName = String((exec && exec.name) || '')
      if (!toolName) return undefined
      return toolVerdict(exec, toolName)
    })
    alog(guarded.ok ? '工具守卫已注册' : '工具守卫不可用：' + guarded.why)
    if (guarded.ok) return
    ctx.inject(['systemPrompt'], (sp) => {
      if (!sp || typeof sp.effect !== 'function' || !sp.systemPrompt || typeof sp.systemPrompt.section !== 'function') return
      sp.effect(() => sp.systemPrompt.section({
        name: 'dsh-qqbot-fish:guard',
        order: 10190,
        interpolate: false,
        text: (context) => {
          try {
            const exec = { agent: { session: { header: context?.agent?.session?.header } } }
            return isQQSession(exec) ? QQ_GUARD_RULE : ''
          } catch { return '' }
        },
      }), 'dsh-qqbot-fish: guard rule')
    })
  })

  installPanel(ctx)
  ctx.inject(['systemPrompt'], (sp) => applyOfficialPatches(ctx, sp))
  try {
    installSessionTitle(ctx)
    installSessionArchive(ctx)
  } catch (e) {
    alog('会话标题与归档没装上：' + String((e && e.message) || e).slice(0, 80))
  }
}

export function savePersonaFromForm(value) {
  const pick = (key) => {
    if (value[key] !== undefined) return value[key]
    for (const [k, v] of Object.entries(value)) if (k.endsWith('.' + key)) return v
    return undefined
  }
  const name = String(pick('name') ?? '').trim()
  if (!name) return { toast: copy.PANEL_TOAST.personaNameEmpty }
  try {
    const p = writePersona({
      name,
      anchor: pick('anchor'),
      description: pick('description'),
      personality: pick('personality'),
      post_history_instructions: pick('post_history_instructions'),
    })
    return { refresh: true, toast: copy.PANEL_TOAST.personaSaved((p && p.name) || name) }
  } catch (e) {
    return { toast: copy.PANEL_TOAST.personaSaveFailed((e && e.message) || e) }
  }
}

function installPanel(ctx) {
  try {
    try {
      const p = ctx.inject(['directoryPicker'], (c) => {
        setPickerAvailable(!!(c && c.directoryPicker && typeof c.directoryPicker.pick === 'function'))
      })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {}
    ctx.inject(['dshGo'], (c) => {
      if (!c || !c.dshGo) return
      c.dshGo.strip('qq-status', (scope, emit, caps) => {
        const zh = !String(caps.locale || '').startsWith('en')
        const tick = () => emit({ text: zh ? 'QQ 控制台' : 'QQ console', icon: 'qq', tone: 'info' })
        tick()
        const timer = setInterval(tick, STRIP_REFRESH_MS)
        return () => clearInterval(timer)
      })

      c.dshGo.panel('qq', {
        view: (scope, caps) => buildPanelView(caps),
        data: (scope, emit) => {
          let stopped = false
          let timer = null
          const tick = async () => {
            if (stopped) return
            try {
              const data = await collectAll()
              try { data.diag = await collectDiag() } catch {}
              if (!stopped) emit(data)
            } catch {}
            if (!stopped) timer = setTimeout(tick, PANEL_REFRESH_MS)
          }
          tick()
          return () => { stopped = true; if (timer) clearTimeout(timer) }
        },
        actions: {
          openSetup: () => ({ toast: copy.PANEL_TOAST.setupHint }),
          refresh: () => ({ refresh: true }),
          refreshPersona: () => ({ refresh: true }),
          refreshMemory: () => ({ refresh: true }),
          refreshGrants: () => ({ refresh: true }),
          savePersona: (scope, event) => savePersonaFromForm((event && event.value) || {}),
          pickWorkspace: () => {
            try {
              return pickWorkspaceDir(ctx).then((path) => saveWorkspaceInput(path))
            } catch (e) {
              return { toast: copy.PANEL_TOAST.pickerUnavailable, refresh: true }
            }
          },
          saveWorkspace: (scope, event) => saveWorkspaceInput((event && event.value) || {}),
          resetWorkspace: () => saveWorkspaceInput(''),
          buildDiagReport: async () => {
            try {
              const m = await import('./features/diag-report.js')
              const r = await m.buildReport()
              return { toast: r && r.file ? copy.PANEL_TOAST.diagDone(r.file) : '报障包生成失败', refresh: true }
            } catch (e) {
              return { toast: copy.PANEL_TOAST.diagFailed((e && e.message) || e) }
            }
          },
          cancelReminder: async (scope, event) => {
            try {
              const m = await import('./reminders.js')
              const v = (event && event.value) || {}
              const id = Number(v.id || (v.data && v.data.id) || 0)
              if (!Number.isInteger(id) || id <= 0) return { toast: copy.PANEL_TOAST.remindIdMissing }
              return { toast: m.cancelReminder(id, '', true), refresh: true }
            } catch (e) {
              return { toast: copy.PANEL_TOAST.cancelFailed((e && e.message) || e) }
            }
          },
          exportMemory: async (scope, event) => {
            try {
              const m = await import('./memory-admin.js')
              const owner = String(((event && event.value) || {}).owner || MASTER_OWNER)
              const r = await m.exportMemory(owner)
              return { toast: r ? copy.PANEL_TOAST.memoryExported(r.count, r.file) : copy.PANEL_TOAST.memoryNone }
            } catch { return { toast: copy.PANEL_TOAST.memoryExportFailed } }
          },
          purgeMemory: async (scope, event) => {
            try {
              const v = (event && event.value) || {}
              if (!v.confirmed) return { toast: copy.PANEL_TOAST.purgeNeedsConfirm }
              const m = await import('./memory-admin.js')
              const owner = String(v.owner || MASTER_OWNER)
              const r = await m.purgeMemory(owner)
              return { toast: copy.PANEL_TOAST.memoryPurged(r.archived), refresh: true }
            } catch { return { toast: copy.PANEL_TOAST.memoryPurgeFailed } }
          },
        },
      })
    })
  } catch (e) {
    alog('面板跳过（无 dsh-go 桥）：' + String((e && e.message) || e).slice(0, 80))
  }
}
