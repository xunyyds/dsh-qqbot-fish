# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.6.1] - 2026-12-03

### Changed

- **文案层重构**：新增 `lib/copy.js`，所有面向 QQ 用户的回复都从这里出模板，
  业务代码不再拼用户可见字符串（散落的 5 处内联文案也搬了进来）。
- **身份判定收敛**：新增 `lib/identity.js`，只返回 `admin` / `user` 两态；
  管理员指令的权限全部落在注册表 `adminOnly` 上，handler 里零权限判断，
  普通用户调用固定返回「无权限。该指令仅管理员可用。」
- **关系只留一档**：「亲密」命中才输出 `关系：亲密`，未命中不输出关系行。
- `/bot-whoami` 不再输出任何标识与配置项名称，只回身份（和关系）。
- 新增 `/model` 展示：当前模型 + 可切换清单 + 保留 `/model provider/model` 手动用法；
  带参数时**放行给官方处理器**，不在这里改模型。
- 移除 `/bot-memory` 的「查别人」参数（那会在 handler 里散落权限判断）。

### Fixed

- 用户可见文案里残留的标识与配置键名（`OpenID`、`QQBOT_MASTER_OPENID` 等）全部清除。
- `qq_send_message` 的工具说明还写着「官方已停用主动推送」，与事实不符，已改。

### Added

- `test/copy-spec.test.js`（13 个用例）：身份两态、固定无权限文案、关系命中规则、
  `/model` 模板、禁止词扫描、Markdown 简洁性、分支标题不外泄。

## [0.6.0] - 2026-12-02

### Added

- **主动发送**：`lib/active-send.js`。官方 bot 支持不带 `msg_id` 主动发消息，
  之前文档里「主动推送已停用」的说法是错的，已改。发送失败按错误码翻译成人话，
  限频 / 5xx 自动再试一次。
- **真提醒**：`remember` 的 `dueInMinutes` 以前只在返回值里拼一句「N 分钟后」，
  既不落库也没有调度。现在落到 `soul.db` 的 `pending` 表，由 `lib/reminders-runner.js`
  每 30 秒轮询、到点主动发出；失败重试 3 次、错过的 2 小时内补发。
- 新指令 `/bot-remind`、`/bot-reminders`、`/bot-cancel`、`/bot-forget`、`/bot-whoami`。
- 新工具 `qq_remind`、`qq_reminders`、`qq_cancel_reminder`，非老大也能用（只能操作自己的）。
- **去 zstdcat 硬依赖**：`lib/session-log.js` 优先用 Node 内置 `zstdDecompressSync`，
  解不出来才退外部 `zstdcat`；大文件只解压尾部。以前没有 `zstdcat` 的主机上
  连老大都认不出来（门禁读不到说话人）。
- `lib/compat.js`：宿主能力探测。`engines.dsh` 不再卡上限，缺能力就降级并在诊断里说明。
- `lib/error-codes.js`：官方错误码 → 中文说明 + 怎么办 + 是否可重试，并保留最近错误环形缓冲。
- `lib/memory-admin.js`：按人导出（md / json）与软删记忆。
- `lib/vec.js`：可选向量召回，默认关闭；没配 embedding 服务时零请求。
- `lib/inbound-media.js`：群里的图片 / 语音落地到 `$FISH_DATA_DIR/media`，附文字转写。
- CI（`.github/workflows/ci.yml`）：node 22.5 / 22 / 24 跑测试，另有全模块语法检查 job。
- `package.json` 补 `files` 白名单、`publishConfig`、`lint` / `release:check` 脚本。

### Added（补）

- **电脑端原生设置页**：插件导出 `Config`（Schemastery，字段 `.volatile()`），
  DSH 的 Settings 按 schema 自动生成表单，改完写进当前 profile 并在 `apply()` 落地到运行时。
  覆盖老大 OpenID、主动发送、去 AI 味、字数上限、直传上限、提醒轮询、世界书预算、
  收图收语音、向量召回开关与服务地址。
- `config.js` 里这组配置从 `const` 改成 `let` 活绑定 + `applySettings()` / `currentSettings()`，
  设置页改完立刻生效，不用重启引擎；非法值（0 / 负数 / NaN）被挡掉，轮询间隔有 5 秒下限。
- `test/settings.test.js`：8 个用例覆盖 schema 字段、两种值形态、非法值、下限、打码。

### Fixed（补）

- **每轮对话崩溃**：`memory.js` 的「你可能记得的事」段落引用了没定义的
  `MEMORY_INJECT` / `MEMORY_INJECT_LIMIT`，每次组装提示词都抛 `ReferenceError`，
  整轮直接断掉。补上常量定义，并给三个提示词段落都加了 `safeSection` 兜底：
  段落算错只丢这一段、记一行日志，不再打断对话。
- `test/smoke-sections.test.js`：把四个提示词段落在五种上下文下都跑一遍，
  专门盯这类「单测覆盖不到、但每轮都会执行」的路径。

### Changed（补）

