import { DSH_TOOLS_PATHS } from './config.js'

const SPECS = ['@deepseek-ai/dsh-tools', ...DSH_TOOLS_PATHS]

let cached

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
