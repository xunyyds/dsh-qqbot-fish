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
import { writePersona } from './soul.js'
import { PANEL_REFRESH_MS, STRIP_REFRESH_MS } from './config.js'

export const name = 'dsh-qqbot-fish'

export function apply(ctx) {
  // 先装出站钩子，再装指令板块：指令板块要包在出站钩子外面
  void installOutboundHook().then(() => installCommands())
  registerQQTools(ctx)
  registerMemoryTools(ctx)
  installPersonaSections(ctx)
  installSpeakerSection(ctx)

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
          const exec = { agent: { session: { header: context?.agent?.session?.header } } }
          return isQQSession(exec) ? QQ_GUARD_RULE : ''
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
        },
      })
    })
  } catch (e) {
    alog('面板跳过（无 dsh-go 桥）：' + String((e && e.message) || e).slice(0, 80))
  }
}
