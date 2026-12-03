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
| `zstdcat` | 可选。读会话日志优先用 Node 内置 zstd（≥22.15），没有才找它；两者都缺时 `qq_chat_log`、`qq_group_list`、`qq_group_history` 返回空 |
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
| `qq_remind` | 给当前说话人设一条到点提醒（`when` 支持「30分钟后」「明天9点」「周五20:00」） |
| `qq_reminders` | 列出当前说话人还没到点的提醒 |
| `qq_cancel_reminder` | 取消当前说话人的一条提醒 |

发图片 / 文件走 `qq_send_image` / `qq_upload_file`：单次直传上限 5MB，超过会直接说明超限（分片上传还没做）。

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
| `/bot-remind <时间> <内容>` | 设提醒，到点主动发消息（`30分钟后` / `明天9点` / `周五20:00`） |
| `/bot-reminders` | 列出自己还没到点的提醒 |
| `/bot-cancel <编号>` | 取消自己的提醒 |
| `/bot-forget <编号>` | 忘掉自己的一条记忆 |
| `/bot-whoami` | 看自己的 OpenID，方便配 `masterOpenid`（谁都能用，只回自己的） |

当前是「@ 才回」时，指令本身也要 @ 才会被理会。除 `/bot-whoami` 外只允许老大执行；还没配老大时任何人都能用，建议先配 `masterOpenid`。
触发方式写在 `qqbot-fish.json` 的 `triggerMode`，存盘立即生效。

指令的回复里提到别的指令时用的是官方同款可点击标记
（`<qqbot-cmd-input text="/…" show="/…"/>`），点一下就把指令填进输入框，不用手打；
超长回复切分时会绕开这些标记，不会切成半截。

整个板块可以拆掉：往 `$FISH_DATA_DIR/fish-commands.json` 写 `{"enabled": false}`，
指令和 `/bot-help` 里的条目一起消失，其它功能不受影响。

## 文案与权限

面向 QQ 的回复统一由 `lib/copy.js` 出模板，业务代码不拼字符串；身份判定只有
`lib/identity.js` 一处，**只有管理员 / 普通用户两态**。

- 权限全部写在指令注册表的 `adminOnly` 上，handler 里没有任何 `if` 判权限；
  普通用户调管理指令固定回「无权限。该指令仅管理员可用。」
- 关系只有「亲密」一档：命中才输出 `关系：亲密`，不命中连这一行都不出现。
- 回复里不出现任何标识、凭据、配置键名、环境变量名，也不写夸张说法。
- 指令用官方可点击标记展示；宿主不支持时设 `QQBOT_CLICKABLE_COMMANDS=0`
  降级成反引号。

`/bot-whoami` 的输出只有两行以内：

```
身份：管理员
关系：亲密
```

`/model` 只做友好展示，带参数时仍交给官方处理器真正切换：

```
当前模型：deepseek-v4.1-flash-1017
可切换：
/model hy4flash
/model glm-5.3
手动指定：/model provider/model
```

可切换清单读 `QQBOT_MODEL_CHOICES`（逗号分隔），默认给五个常用项。

## 记忆与人设

- 记忆按人隔离；重要度 ≥3 的不随时间变淡，其余按 30 天半衰，常被想起来的越排越前。
- 私聊里记下的标 `private`，群里召回不带。
- 关系：记住每个人的关系阶段、聊过几次、上次见面的时间，注入提示词——对生人和熟人不用同一套语气。
- 人设卡：character-card v2 的 anchor、描述、性格、场景、示例、每轮提醒，加上扩展里的作息（按当前时段）、看事情的方式、不同心情的说法，都会生效；支持 `{{char}}` / `{{user}}` 宏。
- 世界书：角色卡里的 `character_book` 按最近几句聊天命中关键词，预算 `QQBOT_WORLDBOOK_MAX_CHARS`（默认 1200 字）。
- 每群设定：`qqbot-groups.json` 里按群 OpenID 写这个群的额外提示词（气氛、忌讳），只在这个群注入。
- 去 AI 味：不写 markdown、不自我介绍、不用套话；`QQBOT_ANTI_AI_TONE=0` 可关。

## 提醒

`remember` 带 `dueInMinutes`、`/bot-remind`、`qq_remind` 三条路都能排提醒，落在
`$FISH_DATA_DIR/soul.db` 的 `pending` 表；引擎起来后由调度器每 30 秒轮询一次，
到点用主动发送推给对方。

- 时间写法：「30分钟后」「2小时」「明天」「明天9点」「周五20:00」「+2h」「2026-12-05T09:00」；
- 最远 30 天，最近 1 秒；解析不出来会直接说「没看懂这个时间」，不会猜；
- 发送失败重试 `QQBOT_REMINDER_MAX_ATTEMPTS` 次（默认 3），间隔 `QQBOT_REMINDER_RETRY_MS`（默认 1 分钟）；
- 引擎关掉期间错过的提醒，`QQBOT_REMINDER_GRACE_MS`（默认 2 小时）内会补发，再久就作废；
- 主动发送可以用 `QQBOT_ACTIVE_SEND=0` 整体关掉。

## 兼容与降级

