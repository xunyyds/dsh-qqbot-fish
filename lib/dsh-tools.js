// defineTool 加载器：宿主内置包优先，找不到再退绝对路径；都没有时回退裸注册。
import { DSH_TOOLS_PATHS } from './config.js'

const SPECS = ['@deepseek-ai/dsh-tools', ...DSH_TOOLS_PATHS]

let cached // undefined=没查过，null=全失败

export async function loadDefineTool() {
  if (cached !== undefined) return cached
  for (const spec of SPECS) {
    try {
      const m = await import(spec)
      if (m && typeof m.defineTool === 'function') { cached = m.defineTool; return cached }
    } catch {}
  }
  cached = null
  return null
}
