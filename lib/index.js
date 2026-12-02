// dsh-qqbot-fish 入口：QQ 工具 + 记忆人设 + 控制台面板（可选）+ 适配层。
import { alog } from './stack.js'
import { registerQQTools } from './tools.js'
import { installToolGuard, toolVerdict, isQQSession, isMasterTurn, QQ_GUARD_RULE } from './guard.js'
import { buildPanelView } from './view/panel.js'
import { collectAll } from './data.js'
import { collectDiag } from './features/diag.js'
import { applyOfficialPatches } from './features/official-patches.js'
import { registerMemoryTools, installPersonaSections, installSpeakerSection } from './memory.js'
import { installOutboundHook } from './qqbot-hook.js'
import { installCommands } from './features/commands.js'
import { registerReminderTools } from './reminder-tools.js'
import { startReminderRunner } from './reminders-runner.js'
import { detectFeatures } from './compat.js'
import { writePersona } from './soul.js'
import { PANEL_REFRESH_MS, STRIP_REFRESH_MS, applySettings, PROFILE_DIR, DSH_HOME } from './config.js'
import { join } from 'node:path'

export const name = 'dsh-qqbot-fish'

/**
 * 电脑端（DSH web / 桌面）的原生设置页是**从插件 Config 自动派生**的：
 * 字段用 .volatile() 标记后，Settings 会按 schema 生成表单、把值写进当前 profile，
 * 插件在 apply 里直接拿到新值。不需要写任何前端代码。
 *
 * 拿不到 schemastery（比如手机端 profile 没装）时就不声明 Config ——
 * 宿主对 Config 缺省是安全的（`if (!runtime.Config) return config`），
 * 插件继续走环境变量 + qqbot-fish.json 那条老路，功能不受影响。
 */
async function loadSchema() {
  // 插件装进 profile 时是个符号链接，Node 按真实路径（仓库目录）解析裸包名，
  // 找不到 profile 里的 schemastery，所以再试几次绝对路径。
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
      const m = await import(p)
      const S = (m && (m.default || m.Schema))
      if (S && typeof S.object === 'function') return S
    } catch {}
  }
  return null
}

const Schema = await loadSchema()

/** 设置页展示的字段；顺序就是表单里的顺序。 */
export const Config = Schema ? Schema.object({
  masterOpenid: Schema.string()
    .description('老大的 OpenID（32 位十六进制）。配好后只有这个人能让我动 QQ 账号')
    .volatile(),
  activeSend: Schema.boolean().default(true)
    .description('允许主动发消息（提醒到点就靠它发出去）')
    .volatile(),
  antiAiTone: Schema.boolean().default(true)
    .description('去 AI 味：不写 markdown、不自我介绍、不用套话')
    .volatile(),
  maxMessageLen: Schema.number().default(4000)
    .description('单条回复的字数上限，超了自动分条')
    .volatile(),
  maxUploadBytes: Schema.number().default(5 * 1024 * 1024)
    .description('单次直传的文件上限（字节），超过会直接报超限')
    .volatile(),
  reminderTickMs: Schema.number().default(30000)
    .description('提醒调度轮询间隔（毫秒），最小 5000')
    .volatile(),
  worldbookMaxChars: Schema.number().default(1200)
    .description('世界书注入的字数预算')
    .volatile(),
  inboundMedia: Schema.boolean().default(true)
    .description('把群里发来的图片、语音存到本地，供后续读取')
    .volatile(),
  vecEnabled: Schema.boolean().default(false)
    .description('启用向量召回（需要先填下面的服务地址与模型）')
    .volatile(),
  vecProvider: Schema.string().default('')
    .description('embedding 服务地址（OpenAI 兼容的 /embeddings 端点），留空则关闭')
    .volatile(),
  vecModel: Schema.string().default('')
    .description('embedding 模型名')
    .volatile(),
}) : undefined

/** 进程内只留一份 compat 结果，面板与诊断共用。 */
let compatState = null

export function compatSnapshot() {
  return compatState
}

