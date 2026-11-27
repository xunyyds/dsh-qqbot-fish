# dsh-qqbot-fish

鱼的 QQ 工具箱：单插件部署，围绕官方 QQ 机器人（`@tencent-connect/dsh-qqbot`）原生对接。

## 功能

- **QQ 工具**（官方 OpenAPI）：发消息 / 发图 / 传文件 / 撤回 / 群与成员信息 / 聊天记录。
- **记忆**：remember / recall / forget，直接读写 soul.db（沿用原格式，老数据无损）。
- **人设**：persona.json 角色卡注入 QQ 会话，面板可视化编辑。
- **老大门禁**：会话日志认人 + master openid 比对；非老大只读。
- **出站处理**：`[[BR]]` 分条、身份保密、`[不回]` 过滤，SDK 原型钩子实现，卸载即失效。
- **QQ 控制台面板**：概览 / 群 / 人设 / 记忆 / 诊断；未绑定官方 bot 时显示配置引导，配置后自动消失。

## 安装

```sh
dsh plugin --profile web add /path/to/dsh-qqbot-fish
```

改 `lib/` 代码后在 App「引擎」页重启生效。官方 bot 凭据在 App 设置页绑定；未绑定时面板会引导配置。

## 兼容性

- 手机 App（dsh-go 桥接）：全功能，含面板。
- 原版 / 桌面宿主：无面板，工具、记忆、人设、门禁照常。

## 结构

```
lib/
  index.js            入口：工具、记忆、人设、面板（可选）、适配层
  official-api.js     官方 REST 客户端（token 缓存、发消息、上传、撤回）
  tools.js            qq_* 工具
  memory.js           remember / recall / forget + 人格卡注入
  soul.js             soul.db 读写（记忆、人物、master 识别）
  guard.js            老大门禁（会话日志认人）
  session-log.js      官方插件会话日志读取（聊天记录、群列表）
  qqbot-hook.js       出站钩子（分条 / 保密 / [不回]）
  outbound-filter.js  出站文本处理规则
  dsh-tools.js        defineTool 兜底加载器
  data.js             面板数据
  stack.js            日志
  features/
    official-patches.js  适配层开关（提示词注入，fish-adapt.json 可关）
    diag.js              诊断数据
  view/
    panel.js / diag.js   面板视图
```

## 致谢

设计思想与数据格式来自 [dsh-fish-soul](https://github.com/Britneycode/dsh-fish-soul)（MIT）；QQ 对接基于 [@tencent-connect/dsh-qqbot](https://github.com/tencent-connect/dsh-qqbot)（MIT）。详见 [NOTICE.md](NOTICE.md)。

## 许可

MIT — 见 [LICENSE](LICENSE)。
