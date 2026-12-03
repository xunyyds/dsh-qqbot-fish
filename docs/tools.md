# 工具汇总

插件向 DSH 注册的工具如下。除特别说明外，工具只在 QQ 会话（群聊 / 私聊）里可用。

| 工具 | 说明 | 权限 |
| --- | --- | --- |
| `qq_send_message` | 发 markdown 文本；`target` 写 `group:<群OpenID>` 或 `private:<用户OpenID>`，可选 `msgId` 走被动回复 | 管理员 |
| `qq_send_image` | 上传并发送本地图片，单次 ≤ 5MB | 管理员 |
| `qq_upload_file` | 上传并发送本地文件，单次 ≤ 5MB | 管理员 |
| `qq_recall` | 撤回机器人自己发的消息 | 管理员 |
| `qq_member_info` | 查群成员昵称与群角色 | 所有人 |
| `qq_chat_log` | 翻当前会话最近的聊天记录 | 所有人 |
| `qq_group_list` | 列出本机有会话记录的群 | 所有人 |
| `qq_group_history` | 翻某个群的最近聊天记录 | 所有人 |
| `remember` | 写入长期记忆；可带 `dueInMinutes` 同时排一条提醒 | 所有人 |
| `recall` | 按对话内容检索自己的长期记忆 | 所有人 |
| `forget` | 删除自己的一条长期记忆 | 所有人 |
| `qq_backup` | 备份记忆库与角色卡，保留最近 N 份 | 管理员 |
| `qq_remind` | 给当前说话人设一条到点提醒 | 所有人 |
| `qq_reminders` | 列出当前说话人还没到点的提醒 | 所有人 |
| `qq_cancel_reminder` | 取消当前说话人的一条提醒 | 所有人 |

官方 bot 只认 OpenID，不认 QQ 号；要传 QQ 号时先写 `$FISH_DATA_DIR/qq-to-openid.json`
的映射。图片和文件走单次直传，超过 5MB 会直接报超限，不分片上传。
