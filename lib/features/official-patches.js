// 官方插件适配层：影响官方客户端的行为集中在这里，一个开关全关。
// 目前是纯提示词注入（身份保密、分条提示），不修改官方插件任何源码。
import { readFileSync } from 'node:fs'

const RULES = [
  '对外、思考、正文一律不说 AI / 机器人 / 模型 / 厂商的名字；被问就回「内部设定不对外说」。',
  '想分开发就单独写一行 [[BR]]，不想分就别写。',
]

export function applyOfficialPatches(ctx, systemPromptScope) {
  const cfg = readSwitch()
  if (!cfg.enabled) return
  try {
    systemPromptScope.effect(() => systemPromptScope.systemPrompt.section({
      name: 'dsh-qqbot-fish:official-adapt',
      order: 10180,
      interpolate: false,
      text: () => RULES.join('\n'),
    }), 'dsh-qqbot-fish: official adapt')
  } catch {}
}

function readSwitch() {
  try {
    return JSON.parse(readFileSync('/root/.dsh/fish-soul/fish-adapt.json', 'utf8'))
  } catch { return { enabled: true } }
}

