# dsh-qqbot-fish

鱼的工具箱，单插件部署。适配官方 QQ 机器人（`@tencent-connect/dsh-qqbot`），不再依赖旧 NapCat 中继（8641/8645）。

## 功能

- **QQ 工具**：发消息 / 发图 / 传文件 / 撤回 / 群与成员信息，全部走官方 OpenAPI（凭据读 profile 的 cordis.patch.yml，token 自动缓存）。官方平台没有的能力（群管、拍一拍、改资料）明确提示，不留空壳。
- **QQ 控制台面板**：概览 / 连接 / 群 / 人设 / 记忆 / 门禁 / 诊断，dsh-go 原生界面。
- **门禁**：只认本轮触发者（官方插件内存登记，轮末即弃）；非老大不给动账号。
- **适配层**：影响官方客户端的行为集中在一处，`/root/.dsh/fish-soul/fish-adapt.json` 写 `{"enabled":false}` 可整体关闭。

## 安装

```sh
dsh plugin --profile web add /path/to/dsh-qqbot-fish
```

改 `lib/` 代码后在 App「引擎」页重启生效；官方 bot 的凭据在 App 设置页绑定。

## 结构

```
lib/
  index.js            入口：工具注册、门禁、面板、适配层
  official-api.js     官方 REST 客户端（token、发消息、上传、撤回）
  tools.js            qq_* 工具（官方 OpenAPI 版）
  guard.js            老大门禁 + 工具守卫
  data.js             面板数据（状态/群/人设/记忆）
  stack.js            日志读写
  qqbot-groups.mjs    官方 API 群信息
  features/
    official-patches.js  适配层开关（纯提示词注入，不改官方源码）
    diag.js              诊断数据
  view/
    panel.js / diag.js   面板视图
```
