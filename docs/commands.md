# 指令说明

指令板块用官方插件同一套写法，注册进 `/bot-help`。触发方式写在 `qqbot-fish.json` 的
`triggerMode`；当前是「@ 才回」时，指令本身也要 @ 机器人才会被理会。

| 指令 | 说明 | 权限 |
| --- | --- | --- |
| `/bot-mode` | 查看当前触发方式 | 管理员 |
| `/bot-mode mention` | 群里只有 @ 机器人才回 | 管理员 |
| `/bot-mode all` | 群里所有消息都回，需要机器人有全量消息权限 | 管理员 |
| `/bot-export [条数]` | 导出当前聊天最近的记录为 markdown 文件 | 管理员 |
| `/bot-memory` | 查看自己最近的相关记忆 | 所有人 |
| `/bot-remind <时间> <内容>` | 设一条到点提醒 | 所有人 |
| `/bot-reminders` | 列出自己还没到点的提醒 | 所有人 |
| `/bot-cancel <编号>` | 取消自己的提醒 | 所有人 |
| `/bot-forget <编号>` | 忘掉自己的一条记忆 | 所有人 |
| `/bot-whoami` | 查看自己的身份与 OpenID | 所有人 |
| `/model` | 查看当前模型与可切换模型；带参数时交给官方处理器切换 | 所有人 |

时间写法支持「30分钟后」「2小时」「明天」「明天9点」「周五20:00」「+2h」
「2026-12-05T09:00」，最远 30 天，最近 1 秒。

指令回复里的指令名使用官方可点击标记（`<qqbot-cmd-input .../>`），点一下填进输入框；
宿主不支持时设 `QQBOT_CLICKABLE_COMMANDS=0` 降级成反引号。

停用整个板块：往 `$FISH_DATA_DIR/fish-commands.json` 写 `{"enabled": false}`，
指令与 `/bot-help` 里的条目一起消失。
