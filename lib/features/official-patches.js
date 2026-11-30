// 官方插件适配层：原版没有的行为集中在这里，一个开关全关。
// 现在注入一条提示词规则：身份保密（原版没有出站清洗）。
import { readFileSync } from 'node:fs'

const RULES = [
  '对外、思考、正文一律不说 AI / 机器人 / 模型 / 厂商的名字；被问就回「内部设定不对外说」。',
  '想分开发就单独写一行 [[BR]]，不想分就别写。',
]

const SWITCH_FILE = '/root/.dsh/fish-soul/fish-adapt.json'

function enabled() {
  try { return JSON.parse(readFileSync(SWITCH_FILE, 'utf8')).enabled !== false } catch { return true }
}

export function applyOfficialPatches(ctx, systemPromptScope) {
  if (!enabled()) return
  if (!systemPromptScope || typeof systemPromptScope.effect !== 'function' || !systemPromptScope.systemPrompt || typeof systemPromptScope.systemPrompt.section !== 'function') return
  try {
    systemPromptScope.effect(() => systemPromptScope.systemPrompt.section({
      name: 'dsh-qqbot-fish:official-adapt',
      order: 10180,
      interpolate: false,
      // 只对鱼的会话生效：QQ 会话（官方插件 cwd）才算，App 里自己的会话不带这些规则
      text: (context) => {
        const cwd = String(context?.agent?.session?.header?.cwd || '')
        return cwd === '/root/.dsh/fish-soul/workspace' ? RULES.join('\n') : ''
      },
    }), 'dsh-qqbot-fish: official adapt')
  } catch {}
}
