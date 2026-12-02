# dsh-qqbot-fish

在 DSH 里补齐官方 QQ 机器人插件的用法。消息收发仍由
[@tencent-connect/dsh-qqbot](https://github.com/tencent-connect/dsh-qqbot) 与
SDK [qqbot-nodejs](https://github.com/tencent-connect/qqbot-nodejs) 负责，
本插件不改它们的源码，只注册工具、系统提示词段和面板，并在运行时包装 SDK 的
发送方法。

## 要求

| 项 | 说明 |
| --- | --- |
| Node | ≥ 22.5（`node:sqlite`） |
| 官方插件 | 已装 `@tencent-connect/dsh-qqbot`，`cordis.patch.yml` 的 `- id: im-qqbot` 段里有 `appId` / `appSecret` |
| `zstdcat` | 读会话日志用；没有它 `qq_chat_log`、`qq_group_list`、`qq_group_history` 返回空 |
| dsh-go | 面板与状态条只在本机引擎里有；其它宿主只有工具 |

## 安装

```sh
git clone https://github.com/xunyyds/dsh-qqbot-fish.git
dsh plugin --profile web add ./dsh-qqbot-fish
```

`dsh plugin add` 装的是指向仓库的符号链接，仓库目录不能删。改完 `lib/` 里的代码
在 App「引擎」页重启引擎生效；只改 `package.json` 的清单不用重启。

## 工具

| 工具 | 用途 |
| --- | --- |
| `qq_send_message` | 发 markdown 文本。`target` 写 `group:<群OpenID>` 或 `private:<用户OpenID>`，可选 `msgId` 走被动回复 |
| `qq_send_image` | 上传并发送本地图片，≤ 5MB |
| `qq_upload_file` | 上传并发送本地文件，≤ 5MB |
| `qq_recall` | 撤回机器人自己发的消息；`target` 省略时从当前会话推 |
| `qq_member_info` | 查群成员昵称与群角色 |
| `qq_chat_log` | 翻当前会话最近的聊天记录 |
| `qq_group_list` | 列出本机有会话记录的群 |
| `qq_group_history` | 翻某个群的最近聊天记录 |
| `remember` / `recall` / `forget` | 长期记忆：按 QQ 说话人分开存，只能查改自己的 |
| `qq_backup` | 把记忆库与角色卡快照到 `$FISH_DATA_DIR/backups`，只留最近 N 份 |

官方 bot 只认 OpenID，不认 QQ 号。要传 QQ 号就写
`$FISH_DATA_DIR/qq-to-openid.json` 的映射。

## 面板

输入框上方的「QQ 控制台」状态条，以及对话详情页里的面板。五个页签：

- 概览：绑定状态、账号、群数、记忆条数、待处理项；没配老大时列出最近说话人的 OpenID；
- 群：本机有会话记录的群，带人数；
- 人设：改名字、一句话人设、描述、性格、每轮提醒并直接保存；
- 记忆：人数、条数、最近一条、按人分组的记忆行；
- 诊断：凭据、接口连通性、日志尾部与最近一条错误。

## 指令

`/bot-mode` 切换群聊触发方式，用官方插件同一套指令写法，会出现在 `/bot-help` 里：

| 用法 | 作用 |
| --- | --- |
| `/bot-mode` | 查看当前触发方式 |
| `/bot-mode mention` | 群里只有 @ 机器人才回 |
| `/bot-mode all` | 群里所有消息都回（需要机器人有全量消息权限） |
| `/bot-export` | 导出当前聊天最近的记录为 markdown 文件发回（仅老大） |
| `/bot-memory` | 看当前说话人最近的相关记忆（查别人需要老大） |

当前是「@ 才回」时，指令本身也要 @ 才会被理会。只允许老大执行；还没配老大时任何人都能用，建议先配 `masterOpenid`。
触发方式写在 `qqbot-fish.json` 的 `triggerMode`，存盘立即生效。

整个板块可以拆掉：往 `$FISH_DATA_DIR/fish-commands.json` 写 `{"enabled": false}`，
指令和 `/bot-help` 里的条目一起消失，其它功能不受影响。

## 记忆与人设

- 记忆按人隔离；重要度 ≥3 的不随时间变淡，其余按 30 天半衰，常被想起来的越排越前。
- 私聊里记下的标 `private`，群里召回不带。
- 关系：记住每个人的关系阶段、聊过几次、上次见面的时间，注入提示词——对生人和熟人不用同一套语气。
- 人设卡：character-card v2 的 anchor、描述、性格、场景、示例、每轮提醒，加上扩展里的作息（按当前时段）、看事情的方式、不同心情的说法，都会生效；支持 `{{char}}` / `{{user}}` 宏。
- 世界书：角色卡里的 `character_book` 按最近几句聊天命中关键词，预算 `QQBOT_WORLDBOOK_MAX_CHARS`（默认 1200 字）。
- 每群设定：`qqbot-groups.json` 里按群 OpenID 写这个群的额外提示词（气氛、忌讳），只在这个群注入。
- 去 AI 味：不写 markdown、不自我介绍、不用套话；`QQBOT_ANTI_AI_TONE=0` 可关。

## 门禁

QQ 会话里只听「老大」一个人的。老大的 OpenID 按顺序取第一个命中的：

1. `QQBOT_MASTER_OPENID` 环境变量
2. `$FISH_DATA_DIR/qqbot-fish.json` 的 `masterOpenid`（存盘即生效，不用重启）
3. `soul.db` 里 `person.canonical_id = 'master'` 那行的 `qq_uin`

三个都没有时按「不是老大」处理。自己的 OpenID 不知道就去看面板「概览」——
没配老大时那里会列出群里最近说话人的 OpenID。

非老大能用的只有：QQ 查询类工具、当前会话的聊天记录、自己的记忆、
联网检索。发消息、发文件、撤回、读本机文件、翻别的会话一律拒绝。

## 出站处理

回复发到 QQ 前会经过 `lib/outbound-filter.js` 与 `lib/qqbot-hook.js`：

- 模型写的 `[[BR]]`、`<<BR>>`、`【分条】` 拆成多条消息；
- 整条只有 `[不回]` / `[沉默]` / `[skip]` 就不发；
- 超过 4000 字按空行、换行、句末标点、逗号逐级找断点硬切，纯文本消息按
  2000 字节切，不切碎汉字；
- 被动回复按 `msg_id` 自动递增 `msg_seq`，重试沿用同一个序号——平台对
  「`msg_id` + `msg_seq`」去重，所以重试不会把同一条消息发两遍；
- 429、5xx、超频（22009）、富媒体拉取失败（304082 / 304083）按指数退避重试，
  有 `Retry-After` 就按它等；401 会换一次 token 再试。

模型名、厂商名这类「不该自曝」的话不在出站做替换——正则改字会误伤正常内容，
改成系统提示词里的规则，由模型自己判断。

## 配置

全部配置项与默认值在 [`lib/config.js`](lib/config.js)，每项都可用同名环境变量
覆盖；这里只列最常改的三个：

| 变量 | 默认 | 用途 |
| --- | --- | --- |
| `DSH_HOME` | `/root/.dsh` | 主目录，下面所有默认路径的基准 |
| `QQBOT_MASTER_OPENID` | 空 | 老大 OpenID，见「门禁」 |
| `QQBOT_MAX_MESSAGE_LEN` | `4000` | 单条 markdown 字数上限，超了自动切 |

数据文件都在 `$FISH_DATA_DIR`（默认 `$DSH_HOME/fish-soul`）：

| 文件 | 作用 |
| --- | --- |
| `persona.json` | character-card v2 角色卡，人设注入 QQ 会话；面板可直接改，写前留 `.bak` |
| `soul.db` | 记忆库（SQLite），记忆工具读写；由 dsh-fish-soul 创建，本插件不建库 |
| `qqbot-fish.json` | 本插件配置：`masterOpenid`、`triggerMode` |
| `fish-commands.json` | 指令板块开关，`{"enabled": false}` 停用 |

## 平台限制

会直接导致「发不出去」的几条，细节见[官方文档](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)：

- 群聊默认要 @ 机器人才会收到事件；主动推送自 2025-04-21 起停用，
  发消息必须带 `msg_id` 走被动回复；
- 被动回复有时效与次数上限：单聊约 60 分钟、4~5 次；群聊 5~60 分钟（官方不同
  页面写法不一致）、每条消息最多 5 次，机器人为群主/管理员时 50 次；
- 正文超长报 `40054007`，纯文本 `content` 约 2000 字节；
- 群信息接口要白名单权限，没开时面板只能显示「群 xxxxxx」；
- 消息里带 URL 要先在 q.qq.com 后台配白名单。

## 开发

ESM、无构建步骤、无运行时依赖，目录见 `lib/`（`config.js` 配置、`official-api.js`
官方 REST 客户端、`tools.js` 工具、`soul.js` 记忆与角色卡、`guard.js` 门禁、
`outbound-filter.js` 与 `qqbot-hook.js` 出站、`data.js` 与 `view/` 面板）。

```sh
npm test          # node --test "test/*.test.js"
npm run check     # node --check lib/index.js
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load   # 面板视图自查
```

## 更多说明

完整环境变量表、错误码表、常见问题与目录结构见
[使用与排障说明](docs/dsh-qqbot-fish-guide.docx)。更新日志见 [CHANGELOG.md](CHANGELOG.md)，
参考的项目见 [NOTICE.md](NOTICE.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。角色卡与记忆库格式来自
[dsh-fish-soul](https://github.com/Britneycode/dsh-fish-soul)（MIT），
详见 [NOTICE.md](NOTICE.md)。
