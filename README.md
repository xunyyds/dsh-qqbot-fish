# dsh-qqbot-fish

在 DSH 里接入官方 QQ 机器人的插件：QQ 工具、长期记忆、角色卡人设、
权限门禁和控制台面板，单插件部署，无需额外服务。

[![version](https://img.shields.io/badge/version-v0.3.0-blue)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![platform](https://img.shields.io/badge/platform-Android%20%C2%B7%20Ubuntu%2024.04-lightgrey)](#安装)
[![dsh](https://img.shields.io/badge/DSH-plugin-blueviolet)](https://github.com/xunyyds/dsh-qqbot-fish)

它自己不做 QQ 协议对接，消息收发仍由
[@tencent-connect/dsh-qqbot](https://github.com/tencent-connect/dsh-qqbot)
负责；本插件补上官方插件没有的那部分：能直接调用的 QQ 工具、跨会话记忆、
角色卡人设、只允许指定的人操作 QQ 的门禁，以及手机 App 里的面板。

## 安装

需要：DSH 手机版（dsh-go，面板依赖它的桥接）、已配置好的官方 QQ 机器人
（`cordis.patch.yml` 里有 `appId` / `appSecret`）、Node ≥ 22.5、
系统里有 `zstdcat`（读会话日志用）。

```sh
git clone https://github.com/xunyyds/dsh-qqbot-fish.git
dsh plugin --profile web add ./dsh-qqbot-fish
```

装的是指向仓库的符号链接，所以别删仓库目录。装完在 App 的「引擎」页重启
引擎，输入框上方会出现「QQ 控制台」状态条。

想去群里试：@ 机器人说一句话，它就能用下面的工具回你了。

## 配置

所有配置项集中在 `lib/config.js`，都有默认值，也可以用环境变量覆盖。
默认路径按 DSH 的标准布局（`$DSH_HOME` 默认 `~/.dsh`），装在别处就设
`DSH_HOME` 或对应单项。

### 老大门禁（建议先配）

QQ 工具只给「老大」用，其他人只能查资料和聊记忆。老大的 OpenID 按这个
顺序取，取到第一个为止：

1. 环境变量 `QQBOT_MASTER_OPENID`
2. `~/.dsh/fish-soul/qqbot-fish.json` 里的 `masterOpenid`（改完存盘即生效，不用重启）
3. `soul.db` 里 `person.canonical_id = 'master'` 那一行的 `qq_uin`

不知道自己的 OpenID？不配的时候，面板「概览」会把群里最近说话人的
OpenID 列出来，复制那个填进上面任一位置即可。

```json
{ "masterOpenid": "你在群里的 32 位 OpenID" }
```

### 常用环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_HOME` | `/root/.dsh` | DSH 主目录，下面所有默认路径的基准 |
| `DSH_PROFILE` | `web` | 用哪个 profile，决定凭据文件位置 |
| `FISH_DATA_DIR` | `$DSH_HOME/fish-soul` | 记忆库、角色卡、门禁配置都在这 |
| `QQBOT_MASTER_OPENID` | 空 | 老大的 OpenID（见上） |
| `QQBOT_BASE_URL` | `https://api.bot.qq.com` | 官方 API 地址，海外环境换成 sgroup 域名 |
| `QQBOT_MAX_MESSAGE_LEN` | `4000` | markdown 单条字数上限，超了自动切条 |
| `QQBOT_MAX_TEXT_BYTES` | `2000` | 纯文本消息的字节上限 |
| `QQBOT_MAX_UPLOAD_BYTES` | `5242880` | 单次上传上限，超了直接报错 |
| `QQBOT_IDENTITY_EXTRA` | 空 | 追加要抹掉的模型名，逗号分隔 |
| `QQBOT_SEND_MAX_RETRIES` | `2` | 429/5xx/超频的重试次数 |
| `QQBOT_FISH_LOG` | `$DSH_PROFILE_DIR/logs/qqbot.log` | 插件日志 |

<details>
<summary>全部环境变量</summary>

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_PROFILE_DIR` | `$DSH_HOME/profiles/$DSH_PROFILE` | profile 目录 |
| `DSH_CREDENTIAL_PATHS` | 上面两个 profile 的 `cordis.patch.yml` | 凭据查找顺序，冒号分隔 |
| `DSH_SESSIONS_DIR` | 按 fish workspace 推出 | 会话日志目录 |
| `DSH_QQBOT_PREFS_FILE` | `$DSH_HOME/../.dsh-qqbot/model-prefs.json` | 官方插件的模型偏好文件 |
| `QQBOT_SDK_PATHS` | 裸包名 + profile 内绝对路径 | qqbot-nodejs SDK 查找顺序 |
| `DSH_TOOLS_PATHS` | `/opt/dsh/node_modules/...` | defineTool 的兜底路径 |
| `FISH_SOUL_DB` | `$FISH_DATA_DIR/soul.db` | 记忆库 |
| `FISH_PERSONA_FILE` | `$FISH_DATA_DIR/persona.json` | 角色卡 |
| `FISH_PERSONA_BACKUP` | 角色卡 + `.bak` | 写卡前的备份 |
| `FISH_WORKSPACE` | `$FISH_DATA_DIR/workspace` | QQ 会话的 cwd，用来识别 QQ 会话 |
| `FISH_ADAPT_FILE` | `$FISH_DATA_DIR/fish-adapt.json` | 适配层开关，`enabled:false` 全关 |
| `FISH_OPENID_MAP_FILE` | `$FISH_DATA_DIR/qq-to-openid.json` | QQ 号 → OpenID 映射 |
| `FISH_CHARACTER_ID` | `feiyu` | 记忆库里的角色 id |
| `QQBOT_FISH_CONFIG` | `$FISH_DATA_DIR/qqbot-fish.json` | 插件小配置（目前放 masterOpenid） |
| `QQBOT_FISH_LOG` | 见上 | 插件日志路径 |
| `QQBOT_TOKEN_URL` | `https://api.bot.qq.com/app/getAppAccessToken` | token 签发地址 |
| `QQBOT_GROUP_BASE_URL` | `https://api.sgroup.qq.com` | 群信息接口域名 |
| `QQBOT_TOKEN_TTL_MS` | `5400000` | token 缓存上限（官方给 7200 秒，按 expires_in 取小的） |
| `QQBOT_CREDS_TTL_MS` | `5000` | 凭据文件重读间隔 |
| `QQBOT_MAX_TOOL_TEXT_LEN` | `500` | 工具入参 text 的截断长度 |
| `QQBOT_TOKEN_TIMEOUT_MS` / `QQBOT_API_TIMEOUT_MS` / `QQBOT_GROUP_TIMEOUT_MS` | 5000 / 10000 / 4000 | 请求超时 |
| `QQBOT_SEND_BACKOFF_MS` | `500` | 重试退避基数（有 Retry-After 时听平台的） |
| `QQBOT_SEND_MIN_INTERVAL_MS` | `0` | 两条消息的最小间隔，0 关闭 |
| `QQBOT_SPLIT_MARKERS` | `[[BR]],<<BR>>,【分条】` | 分条标记，逗号分隔 |
| `QQBOT_SILENT_MARKERS` | `不回,沉默,skip` | 整条不发的标记 |
| `QQBOT_IDENTITY_REPLACEMENT` | `内部设定` | 模型名替换成什么 |
| `QQBOT_SESSION_PREFIX` | `qqbot-` | QQ 会话 id 前缀 |
| `QQBOT_GROUP_TITLE_PREFIX` | `QQ群` | 群会话标题前缀 |
| `QQBOT_CHAT_LOG_SKIP` | 宿主注入块的几个前缀 | 聊天记录里跳过的行 |
| `QQBOT_PANEL_REFRESH_MS` / `QQBOT_STRIP_REFRESH_MS` | 15000 / 60000 | 面板与状态条刷新间隔 |
| `QQBOT_GROUP_CACHE_MS` / `QQBOT_STATUS_CACHE_MS` / `QQBOT_SESSION_CACHE_MS` / `QQBOT_DIAG_CACHE_MS` | 15000 / 8000 / 15000 / 10000 | 各类缓存 |
| `QQBOT_GROUP_LIST_MAX` / `QQBOT_MEMORY_ROW_MAX` / `QQBOT_ISSUE_MAX` / `QQBOT_SESSION_SCAN_MAX` / `QQBOT_RECALL_LIMIT_MAX` | 20 / 8 / 6 / 60 / 20 | 面板与工具的条数上限 |

</details>

### 数据文件

| 文件 | 作用 |
| --- | --- |
| `persona.json` | character-card v2 角色卡，人设在 QQ 会话里注入；面板可直接改，写前留 `.bak` |
| `soul.db` | 记忆库（SQLite，表 `memory` / `person` / `vec`），记忆工具读写它 |
| `qqbot-fish.json` | 本插件的配置，目前只放 `masterOpenid` |

`soul.db` 的格式沿用 [dsh-fish-soul](https://github.com/Britneycode/dsh-fish-soul)，
本插件只按原格式读写、不会自动建库。没有这个库时，记忆工具会礼貌失败，
人设、QQ 工具、门禁照常可用。

## 能用什么

**QQ 工具**：`qq_send_message`、`qq_send_image`、`qq_upload_file`、
`qq_recall`、`qq_member_info`、`qq_chat_log`、`qq_group_list`、
`qq_group_history`。target 写 `group:<群OpenID>` 或 `private:<用户OpenID>`，
官方 bot 不认 QQ 号；要认就配 `qq-to-openid.json`。

**记忆**：`remember` / `recall` / `forget`，按 QQ 说话人分开存，只能查改自己的。

**人设**：`persona.json` 的 description / personality / scenario 等字段拼进
QQ 会话的系统提示词。面板「人设」页可以直接改名字、一句话人设、性格和每轮提醒。

**出站处理**：模型写的 `[[BR]]` 会拆成多条消息；`[不回]` 整条不发；
模型名和厂商名替换成「内部设定」；超过 4000 字自动按段落/句子切开。

**门禁**：群聊里非老大只能查资料、翻当前会话记录、读写自己的记忆，
发消息/发文件/撤回这类操作直接拒绝。

**面板**：输入框上方的「QQ 控制台」状态条，以及概览 / 群 / 人设 / 记忆 /
诊断五个页签。概览显示绑定状态、群数、记忆条数和待处理项；
人设页能直接保存；诊断页有凭据、接口连通性和日志尾部。

## 官方接口的限制

这些是平台限制，不是插件 bug，出处见
[官方文档](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)：

- **主动推送已停用**（2025-04-21 起）。发消息要带 `msg_id` 走被动回复，
  否则会被拒；工具里的 `msgId` 就是干这个的。
- **被动回复有时效和次数上限**：单聊约 60 分钟、4~5 次；群聊 5~60 分钟
  （官方不同页面写法不一致）、每条消息最多 5 次，机器人为群主/管理员时 50 次。
  超时或超次就发不出去。
- **同一 `msg_id` 的多次回复要递增 `msg_seq`**，相同的 `msg_id + msg_seq`
  重复发送会失败。插件默认按 msg_id 自动递增，重试也沿用同一个序号，
  所以重试不会把同一条消息发两遍。
- **正文长度**：官方没公布 markdown 字数上限，超了报 `40054007`；
  纯文本 `content` 大约 2000 字节。插件按 4000 字 / 2000 字节预先切好。
- **上传**：单次小文件约 5MB，超出要分片上传，本插件不做。
- **群信息接口要白名单权限**，没开时面板只能显示「群 xxxxxx」。
- 消息里带 URL 要先在 q.qq.com 后台配白名单，否则发送失败。

## 常见问题

**面板/状态条不出现？** 面板只在 DSH 手机版本机引擎里有；原版或桌面宿主
只有工具，没有面板。

**机器人不理人？** 群里要 @ 它；再检查凭据、被动回复窗口是否过期，
以及消息里有没有没配白名单的 URL。

**非老大让它发消息被拒？** 这是门禁，见「老大门禁」一节配好 OpenID。

**改了 `persona.json` 没反应？** 角色卡必须是 character-card v2
（字段在 `data` 下，一句话人设在 `data.extensions.fish_soul.anchor`）；
改完下一轮对话生效。

**记忆写不进去？** 没有 `soul.db` 或库不可写。这个库由 dsh-fish-soul 创建，
本插件不建库。

**改了 `lib/` 里的代码没生效？** App「引擎」页重启引擎。改 `package.json`
的清单不用重启。

**日志在哪？** 默认 `$DSH_HOME/profiles/web/logs/qqbot.log`，面板诊断页也能看尾部。

## 开发

ESM、无构建步骤、无运行时依赖。目录：

```
lib/
  index.js            入口：工具、记忆、人设、门禁、面板
  config.js           全部配置项与默认值
  official-api.js     官方 REST 客户端（凭据、token、发送、重试、msg_seq）
  msg-seq.js          同一 msg_id 的回复序号
  tools.js            qq_* 工具
  memory.js           remember / recall / forget + 人设注入
  soul.js             soul.db 与角色卡读写
  guard.js            门禁与只读工具白名单
  session-log.js      读官方插件的会话日志
  outbound-filter.js  分条 / 静默 / 身份保密 / 长度切分
  qqbot-hook.js       运行时包装 SDK 的发送方法
  data.js             面板数据
  stack.js            日志
  features/           适配层开关、诊断
  view/               面板视图
test/                 node:test 用例
```

```sh
npm test                      # node --test "test/*.test.js"
npm run check                 # node --check lib/index.js
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load   # 面板视图自查
```

## 许可

MIT，见 [LICENSE](LICENSE)。角色卡与记忆库格式来自
[dsh-fish-soul](https://github.com/Britneycode/dsh-fish-soul)（MIT），
QQ 对接基于 [dsh-qqbot](https://github.com/tencent-connect/dsh-qqbot) 与
[qqbot-nodejs](https://github.com/tencent-connect/qqbot-nodejs)，详见 [NOTICE.md](NOTICE.md)。
