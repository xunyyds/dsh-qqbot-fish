// dsh-qqbot-fish 入口：QQ 工具 + 控制台面板 + 官方插件适配层。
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
      // 原版官方插件没有触发者登记，权限交官方自带审批流；这里不拦
      return undefined
    })
    alog(guarded.ok ? '工具守卫已注册' : '工具守卫不可用：' + guarded.why)
    if (guarded.ok) return
    ctx.inject(['systemPrompt'], (sp) => {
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

  ctx.inject(['dshGo'], (c) => {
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
      actions: {},
    })
  })

  ctx.inject(['systemPrompt'], (sp) => applyOfficialPatches(ctx, sp))
}
