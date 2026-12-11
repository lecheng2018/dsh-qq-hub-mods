# GitHub 助手 · QQ Hub 模块

私聊替你盯 GitHub：CI 失败、等你审的 PR、有人 @ 你，攒成一条提醒发给主人；群里发 `#项目` 看仓库近况，显示多少由你决定。

移植自 [aureth-labs/dsh-aurabot-qq-mods](https://github.com/aureth-labs/dsh-aurabot-qq-mods) 的 `modules/github-assistant`（作者 HDB-Studio，MIT）。上游功能与文案保留，宿主差异见文末「移植说明」。

## 做什么

### 私聊提醒（只发给主人）

每 `检查间隔` 分钟看一次「私聊盯的仓库」里的仓库：

- **CI 失败**：默认分支上最近完成的 workflow，结论是失败 / 超时 / 启动失败时提醒，带运行链接。
- **等你审**：开放 PR 里点名 `requested_reviewers` 有你的，提醒一次。
- **@ 你**：开放 issue / PR 里出现 `@你的用户名`，提醒一次。

同一条只会提醒一次（按 run id / PR id / issue id 去重，状态存在模块数据目录）。第一次巡检只记录现状不提醒，免得一装上去就被历史消息刷屏。

提醒发到 `private:主人QQ`。宿主总开关关着、试运行开着或主人私聊被静默时，消息按宿主规则只进日志 / 台账，不会真的发出去。

### 群聊查状态

在设置里填「群里能查的仓库」（可写 `别名=owner/repo`），白名单群里发：

```text
#项目            # 只有一个仓库时直接查；多个时列出可查的别名
#项目 widget     # 查别名对应的仓库
#项目 owner/repo # 也可以直接写全名
```

支持 `#项目`、`/项目`、`/repo`、`#gh` 等写法。只有宿主 `allow.groups` 白名单里的群能收到消息并查询；同一个群有冷却时间，避免刷屏。

### 显示细项

设置里的「群状态详细程度」三档：

| 档位 | 内容 |
|---|---|
| `brief` | 仓库名、描述、默认分支最新 CI 结论、更新时间 |
| `normal` | 再加最新提交（sha、标题、作者、时间）、开放 PR / Issue 数、Star |
| `detail` | 再加最近 3 条待合并 PR、最近 3 次 CI、最新 Release 版本 |

## 设置

| 项 | 说明 |
|---|---|
| GitHub Token | 只看公开仓库可以留空；私有仓库要填。宿主按 `password` 密钥字段处理：面板不回显，留空保存不会清空。建议用 fine-grained token，只给 `Contents: Read`，不要管理权限。也可用环境变量 `GITHUB_TOKEN`（优先于设置） |
| 私聊盯的仓库 | 每行一个 `owner/repo`，最多 10 个 |
| 群里能查的仓库 | 每行一个，可写 `别名=owner/repo`。留空 = 群里不让查 |
| 检查间隔 | 1~60 分钟。下一个巡检周期按新值计算，不用重载模块 |
| CI 失败 / PR 待审 / @ 提醒 | 三个独立开关 |
| 免打扰 | 两个整点，按北京时间；开始和结束相同 = 不启用。免打扰期间不巡检，恢复后照常 |
| 群查询冷却 | 秒，默认 15 |

## 权限与隐私

- **主人**只认宿主配置里的 `ownerQQ`，用 `api.isOwner` 判断；提醒只发到 `private:主人QQ`。
- **群查询**只查「群里能查的仓库」这一份清单，和私聊的清单分开，避免把私有仓库带到群里。
- **Token** 用 `password` 设置字段保存，宿主自动登记为密钥，面板和日志按宿主规则打码。日志和消息里都不会输出它。这是**宿主密钥字段**，不是加密：需要更强隔离就只用环境变量，并给它最小权限。
- 只访问 `api.github.com`，不发往别的域名；不读聊天记录，不写 GitHub（全部是 GET）。
- 去重状态写在 `api.dataDir('state.json')`，只含 run / PR / issue 的数字 id，不含仓库内容或聊天记录。

## 能力声明

- `network`：访问 GitHub REST API。
- `storage`：在模块数据目录写 `state.json`（已提醒过的 id）。
- `schedule`：每分钟 tick，按 `检查间隔` 决定是否巡检。

## 安装

模块市场安装，或把整个 `github-assistant/` 文件夹放进：

```text
~/.dsh/plugins-data/dsh-qq-hub/modules/github-assistant/
```

保存后几秒内自动加载；面板「扩展」页能看到运行状态。

## 文件

- `index.mjs`：入口，巡检与 `#项目`
- `module.json`：模块信息
- `README.md`：本文件
- `LICENSE`：MIT
- `index.test.mjs`：本地测试（不进发布包）

## 测试

```sh
node --test modules/github-assistant/index.test.mjs
```

测试用假的 `api` 和 mock `fetch`，不联网、不发真消息。

## 移植说明

相对上游 `github-assistant@1.0.0` 的改动：

1. **设置走宿主自动表单**：用 `defaults` + `settings`；上游加载时把默认值写回配置的 `saveSettings` 逻辑不再需要。
2. **Token 不搬进数据目录**：宿主原生支持 `password` 字段并自动登记密钥、面板不回显、留空不清空，因此直接留在模块设置里；读取顺序仍是 `GITHUB_TOKEN` → 设置。上游的 `token` 文件迁移逻辑已移除。
3. **群白名单交给宿主**：宿主只把 `allow.groups` 内的群消息派发给模块，模块不再重复判断、也不再回「不在白名单」；非白名单群根本收不到查询。
4. **巡检间隔即时生效**：改成每分钟 tick + 到点判断，改了 `检查间隔` 从下一轮起生效，不用重载模块。
5. **发送用宿主链路**：`api.sendText` / `api.reply` 进入宿主统一 Outbox；上游自己的 `dryRun` 发送判断保留，其余总开关、身份闸和静默由宿主复核。
6. 去重状态改为原子写（临时文件 + rename），避免写一半损坏。

## 许可证

MIT。上游版权归 HDB-Studio；本移植保留原许可与署名。
