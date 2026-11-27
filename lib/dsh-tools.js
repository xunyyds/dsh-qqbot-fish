// defineTool 加载器：宿主内置包优先，找不到再退绝对路径；都没有时回退裸注册。
const SPECS = [
  '@deepseek-ai/dsh-tools',
  '/opt/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js',
  '/opt/dsh/node_modules/@deepseek-ai/dsh-tools/dist/index.js',
]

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

/** defineTool 可用就包一层，不可用就原样返回（宿主 tools.register 自己校验）。 */
export function makeTool(def, defineTool) {
  return defineTool ? defineTool(def) : def
}
