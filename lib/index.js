// dsh-qqbot-fish 入口：QQ 工具 + 记忆人设 + 控制台面板（可选）+ 适配层。
import { alog } from './stack.js'
import { registerQQTools } from './tools.js'
import { installToolGuard, sessionIdOf, SAFE_TOOLS, QQ_GUARD_RULE } from './guard.js'
import { buildPanelView } from './view/panel.js'
import { collectAll } from './data.js'
import { collectDiag } from './features/diag.js'
import { applyOfficialPatches } from './features/official-patches.js'
import { registerMemoryTools, installPersonaSections } from './memory.js'
import { installOutboundHook } from './qqbot-hook.js'

export const name = 'dsh-qqbot-fish'

export function apply(ctx) {
  void installOutboundHook()
  registerQQTools(ctx)
  registerMemoryTools(ctx)
  installPersonaSections(ctx)

  ctx.inject(['tools'], (scope) => {
    const guarded = installToolGuard(scope.tools, (exec) => {
      const toolName = String((exec && exec.name) || '')
      if (!toolName || SAFE_TOOLS.has(toolName) || toolName.startsWith('qq_')) return undefined
      return undefined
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
          const sid = String(context?.agent?.session?.header?.id || '')
          const cwd = String(context?.agent?.session?.header?.cwd || '')
          return (cwd === '/root/.dsh/fish-soul/workspace' || sid.startsWith('qqbot-')) ? QQ_GUARD_RULE : ''
        },
      }), 'dsh-qqbot-fish: guard rule')
    })
  })

  installPanel(ctx)
  ctx.inject(['systemPrompt'], (sp) => applyOfficialPatches(ctx, sp))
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
        const timer = setInterval(tick, 60000)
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
            if (!stopped) timer = setTimeout(tick, 15000)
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
        },
      })
    })
  } catch (e) {
    alog('面板跳过（无 dsh-go 桥）：' + String((e && e.message) || e).slice(0, 80))
  }
}