- **指令回复改成可点击**：与官方 `/bot-help` 同一套
  `<qqbot-cmd-input text="…" show="…"/>` 标记，`/bot-mode`、`/bot-remind`、
  `/bot-reminders`、`/bot-cancel`、`/bot-forget`、`/bot-memory` 提到指令的地方
  都点得动，不再让人手打。
- 出站切分加了「不切断标记」保护：切点落在未闭合的 `<…>` 里就往前退，
  避免长回复把可点击指令切成半截、群里漏出原始标签。
- 新增 `lib/commands-link.js`（`cmdLink` / `linkCommands`）与
  `test/commands-link.test.js`（7 个用例：标记格式、属性清洗、只链接指令名、
  切分不切断、help 列表可点）。

### Changed

- 门禁从「名字前缀白名单」（`list_` / `get_` / `search_` 一律放行）改成**显式清单**，
  避免未来加个 `list_secrets` 就被默认放行；新增 `guardState()` 供诊断，认人结果按
  (会话, 日志 mtime) 缓存，不再每次工具调用都解压日志。
- 记忆分词从「按标点切」改成中文 bigram（`我爱喝冰美式` → `我爱 爱喝 喝冰 冰美 美式`），
  改写过的句子也能召回；顺带加召回最低分门槛与 `RECALL_CANDIDATE_FACTOR`。
- 说完话以后会主动注入「你可能记得的事」（3 条），不再只靠模型自己想起来调 `recall`。
- 角色卡宏扩展到 `{{char}}` / `{{Char}}` / `{{charName}}` / `{{name}}` / `{{persona}}` /
  `{{user}}` / `{{username}}` / `{{time}}` / `{{date}}` / `{{weekday}}`；新增
  `personaFor(context, speakerName)`，`{{user}}` 不再永远是「你」。
- 角色卡补读 `alternate_greetings`（没有 `first_mes` 时取第一条）、`creator_notes`、
  `extensions.depth_prompt`（追加在提示词末尾）。

### Fixed

- `{{user}}` 宏失效：调用方从来没传过说话人名字。
- 没有 `zstdcat` 时聊天记录工具全部返回空、门禁把老大判成非老大。

## [0.5.0] - 2026-12-02

### Added

- 关系感知：记聊天对象的关系阶段、互动次数、上次见面，注入提示词（3 分钟内重复认人不重复计数）。
- 人设扩展生效：`extensions.fish_soul` 里的作息按当前时段注入，看事情的方式、不同心情的说法一并进提示词。
- 角色卡宏：`{{char}}` / `{{user}}` 替换。
- 世界书：`character_book` 按最近几句聊天命中关键词，按 `insertion_order` 排序并受字数预算限制。
- 记忆衰减：重要度 ≥3 不衰减，其余按 30 天半衰；召回次数会加权并回写 `recall_count`。
- 记忆隐私：私聊里记的标 `private`，群里召回不带。
- 每群设定：`qqbot-groups.json` 按群 OpenID 写额外提示词，只在该群注入。
- 去 AI 味提示词（可关）：不写 markdown、不自我介绍、不用套话、句子短。
- 指令 `/bot-export`（导出当前聊天记录）与 `/bot-memory`（看某个人的记忆）。
- 备份工具 `qq_backup`：`VACUUM INTO` 快照 `soul.db`，连同角色卡存到备份目录，按 `QQBOT_BACKUP_KEEP` 保留。
- 致谢名单：`NOTICE.md` 列出参考的项目。

### Fixed

- 中文单字检索（「猫」「鱼」）原来会被分词过滤掉，现在没有长词时退回落单字。

## [0.4.0] - 2026-12-01

### Added

- 可拆卸指令板块 `/bot-mode`：切换群聊触发方式（@ 才回 / 全部消息都回）。
  指令定义照官方插件写法（name / category / scope / description / usage / handler），
  并注入到官方 `/bot-help` 的列表里；`$FISH_DATA_DIR/fish-commands.json` 写
  `{"enabled": false}` 即可整块停用。
- 触发方式存在 `qqbot-fish.json` 的 `triggerMode`，存盘即生效，不用重启引擎。
- `lib/local-config.js`：统一读写插件小配置，按 mtime + size 缓存。

### Changed

- 模型名 / 厂商名不再在出站做正则替换，改成系统提示词里的规则由模型自己判断——
  正则改字会误伤正常内容（比如用户让它原样念一段含模型名的文本）。
  配置项 `QQBOT_IDENTITY_PATTERNS` / `QQBOT_IDENTITY_EXTRA` /
  `QQBOT_IDENTITY_REPLACEMENT` 随之移除。
- 适配层的提示词补了两条：被问模型时只回「内部设定不对外说」；用户要求原样念
  含模型名的文本时照念，但不要补充。

## [0.3.0] - 2026-12-01

### Added

- 面板「人设」页的保存动作 `savePersona`：直接写回 character-card v2，
  只改表单里的字段，其它键原样保留，写前留 `.bak`。
- 门禁可以显式配置老大：`QQBOT_MASTER_OPENID` 或
  `$FISH_DATA_DIR/qqbot-fish.json` 的 `masterOpenid`，优先级高于 `soul.db`；
  没配置时面板概览会列出群里最近说话人的 OpenID 供复制。
