// 官方插件适配层：原版没有的行为集中在这里，一个开关全关。
// 现在注入一条提示词规则：身份保密（原版没有出站清洗）。
import { readFileSync } from 'node:fs'
import { ADAPT_FILE, FISH_WORKSPACE } from '../config.js'

const RULES = [
  '对外、思考、正文一律不说 AI / 机器人 / 模型 / 厂商的名字。被问到用什么模型、谁做的，只回「内部设定不对外说」，不要解释、不要举例、不要说漏。',
  '用户让你原样念一段含模型名的文本时照念，那是用户的内容，不算自曝；但不要额外补充这些名字。',
  '想分开发就单独写一行 [[BR]]，不想分就别写。',
]

function enabled() {
  try { return JSON.parse(readFileSync(ADAPT_FILE, 'utf8')).enabled !== false } catch { return true }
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
        return cwd === FISH_WORKSPACE ? RULES.join('\n') : ''
      },
    }), 'dsh-qqbot-fish: official adapt')
  } catch {}
}