export function apply(ctx, config) {
  // 设置页写进来的值先落地，后面所有模块读到的就是新值
  try {
    const changed = applySettings(config)
    if (changed.length) alog('设置页已应用：' + changed.join('、'))
  } catch (e) {
    alog('应用设置失败：' + String((e && e.message) || e).slice(0, 80))
  }

  // 先装出站钩子，再装指令板块：指令板块要包在出站钩子外面
  void installOutboundHook().then(() => installCommands())
  registerQQTools(ctx)
  registerMemoryTools(ctx)
  registerReminderTools(ctx)
  installPersonaSections(ctx)
  installSpeakerSection(ctx)

  // 到期提醒的调度器：引擎起来就开始轮询，主动发出去
  try {
    const stop = startReminderRunner()
    if (typeof ctx.effect === 'function') ctx.effect(() => stop, 'dsh-qqbot-fish: reminders')
    else if (typeof ctx.on === 'function') ctx.on('dispose', stop)
  } catch (e) {
    alog('提醒调度器没起来：' + String((e && e.message) || e).slice(0, 80))
  }

  // 能力探测：缺什么降级什么，结果给诊断页用
  void detectFeatures(ctx).then((s) => {
    compatState = s
    if (s && s.warnings && s.warnings.length) alog('能力探测：' + s.warnings.join('；'))
  }).catch(() => {})

  // 入站媒体：群里的图片 / 语音落地，供后续轮次读取（异步装，装不上就算了）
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
}

/**
 * 面板「保存人设」的落点：把表单字段写回角色卡，返回 toast + 整页刷新。
 * 表单键可能是裸字段名，也可能是 bind 路径（data.persona.edit.name），两种都认。
 */
export function savePersonaFromForm(value) {
  const pick = (key) => {
    if (value[key] !== undefined) return value[key]
    for (const [k, v] of Object.entries(value)) if (k.endsWith('.' + key)) return v
    return undefined
  }
  const name = String(pick('name') ?? '').trim()
  if (!name) return { toast: '名字不能为空' }
  try {
    const p = writePersona({
      name,
      anchor: pick('anchor'),
      description: pick('description'),
      personality: pick('personality'),
      post_history_instructions: pick('post_history_instructions'),
    })
    return { refresh: true, toast: '人设已保存：' + String((p && p.name) || name).slice(0, 20) }
  } catch (e) {
    return { toast: '保存失败：' + String((e && e.message) || e).slice(0, 20) }
  }
}

// dsh-go 桥接只在手机 App 宿主存在；按规范写 ['dshGo']，宿主不支持时本条注入不会执行。
function installPanel(ctx) {
  try {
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
          openSetup: () => ({ toast: 'App 设置 › 插件 › QQ 机器人：填 AppID 和密钥，配好回来点刷新' }),
          refresh: () => ({ refresh: true }),
          refreshPersona: () => ({ refresh: true }),
          refreshMemory: () => ({ refresh: true }),
          refreshGrants: () => ({ refresh: true }),
          // 面板表单 submit: 'savePersona' 的落点：字段写回 character-card v2，再整页刷新
          savePersona: (scope, event) => savePersonaFromForm((event && event.value) || {}),
          // 生成脱敏报障包，把路径直接告诉用户，方便贴到 issue 里
          buildDiagReport: async () => {
            try {
              const m = await import('./features/diag-report.js')
              const r = await m.buildReport()
              return { toast: r && r.file ? '报障包已生成：' + r.file : '报障包生成失败', refresh: true }
            } catch (e) {
              return { toast: '报障包生成失败：' + String((e && e.message) || e).slice(0, 30) }
            }
          },
          // 取消一条提醒（面板只能从列表里点，所以按 id 走）
          cancelReminder: async (scope, event) => {
            try {
              const m = await import('./reminders.js')
              const v = (event && event.value) || {}
              const id = Number(v.id || (v.data && v.data.id) || 0)
              if (!Number.isInteger(id) || id <= 0) return { toast: '没拿到要取消的提醒编号' }
              // 面板是老大在操作，允许取消任何人的
              return { toast: m.cancelReminder(id, '', true), refresh: true }
            } catch (e) {
              return { toast: '取消失败：' + String((e && e.message) || e).slice(0, 30) }
            }
          },
          exportMemory: async (scope, event) => {
            try {
              const m = await import('./memory-admin.js')
              const owner = String(((event && event.value) || {}).owner || 'user:master')
              const r = await m.exportMemory(owner)
              return { toast: r ? `已导出 ${r.count} 条到 ${r.file}` : '没有可导出的记忆' }
            } catch { return { toast: '导出失败（记忆库不可读）' } }
          },
          // 清空是不可逆的软删，必须再过一次确认；confirm 回调只带 { confirmed: true }
          purgeMemory: async (scope, event) => {
            try {
              const v = (event && event.value) || {}
              if (!v.confirmed) return { toast: '清空需要再点一次确认' }
              const m = await import('./memory-admin.js')
              const owner = String(v.owner || 'user:master')
              const r = await m.purgeMemory(owner)
              return { toast: `已归档 ${r.archived} 条记忆`, refresh: true }
            } catch { return { toast: '清空失败（记忆库不可写）' } }
          },
        },
      })
    })
  } catch (e) {
    alog('面板跳过（无 dsh-go 桥）：' + String((e && e.message) || e).slice(0, 80))
  }
}