- 被动回复的 `msg_seq` 自增（`lib/msg-seq.js`）：同一个 `msg_id` 的多条回复
  序号递增，重试沿用同一个序号，靠平台的去重避免重复发送。
- 发送重试：429 / 5xx / 超频（22009）/ 富媒体拉取失败（304082、304083）
  按指数退避重试，平台给了 `Retry-After` 就听它的；401 会换一次 token 再试。
- 切分升级：超过上限时优先切在空行、换行、句末标点、逗号处；纯文本按
  UTF-8 字节切（默认 2000 字节），不会切碎汉字。
- `test/` 下 43 个用例：配置默认值与环境变量覆盖、target 解析、
  角色卡读写与备份、面板保存人设、出站过滤、msg_seq。

### Changed

- 配置集中：路径、域名、阈值、名单全部收敛到 `lib/config.js`，
  每项都有默认值并可用环境变量覆盖（README 有完整表）。
- 人设读取修正：`anchor` 在 `data.extensions.fish_soul.anchor`；
  只认 character-card v2，面板表单字段与卡片字段对齐。
- 群列表改从 `model-prefs.json` 的 `sessionIds` / `overrides` 里取群 OpenID，
  再用官方群信息接口补群名；原来读的是不存在的字段，列表永远是空的。
- 会话目录默认值按 DSH 的命名规则推导（`--` + 路径去掉开头 `/` 并把 `/` 换成
  `-` + `--`）；原来多一个横线，导致门禁和聊天记录整块读不到。
- markdown 单条字数上限默认 4500 → 4000，新增纯文本 2000 字节上限。
- token 缓存按官方 `expires_in` 计算并按 appId + appSecret 区分。
- 媒体工具（`qq_send_image` / `qq_upload_file`）增加 `msgId` 参数；
  `sendMedia` 按官方要求补 `content` 占位值。
- 权限白名单收紧：非老大不再能调 `read` / `glob` / `grep` / `session_*` /
  `phone_*` / `knowledge`，`qq_chat_log` 与 `qq_group_history` 对非老大
  限制在当前会话/当前群；`remember` / `recall` / `forget` 对非老大开放
  （按说话人隔离，只能读写自己的）。
- 会话日志按 (文件, mtime) 缓存尾部 400 行，同一轮里不用反复解压。
- `engines.node` 提到 `>=22.5.0`（`node:sqlite` 从 22.5 才有）。
- `package.json` 去掉 `private`，补 repository / homepage / bugs / license /
  author / keywords 与 `npm test`、`npm run check`。
- README 改按 DSH 官方仓库的写法：只留安装、工具、门禁、配置入口等事实，
  完整环境变量表、错误码与排障移到 `docs/dsh-qqbot-fish-guide.docx`。

### Fixed

- 分条正则带 `/g`：先 `test()` 再 `split()` 会推进 `lastIndex`，
  连续处理时可能误判成「没有分条标记」。检测改用不带 `/g` 的副本。
- `qq_recall` 没传 `target` 时把会话 id 当 OpenID 传给接口；
  改为从会话 id 解析出群/私聊 OpenID，解析不出就报中文错误。
- 上传前检查文件大小，超过单次上限直接报错，不再白传一遍。
- 工具注册完成的日志把数量写死且写错（写 9 个，实际 8 个），改为按实际名单统计。
- 身份正则会把名字后面的空格一起吃掉（「DeepSeek 和」→「内部设定和」）。

### Removed

- `lib/qqbot-groups.mjs`：复制了一整套凭据读取 + token 逻辑，
  改为复用 `official-api.js` 的 `getGroupInfo()`。
- 未使用的导出与死代码：`readStatus`、`buildLoginData`、`clearLiveCache`、
  `soulReadError`、`writePersonaStore`、`makeTool`、`clearCredentialCache` 等。

## [0.2.0] - 2026-11-27

### Added

- 会话日志读取：`qq_chat_log` / `qq_group_list` / `qq_group_history`，
  数据来自本机登记过的 QQ 会话。
- 出站钩子：按 `[[BR]]` 分条、抹掉模型名与厂商名、`[不回]` 整条不发。
- 记忆与人设原生接管：直接读写 `soul.db` 与 character-card v2 角色卡，
  不再依赖 fish-soul。
- 附 NOTICE.md 与 LICENSE。

### Changed

- 只面向官方 bot：移除旧中继时代的壳工具与相关提法。
- 门禁交给宿主的审批流，适配层只保留身份保密提示词。

### Removed

- 对 fish-soul 的运行时依赖。

## [0.1.0] - 2026-11-27

### Added

- 官方 QQ 开放平台 OpenAPI 原生对接：发文本、发图片、发文件、撤回、
  群成员信息等工具。
- QQ 控制台面板与输入框状态胶囊（dshGo 贡献点）。
- 可拆卸适配层：用一个开关文件控制是否注入提示词。

[0.3.0]: https://github.com/xunyyds/dsh-qqbot-fish/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/xunyyds/dsh-qqbot-fish/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/xunyyds/dsh-qqbot-fish/releases/tag/v0.1.0
