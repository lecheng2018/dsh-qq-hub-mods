# 版本更新（qqhub-updater）

为 [dsh-qq-hub](https://github.com/lecheng2018/dsh-qq-hub) 提供本体检查更新、三通道切换（稳定版 / Beta 测试版 / 开发版）、可折叠更新日志与基于 DSH 插件管理器的自动更新能力。

## 功能概览

- **三条更新通道**
  - **稳定版（`stable`）**：只追踪正式 Release（过滤 `-test.*`、`-beta.*`、`-alpha.*`、`-rc.*` 等预发布）。
  - **Beta 测试版（`beta`）**：追踪全部非草稿发布（含预发布），按完整 SemVer 比较取最新。
  - **开发版（`dev`）**：直接追踪 GitHub `main` 分支最新提交，**还没发版也能装**。安装来源是 `github:owner/repo#<40 位 sha>`；面板按提交号判断新旧，因此 main 的 `package.json` 版本号没升也不会误判成「已是最新」。
- **出站代理（重点修复）**
  - 设置里的「下载代理」留空时，自动沿用模块市场已经配好的 `modules.market.httpProxy`。
  - 代理走 HTTP `CONNECT` 隧道 + TLS 自行发请求，零第三方依赖；GitHub → 国内直连实测 1.4 MB 要 29 秒，走代理 3 秒。
  - 没有代理时行为和以前完全一致（`globalThis.fetch`）。
- **更新过程可见**
  - 准备阶段（下载 Release `.tgz`）会把进度写进 `state.updating`，面板显示「正在下载安装包 1.2 MB / 1.4 MB」。
  - 下载超时从 60 秒放宽到 180 秒，并对超时 / 连接重置 / 5xx 自动重试一次。
  - 任何准备失败（下载失败、SHA-256 不匹配、目标版本不可安装）都会落盘到 `lastUpdate`，面板刷新后仍看得到原因，不用翻日志。
- **更新日志与可折叠历史**
  - 当前通道最新版本的更新日志默认展开（支持点击折叠），以安全 React 节点渲染标题、列表、引用、行内代码与 `https://` 链接（不使用 `dangerouslySetInnerHTML`）。
  - 历史更新日志外层默认折叠，展开后每条历史版本同样可独立折叠/展开，Beta 与开发版通道支持按「全部 / 正式版 / Beta」筛选；更早版本自动从 `CHANGELOG.md` 补齐只读历史记录。
- **自动检查与自动更新**
  - 使用 GitHub Releases API 并带 `If-None-Match`（ETag / 304）减少配额消耗；接口不可达或限流时自动降级到 jsDelivr / raw.githubusercontent.com 与本机 `CHANGELOG.md`。
  - 开启自动更新后，仅在发现新目标时触发升级（永不自动降级），支持配置静默更新时段（如 `03:00-05:00`）。
  - 升级通过 DSH 原生 `pluginManager` 执行（优先 `updateBundle`，支持 HMR 热重载与失败自动回滚）；开发版走「卸载 + Git 安装」，失败自动恢复原安装来源。
  - 发现新版本或自动更新完成时，可选经宿主 Outbox 私聊通知主人。
- **主人 QQ 命令**：`/更新`（别名 `/update`、`/检查更新`），支持 `/更新 stable`、`/更新 beta`、`/更新 dev`、`/更新 now`。

## 安装环境兼容

| DSH 中 `dsh-qq-hub` 的安装方式 | 检查与日志 | 一键/自动更新 | 说明 |
| --- | --- | --- | --- |
| Git 在线安装（`github:lecheng2018/dsh-qq-hub#<sha>`） | 支持 | 支持 | 调用 `pluginManager.updateBundle`，带连通性检查、HMR 热重载与失败自动回滚 |
| 离线包（`.tgz`）或未固定提交的 Git 安装 | 支持 | 支持 | 下载受信任 GitHub Release `.tgz`（存在 `sha256.txt` 时强制校验摘要），经 `pluginManager` 切换并支持失败回滚 |
| 包仓库安装（Registry） | 支持 | 支持 | 调用 `pluginManager.updateBundle` |
| 本地目录开发链接（`link:` / 本地目录） | 支持 | 禁用（防覆盖源码） | 展示手动更新命令与 Release 下载链接 |
| 无 `pluginManager` 服务的旧宿主环境 | 支持 | 禁用 | 展示手动 CLI 更新命令与 Release 下载链接 |

## 开发版（main）注意事项

- 安装/更新开发版会执行 `pnpm add github:lecheng2018/dsh-qq-hub#<sha>`，pnpm 需要现场从 GitHub 拉取该提交，**可能耗时数分钟**；期间 QQ Hub 插件会被卸载再装回，面板与 QQ 会短暂断开，属正常现象。
- 首次切到开发版后，profile 里 `dsh-qq-hub` 的依赖形态会从 `file:...tgz` 变成 `github:...#<sha>`；之后再回稳定版/Beta 会重新装回 Release 包，两条路都支持失败回滚。
- 开发版装好后版本号可能仍是 main 的 `package.json` 版本（例如 `v1.5.3`），**以面板显示的提交号为准**。

## 配置项与默认值

配置保存在宿主 `ext.qqhub-updater` 下，全部可在面板「系统 → 版本更新」直接修改：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `channel` | `'stable'` | 更新通道：`stable` / `beta` / `dev` |
| `autoCheck` | `true` | 是否按频率在后台自动检查更新 |
| `checkIntervalHours` | `6` | 自动检查间隔（小时，范围 `1–168`） |
| `autoUpdate` | `false` | 发现更新目标时是否自动更新（默认关闭；开发版建议手动） |
| `autoUpdateWindow` | `''` | 可选静默更新时段，格式 `HH:MM-HH:MM`（支持跨午夜），留空不限制 |
| `notifyOwner` | `true` | 发现新目标或自动更新完成时是否私聊通知主人（走 Outbox，同目标去重） |
| `httpProxy` | `''` | 检查更新与下载用代理，如 `http://proxy.example.com:7890`；留空沿用模块市场代理 |
| `githubMirror` | `''` | 可选公网 `https://` 下载镜像前缀（仅用于 `.tgz` 离线包下载，禁止内网/回环与含凭据网址） |

## 面板接口

挂载在 `/qq-hub/api/ext/qqhub-updater`：

- `GET /state`：只读返回当前版本、安装环境探测、所选通道最新目标与历史日志、设置、代理与最近更新状态（不触发网络或配置写入）。
- `POST /check`：手动检查更新（`{ force?: boolean, channel?: 'stable' | 'beta' | 'dev' }`）。
- `POST /config`：校验并保存配置补丁。
- `POST /update`：校验目标与安装环境并启动升级（`{ version?: string, channel?: 'stable' | 'beta' | 'dev', allowDowngrade?: boolean }`；开发版 `version` 传 40 位提交 sha）。

## 安全与边界

- 零运行时第三方依赖，仅使用 Node.js 内置模块（含 `node:http` / `node:tls` 实现的 CONNECT 隧道）。
- 所有 QQ 通知走宿主 `api.sendText`（进入统一 Outbox），不直连 OneBot。
- 不执行任意 shell 命令；所有安装、卸载与重载均走 DSH `pluginManager` API。
- 下载链接限制为 GitHub 官方发布域名（或经 SSRF 校验的公网 HTTPS 镜像），并对响应体与安装包大小施加明确上限。
- 数据文件存放在宿主分配的 `api.dataDir()`（`state.json` 与 `downloads/`，下载目录自动清理旧包）。

## 自测

```bash
node --test module.test.mjs
```

覆盖通道解析、提交号工具、代理地址校验、分块解码、开发版更新计划、设置校验、手动命令生成、下载进度与 SHA-256 校验（全程不联网）。

## 许可

MIT
