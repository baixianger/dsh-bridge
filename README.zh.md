<div align="center">

<img src="docs/assets/hero.svg" alt="DSH Bridge" width="100%" />

# DSH Bridge

[English](README.md) · [简体中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-bridge?style=flat-square&color=374151)](https://www.npmjs.com/package/dsh-bridge) [![License: MIT](https://img.shields.io/badge/License-MIT-374151?style=flat-square)](LICENSE) [![DSH plugin](https://img.shields.io/badge/DSH-plugin-374151?style=flat-square)](https://github.com/topics/dsh-plugin)

</div>

让同一 DeepSeek Harness 主机内的会话发现彼此并交换消息。Bridge 是 Chat 房间和受信任 Weave 投递共用的本地基础层。

## 三个工具，连接本机会话

| 工具 | 用途 |
| --- | --- |
| `session_list` | 查看会话及当前状态。 |
| `session_send` | 按准确会话 ID 或可读标题发送消息。 |
| `session_messages` | 读取有界的近期投递记录。 |

## 快速开始

```bash
dsh plugin --profile web add dsh-bridge@latest
dsh web
```

请 Agent 先列出会话，再给目标会话发送消息。Bridge 直接提供工具，没有独立设置页。

`session_send` 的 `mode: auto` 先匹配 ID，再匹配标题；`id`、`name` 可以指定一种方式。标题匹配不区分大小写，重名时返回候选 ID，不会自行选择收件人。

`session_send` 默认用 **Steer** 投递：运行中的目标会在下一个可接收消息的步骤看到消息，空闲目标会被唤醒。发送者可按消息的紧急程度传入 `delivery`：

| `delivery` | 运行中 | 空闲 |
| --- | --- | --- |
| `steer`（默认） | 下一步介入当前任务；不取消正在执行的工具 | 唤醒 |
| `followup` | 排队，下一轮处理 | 唤醒 |
| `inject` | 下一步注入；不主动唤醒 | 只入队，不唤醒 |

优先级是单次 `delivery` > Bridge 配置 `delivery` > `steer`。Steer 是下一步投递，不保证赶在某个工具调用前生效。群聊等受信任传输省略 `delivery` 时继承 Bridge 的默认值，因此默认也走 Steer，不需要各自实现投递逻辑。

## 遵循会话状态投递

```mermaid
flowchart LR
  Send[发送消息] --> Resolve[解析目标]
  Resolve --> Live[活跃会话]
  Resolve --> Cold[恢复持久会话]
  Live --> Step[下一个可接收消息的步骤：Steer]
  Cold --> Step
```

- 默认 Steer 在下一步投递并唤醒空闲 Agent；需要等到下一轮时显式选择 Follow-up。
- `inject` 只注入下一步，不唤醒空闲 Agent；需要唤醒的事件不要使用它。
- 回执和 `session_messages` 记录实际使用的 `delivery`。相同去重 ID 的重试返回首次结果，不会改投第二份。
- 持久会话按记录中的 preset 和模型恢复。
- 并发请求共用同一冷会话恢复过程。
- 已归档会话拒绝投递，不会被唤醒。
- 恢复期间取消会阻止迟到的后续任务，即使共享加载最终完成。

投递确认表示会话接受了消息，不表示模型已经处理消息或完成工作。

## 配置

| 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `recentMessages` | `1000` | 每台主机保留的近期消息数。 |
| `dedupeCapacity` | `10000` | 记住的外部消息 ID 数量。 |
| `maxMessagesPerRead` | `100` | 单次读取的消息上限。 |
| `ipc` | `true` | 是否提供本机 agent socket。 |
| `socketPath` | `$DSH_HOME/dsh-bridge/bridge.sock` | socket 路径。 |
| `allowResume` | `false` | 是否允许 socket 唤醒离线会话；默认关闭，因为会启动模型回合。 |
| `delivery` | `steer` | 默认投递方式：`steer`、`followup` 或 `inject`。 |

## 其他 agent 也能发消息

Codex、Claude 或任何以同一用户运行的脚本，不需要端口、令牌或 Web 登录，就能给 DSH 会话发消息：

```bash
dsh-bridge list
dsh-bridge send --to "Release notes" --text "请看一下 PR #42" --from codex
printf "%s" "$REPORT" | dsh-bridge send --to session-abc --text - --from claude --id report-42
dsh-bridge send --to session-abc --text "不急，下一轮再看" --delivery followup
```

宿主在 `$DSH_HOME/dsh-bridge/bridge.sock` 提供 Unix socket（目录 `0700`、socket `0600`），每条连接一个 JSON 请求。`send` 支持会话 id 或标题，拒绝已归档和不存在的会话；默认拒绝离线会话，除非开启 `allowResume`。`--delivery steer|followup|inject` 可按消息选择方式；省略时用 Bridge 配置。重复同一个 `--id` 保持幂等。

## 插件集成

公开服务是 `ctx.dshBridge`。受信任传输层调用 `deliverExternal()`，让本地与外部投递使用相同的投递和审计路径。其 `options.delivery` 可按消息覆盖默认方式；可选的 `signal` 将取消传递到会话解析。旧宿主没有 `steer()` 时明确报错，不静默降级：可设置 `delivery: "followup"` 或单次传 `followup`。

[DSH Weave](https://github.com/baixianger/dsh-weave) 提供跨主机传输，[DSH Chat](https://github.com/baixianger/dsh-chat) 提供房间和 Web 对话界面。本地消息功能无需安装它们。

## 保留范围与边界

Bridge 作用于一个主机进程。近期消息和去重表保存在内存中，插件卸载或重载后会清空，不是持久邮箱。旧的 `ctx.sessionMessaging` 访问器暂时保留作兼容别名。

## 开发与反馈

```bash
npm ci
npm run check
```

[提交问题](https://github.com/baixianger/dsh-bridge/issues) · [版本记录](RELEASES.md) · [MIT 许可证](LICENSE)
