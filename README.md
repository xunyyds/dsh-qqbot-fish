# dsh-qqbot-fish

[![Node](https://img.shields.io/badge/Node-%3E%3D22.5-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.1--rc.2-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
[![dsh-plugin](https://img.shields.io/static/v1?label=&message=dsh-plugin&color=4D6BFE)](https://github.com/topics/dsh-plugin)

在 DSH 里接入官方 QQ 机器人：QQ 工具、长期记忆、角色卡人设、权限门禁与控制台面板。
消息收发由 [@tencent-connect/dsh-qqbot](https://github.com/tencent-connect/dsh-qqbot) 与
[qqbot-nodejs](https://github.com/tencent-connect/qqbot-nodejs) 负责；本插件只注册工具、
系统提示词段与面板，并在运行时包装 SDK 的发送方法。

## 会话标题

鱼会话（QQ 群聊与私聊）的会话标题由插件按固定格式生成并持续校正：群聊以「QQ群」
开头，私聊以「私聊」开头。

文档：[指令说明](docs/commands.md) · [工具汇总](docs/tools.md)

## 安装

要求：

- Node ≥ 22.5（记忆功能用 `node:sqlite`）；
- 已安装 `@tencent-connect/dsh-qqbot`，并在 profile 的 `cordis.patch.yml` 里配好
  `- id: im-qqbot` 段的 `appId` / `appSecret`；
- 读会话日志优先用 Node 内置 zstd（≥ 22.15），更低版本需要 `zstdcat`；
- 面板与输入框状态条只在手机版 dsh-go 引擎里有。

```sh
git clone https://github.com/xunyyds/dsh-qqbot-fish.git
dsh plugin --profile web add ./dsh-qqbot-fish
```

`dsh plugin add` 装的是指向仓库的符号链接，仓库目录不能删。改完 `lib/` 的代码要在
App「引擎」页重启引擎；只改 `package.json` 的清单不用重启。

## 构建

无构建步骤：源码就是产物，ESM 直接加载，没有运行时依赖。交付前跑：

```sh
npm run lint
```

## 提交

提交前确保 `npm run lint` 通过。提交信息使用约定式提交，详见
[CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可与致谢

MIT，见 [LICENSE](LICENSE)。代码依赖与参考项目见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
