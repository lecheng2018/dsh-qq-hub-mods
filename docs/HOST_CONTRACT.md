# Host Contract

本仓的宿主联调针对固定宿主提交执行，不修改宿主源码，也不把模块本地 mock 当作宿主契约证明。

## 固定宿主

`.github/host-contract.json` 固定：

- owner: `lecheng2018`
- repo: `dsh-qq-hub`
- sha: `b66f16851fd125b05100ddaefdc5e6293ddc0f05`（`origin/main`，含 Batch 1 / Batch 2）
- 宿主版本号：`package.json.version` 仍是 `1.5.3` 且**尚未为新代码发正式版**；公开 tag `v1.5.3`
  （`e657378`）是**不含**群参与新钩子的旧版本。因此 `modules/group-engagement/module.json`
  **不写** `minPluginVersion`，待宿主为新 main 打出新版本号后再按该版本钉定（写 `1.5.3`
  会让商店放行旧宿主安装本模块，功能全哑）。

执行环境要求 Node `>=22.13.0`。宿主仓库不在本仓时，脚本会用 `git` 将该 SHA 拉到独立临时目录；临时目录在进程结束后删除。已有本地宿主可通过 `HOST_REPO_DIR` 提供。

```text
node scripts/host-contract.mjs
node scripts/host-contract.mjs --strict
```

可选环境变量：

- `HOST_REPO_DIR`：已有宿主 checkout 的绝对路径。必须 `HEAD` 精确等于固定 SHA，且 `git status --porcelain --untracked-files=normal` 为空。
- `HOST_GIT`：Git 可执行文件路径；未设置时使用 PATH 中的 `git`。

脚本不会静默跳过关键契约。拉取失败、宿主 SHA 不符、宿主工作树脏、测试失败均返回非零。子测试进程会移除 GitHub token 环境变量；运输边界使用内存 OneBot fake，不使用真实账号或外部 LLM。

## 覆盖范围

`tests/contract/host-contract.contract.mjs` 从固定宿主源码加载并执行真实实现：

| 契约 | 结果 |
| --- | --- |
| 用户模块真实加载、两个模块数据根隔离 | supported |
| 模块间通过双方约定的 `modules-data` 相对路径共享文件 | supported |
| 模块 `sendText` 进入真实 Shared Outbox、OneBot raw 发信动作同样进入台账 | supported |
| 台账保存真实网关 message id 和来源 | supported |
| `password` 设置字段面板掩码、空串保留、`null` 清空 | supported |
| 两个私聊和一个群聊的记忆 scope 隔离 | supported |
| 无 `chat`/无显式 `scopes` 的记忆检索 fail-closed；无 scope 历史条目不可见 | supported |
| 模块停用撤销监听器并调用 dispose/onDispose 清理 | supported |
| 真实加载器启动 `modules/group-engagement` 并接收 `group/participate` | supported |
| REACT 固定动作 `set_msg_emoji_like` 经真实 Shared Outbox，`receipt: 'optional'`，`deliveryId = group-react:<turnId>` | supported |
| `dryRun` / 总开关关闭 → `cancelled`，零物理动作、零伪造 `group/result` | supported |
| `failed` 不补文本；连败触发插件熔断后不再声明 REACT | supported |
| `unknown` 只尝试一次、不补文本；重复 `turnId` 与崩溃后 WAL 恢复仍 `duplicate-suppressed` | supported |
| `reply` 与 `reply/items` 收到同一份冻结身份（`turnId` / `topicMode` / `participation` / `triggerMessageIds`） | supported |
| 文本插话被质量门拦截时 `group/result` 记 `skipped` / `reply-blocked`，绝不记 `sent` | supported |
| `group/result` 每个进入 `execute` 的群回合最多一次；merging 窗口取消零事件 | supported |
| 旧模块 `group-topic-boundary` 只读旧 `reply` 字段时不回归（群内改写、私聊不受影响） | supported |

## 群参与分级契约（宿主 Batch 1 + 2）

`tests/contract/host-contract.contract.mjs` 的 `T4.1-*` 组用例把**本仓真实模块文件**（不是 mock）
拷进用户模块目录，再用真实加载器、`groupGate`、合流窗口、`execute`、`reply-delivery`、
`SharedOutbox`、`delivery-ledger` 跑完整链路；只有 QQ 网关与 DSH 会话/模型 transport 是内存替身。

固定宿主上已核实的行为边界（与模块代码假设一一对应）：

- `group/participate` 首个接管者 `sourceModuleId` 为 `'group-engagement'`（真实模块所有权）。
- 表情动作只经 `SharedOutbox`：固定 `action` / `params`，`chatKey` 取自回合，`receipt: 'optional'`
  允许网关只接受但不返回 `messageId` 时仍记 `sent`。
- 失败分级：`failed`、`unknown` 都不补文本；`unknown` 不重试；连败达到插件阈值后熔断。
- 幂等键 `group-react:<turnId>` 确定性生成，台账预检与 Outbox 的重复 `deliveryId` 拒绝是双保险。
- `group/result` 只在 `execute` 内发一次（`skipped` / `reply-blocked` 等稳定短代码），
  未进入 `execute` 的取消回合不发事件。
- 台账平时只追加 WAL，主 JSON 快照可能落后；需要核对文件内容时必须先调用
  `sharedOutbox.ledger.flush()`（宿主自己的优雅关闭路径），不能直接读主快照当作实时状态。
- 旧版把 `api.sendText` 台账来源记成 `'module'`，固定宿主已归因到真实模块 id。
- 停用模块后重新启用需走宿主的 `reload(id)`（面板开关路径）；只把 `modules[id].enabled`
  改回 `true` 时，`sync()` 因为模块文件没变不会自动重启。

## `dataDir` 与模块间共享

固定宿主 `api.dataDir(...parts)` 将路径放在公共 `modules-data` 根下，并按模块 id 提供默认子目录。插件间数据共享是支持的协作方式，可以使用 `api.use(id)` 服务，也可以在该数据根内使用双方明确约定的相对路径。越过调用方默认子目录并不自动代表安全漏洞，也不作为发布失败条件。

契约测试在隔离临时根中验证：`contract-b` 写入共享的 `shared/contract.json`；`contract-a` 通过约定的 `../contract-b/shared/contract.json` 读取并核对内容。不会写入真实用户或宿主数据。使用共享路径时仍需确定 owner、数据 schema、并发/锁和迁移规则。

插件互通不意味着可绕过用户隐私规则。聊天记忆仍由 chat/scope 决定访问；跨插件共享文件也不授予任意聊天上下文读取这些文件的权限。用户、远程页面或模型提供的值进入文件路径前仍要做输入校验。ZIP 包内的解压路径检查继续强制，它保护安装边界，与运行期的有意共享不同。

## 验证模式

默认模式和 `--strict` 都运行完整的真实集成契约。严格模式用于阻断已定义的契约失败，包括 Outbox、记忆隔离、password 处理、生命周期和文档化的数据共享路径；它不会把允许的插件互通标为失败，也不代表恶意代码沙箱。

结果应显示 14 项用例全部通过（6 项通用契约 + 8 项群参与分级契约）：

```text
ℹ tests 14
ℹ pass 14
ℹ fail 0
ℹ skipped 0
CONTRACT RESULT: PINNED CONTRACT SUITE PASSED (strict; explicit module data sharing supported)
```

## 本地执行

```text
set HOST_REPO_DIR=C:\path\to\clean\dsh-qq-hub
node scripts/host-contract.mjs
node scripts/host-contract.mjs --strict
```