`engines.dsh` 只写下限，不再卡上限——装到新宿主上时按运行期探测决定用不用某项能力，
缺什么就在面板「诊断」页写清楚少了会怎样（`lib/compat.js`）：

| 能力 | 缺了会怎样 |
| --- | --- |
| `tools.guard` | 退化成系统提示词规则，门禁强度下降 |
| 官方 QQ 插件 | 发消息、指令、入站处理全部不可用 |
| `sendMarkdown` | 长回复不会自动分条 |
| `handleInboundMessage` | `/bot-*` 指令与收图收语音不可用 |
| `dshGo` 桥 | 没有面板和状态条，工具照常 |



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

- 群聊默认要 @ 机器人才会收到事件；官方 bot 支持主动发消息（不需要 `msg_id`），
  但主动发送受平台配额与风控约束，被限时会返回 `22009` 或 `429`；
- 被动回复有时效与次数上限：单聊约 60 分钟、4~5 次；群聊 5~60 分钟（官方不同
  页面写法不一致）、每条消息最多 5 次，机器人为群主/管理员时 50 次；
- 正文超长报 `40054007`，纯文本 `content` 约 2000 字节；
- 群信息接口要白名单权限，没开时面板只能显示「群 xxxxxx」；
- 消息里带 URL 要先在 q.qq.com 后台配白名单。

## 电脑端（Windows / macOS）

这个插件分两层，两层的可移植性不一样：

| 层 | 手机 dsh-go | 电脑端 DSH |
| --- | --- | --- |
| 工具（`qq_*`、`remember` / `recall` / `forget`、`qq_remind`） | 有 | **有** |
| `/bot-*` 指令 | 有 | **有** |
| 人设、世界书、记忆注入、出站切分 | 有 | **有** |
| 提醒调度（主动发送） | 有 | **有** |
| 控制台面板 / 输入框状态条 | 有 | **没有**（`dshGo` 桥是手机 App 专有） |

也就是说电脑端能正常收发、记忆、提醒，只是没有面板和状态条；`compat.js` 会把
「dsh-go 面板缺失」记成一条 warning，不影响其它功能。

### 电脑端：原生设置页

插件声明了 `Config` schema（字段带 `.volatile()`），DSH 的**设置页会按 schema 自动生成表单**，
不用另写前端。装好后在电脑端打开「设置 → 插件」（或侧栏 Plugins 页）就能直接改：

| 字段 | 作用 |
| --- | --- |
| 老大 OpenID | 只有这个人能动 QQ 账号 |
| 主动发送 | 提醒到点靠它推出去 |
| 去 AI 味 | 不写 markdown、不用套话 |
| 单条字数上限 | 超了自动分条 |
| 直传文件上限 | 超过直接报超限（分片上传还没做） |
| 提醒轮询间隔 | 最小 5000 毫秒 |
| 世界书字数预算 | 角色卡世界书注入上限 |
| 收图收语音 | 图片 / 语音落地到本地 |
| 向量召回的开关、服务地址、模型 | 默认关 |

表单写进当前 profile 的 patch，`apply()` 里立刻落到运行时（导出的是 `let` 活绑定，
不需要重启引擎）。没装 `schemastery` 的宿主（比如部分手机端 profile）不会声明 `Config`，
一切照旧走环境变量与 `qqbot-fish.json`，功能不受影响。

### 电脑端：注意三点

- `DSH_HOME` / `DSH_PROFILE` / `DSH_PROFILE_DIR` 由宿主注入，插件默认值只在本机兜底；
- 会话目录按 DSH 命名规则推导，Windows 盘符会被去掉（`C:\Users\a\…` →
  `--Users-a-…--`）；推导出来的目录不存在时，会自动去 `$DSH_HOME/sessions` 下找
  真装着会话的那个目录，所以不同宿主版本改了命名规则也能摸到；
- 解压会话日志用 Node 内置 zstd，Windows 上不需要另外装 `zstdcat`。

要强制指定路径就设 `DSH_SESSIONS_DIR`、`QQBOT_FISH_LOG` 这些环境变量。

## 开发

ESM、无构建步骤、无运行时依赖，目录见 `lib/`：

| 文件 | 职责 |
| --- | --- |
| `config.js` | 全部路径、阈值、开关，每项都可用同名环境变量覆盖 |
| `official-api.js` | 官方 REST 客户端（token 缓存、重试、错误码） |
| `tools.js` / `reminder-tools.js` | QQ 工具与提醒工具 |
| `active-send.js` | 主动发送通道（不带 `msg_id`） |
| `reminders.js` / `reminders-runner.js` | 提醒存储与到期调度 |
| `soul.js` / `memory.js` / `memory-admin.js` | 记忆、人设、导出与清空 |
| `vec.js` | 可选向量召回（默认关） |
| `guard.js` | 门禁：显式白名单，非老大 fail-closed |
| `outbound-filter.js` / `qqbot-hook.js` | 出站切分与过滤 |
| `session-log.js` | 会话日志读取（内置 zstd，`zstdcat` 兜底） |
| `compat.js` / `error-codes.js` | 宿主能力探测与错误码翻译 |
| `inbound-media.js` | 收图收语音落地 |
| `data.js` / `view/` | 面板数据与视图 |

```sh
npm test          # node --test "test/*.test.js"
npm run lint      # 逐个 node --check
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
