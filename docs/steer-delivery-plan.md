---
summary: Bridge 已实施三档消息投递，全局默认 Steer，允许每次发送覆盖；Webhook 绑定也默认 Steer，群聊等现有传输自动继承。
---

# DSH Bridge：消息投递方式（已实施）

2026-12-16 · 实施记录。旧提案的“默认排队、仅私信可用 Steer”已被本方案取代。npm 已发布 Bridge `0.1.0-rc.19`、Webhooks `0.1.0-rc.7`，并安装到 Web profile 的 Chatrooms `0.1.0-rc.33` 组合。

## 目标

即时消息默认不应排在长任务后面。Bridge 默认使用 **Steer**：目标正在工作时，消息在下一个可接收消息的步骤投递；目标空闲时会唤醒。发送者可按消息紧急程度逐次选择 Follow-up 或 Inject。

## 三档语义

已核对 DeepSeek Harness `0.3.0-rc.1` 的 `@deepseek-ai/dsh-agent-loop/src/agent.ts:177–187`：`followup()` 进入 `next-turn` 且唤醒；`steer()` 进入 `next-step` 且唤醒；`inject()` 进入 `next-step` 但不唤醒。

| `delivery` | 目标正在工作 | 目标空闲 |
| --- | --- | --- |
| `steer`（默认） | 下一步投递，继续当前任务 | 唤醒并开始新一轮 |
| `followup` | 排队到下一轮 | 唤醒并开始新一轮 |
| `inject` | 下一步注入，不主动唤醒 | 只入队，不唤醒 |

Steer 不会取消正在运行的工具，也不保证在指定工具之前生效。`inject` 不会唤醒空闲目标，需要唤醒的调用不要使用它。宿主没有对应方法时明确报错，不静默降级，也不重发。旧宿主可用显式 `followup` 或把 Bridge 配置设为 `followup`。

## 配置与调用

优先级：**单次选择 > Bridge 配置 `delivery` > `steer`**。

- Bridge 的 `Config.delivery` 支持 `steer | followup | inject`，默认 `steer`。
- 工具 `session_send` 增加可选参数 `delivery`。
- CLI：`dsh-bridge send ... --delivery followup`。
- 本机 socket：请求增加可选 `delivery`。
- 受信任插件：`deliverExternal(from, to, text, { id, delivery, transport, signal })`；不传则继承 Bridge 默认。
- Webhook：绑定和 `hook_create` 都可选 `delivery`，创建时默认 `steer`；设置页可选择。旧绑定没有该字段时按 `steer` 投递。

群聊（dsh-chat）和 Webhook 的 session 目标都经 Bridge 投递，因此默认 Steer 不需要修改群聊或 Webhook 的投递算法。dsh-chat 不传单次覆盖时继承 Bridge 默认；Webhook 绑定默认明确为 `steer`。Webhook 原有的 `wake | silent` 入库策略保持独立。

## 审计与幂等

- 消息记录、发送回执、`session_send` 输出及 `session_messages` 的 schema 均增加实际使用的 `delivery`。
- 未知值在恢复冷会话前拒绝；不支持该投递方法的宿主不会留下成功记录。
- 相同 `transport + from + to + id` 的重试返回首次成功结果，即使重试带另一个 `delivery`，也不会再投一份。
- 投递成功只表示宿主接口接受了消息，不代表模型已读或完成。

## 验证与发布

- 单元测试覆盖默认 Steer、显式 Follow-up/Inject、配置默认与覆盖、无效值、缺少方法、幂等和回执；IPC 与 Webhook 路由也覆盖逐次选择及默认值。
- 工作区关卡：`scripts/verify.sh`、`scripts/docker-verify.sh` 全部通过后才发布和安装。宿主真实行为以已安装的 `0.3.0-rc.1` agent-loop 源码为准，单元测试用记录分发的桩验证 Bridge 选择了正确宿主方法。
- 回退先恢复上一版插件和配置，不重发已接受的消息。
