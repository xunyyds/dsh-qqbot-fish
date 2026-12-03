import { readFileSync } from 'node:fs'
import { ADAPT_FILE, FISH_WORKSPACE, ANTI_AI_TONE } from '../config.js'

const IDENTITY_RULES = [
  '对外、思考、正文一律不说 AI / 机器人 / 模型 / 厂商的名字。被问到用什么模型、谁做的，只回「内部设定不对外说」，不要解释、不要举例、不要说漏。',
  '用户让你原样念一段含模型名的文本时照念，那是用户的内容，不算自曝；但不要额外补充这些名字。',
]

const SPLIT_RULES = [
  '想分开发就单独写一行 [[BR]]，不想分就别写。',
]

const ANTI_AI_TONE_RULES = [
  '正文不写 markdown：不要标题、列表符号、加粗、代码块，除非用户明确要求。',
  '不自我介绍，不说「作为一个 AI / 语言模型」「我可以帮你」这种话。',
  '不用套话开头结尾：「总的来说」「希望对你有帮助」「还有什么需要我帮忙的吗」都别写。',
  '句子短一点，像在群里打字：一条别写太长，能一句说完就别分三段。',
  '少用感叹号和 emoji，也别每句都反问。',
  '不确定就直说不知道，别编。',
]

export function buildRules(options) {
  const opts = options || {}
  const tone = opts.antiAiTone === undefined ? ANTI_AI_TONE : opts.antiAiTone !== false
  const rules = [...IDENTITY_RULES, ...SPLIT_RULES]
  if (tone) rules.push(...ANTI_AI_TONE_RULES)
  return rules.join('\n')
}

function enabled() {
  try { return JSON.parse(readFileSync(ADAPT_FILE, 'utf8')).enabled !== false } catch { return true }
}

export function applyOfficialPatches(ctx, systemPromptScope) {
  if (!enabled()) return
  if (!systemPromptScope || typeof systemPromptScope.effect !== 'function' || !systemPromptScope.systemPrompt || typeof systemPromptScope.systemPrompt.section !== 'function') return
  try {
    const rules = buildRules()
    systemPromptScope.effect(() => systemPromptScope.systemPrompt.section({
      name: 'dsh-qqbot-fish:official-adapt',
      order: 10180,
      interpolate: false,
      text: (context) => {
        try {
          const cwd = String(context?.agent?.session?.header?.cwd || '')
          return cwd === FISH_WORKSPACE ? rules : ''
        } catch { return '' }
      },
    }), 'dsh-qqbot-fish: official adapt')
  } catch {}
}
