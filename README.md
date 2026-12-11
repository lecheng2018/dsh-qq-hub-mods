# dsh-qq-hub-mods

[dsh-qq-hub](https://github.com/lecheng2018/dsh-qq-hub) 的官方模块市场内容仓库，集中托管社区模块源码、自动化质量/打包 CI 与 registry 索引发布流水线。

* **已收录模块**：22 个可发布模块（覆盖平台巡游、社区互动、资讯工具、开发协作、家庭音箱、人格与群聊治理、工作群、投递诊断与系统维护）
* **零运行时依赖**：仓库校验、测试、契约验收与打包脚本仅使用 Node.js 内置模块（要求 **Node.js ≥ 22**）
* **统一质量门禁**：PR 与 `main` 共用清单校验、全量测试、宿主契约、打包验收与防中断发布流程

---

## 安装与使用

在 `dsh-qq-hub` 管理面板中进入 **「扩展 → 模块市场」**，客户端会自动拉取本仓库发布的 registry 索引，确认后即可安装或更新模块。

安装前建议先点开下方对应模块的说明文档，核对：
* 所需的宿主插件最低版本（`minPluginVersion`）与配置项；
* 是否依赖宿主共享浏览器（如抖音、小黑盒、红果短剧、小红书、贴吧）或 `node:sqlite`（如梗百科）；
* 模块声明的 `capabilities` 与默认开关策略。

---

## 已收录模块

下表按功能分组列出当前 `modules/` 下所有参与发布的模块（版本号与说明同步自各模块 `module.json`，最新产出以 GitHub Releases 与 registry 为准）。

### 平台巡游与社区互动

| 模块 | 版本 | 分类 | 作者 | 说明 |
| --- | --- | --- | --- | --- |
| [bili](modules/bili/README.md)（B站） | `1.3.0` | `platform` | `lecheng2018` | 看别人发的 B 站视频；定时刷、评论、回评论；抽帧看画面、发截图；按权限改头像/签名；支持独立选模型 |
| [douyin](modules/douyin/README.md)（刷抖音） | `2.3.0` | `platform` | `lecheng2018` | 共享浏览器刷抖音：看推荐、点赞评论、评论区续聊（默认关）、分享给主人；支持打开收到的链接（需宿主 ≥ `1.4.7-test.20261121.1`） |
| [heybox](modules/heybox/README.md)（刷小黑盒） | `1.7.0` | `platform` | `accomplish07zrh-eng` | 共享浏览器逛小黑盒：看帖与热评，点赞、评论、发帖（网页兜底）；支持谷时逛、扫码登录与浏览器验证 |
| [hongguo](modules/hongguo/README.md)（刷红果短剧） | `0.1.2` | `platform` | `fengzhi-97` | 共享浏览器刷红果短剧：看推荐并记录已看内容，结合标题、画面帧与热评由模型判断是否私聊分享给主人 |
| [tophub](modules/tophub/README.md)（刷热榜） | `0.3.2` | `platform` | `RookieApe-tao` | 定时巡游全网热榜（微博/抖音/知乎/头条等），写记忆并挑有趣内容私聊分享；对外提供 `hot()` / `search()` 热点能力 |
| [xhs](modules/xhs/README.md)（刷小红书） | `0.3.5` | `platform` | `Aurabot` | 共享浏览器刷小红书：逛推荐/搜索、看笔记写记忆、人格化互动（带每日上限）、认链接、看私信回复；发帖走「草稿 → 确认」，能力默认全关 |
| [qzone-social](modules/qzone-social/README.md)（空间互动） | `1.0.0` | `social` | `lecheng2018` | 逛好友 QQ 空间点赞评论，回复自己说说下的评论 |
| [tieba-reader](modules/tieba-reader/README.md)（逛贴吧·只读） | `1.6.1` | `social` | `zcode` | 支持登录 Cookie、搜帖看帖、按关注吧名定时浏览并分享；只读不发帖不回帖，共用宿主共享浏览器 |
| [meme-wiki](modules/meme-wiki/README.md)（梗百科） | `0.2.7` | `social` | `Nightc-c` | 本地梗库：聊天命中词条时注入上下文辅助接梗；词条按需导入或手动维护，不随包分发（需要 `node:sqlite`） |

### 资讯、解析与效率工具

| 模块 | 版本 | 分类 | 作者 | 说明 |
| --- | --- | --- | --- | --- |
| [ai-brief](modules/ai-brief/README.md)（AI 新闻推送） | `2.2.2` | `tool` | `chienchen-png` | 每日早晚 AI 简报：聚合知乎热榜、Bing 新闻（可选）、自定义 RSS 与全网热榜，模型筛选吐槽并转短链；群内发「早报 / 晚报」可按需触发 |
| [api-pool](modules/api-pool/README.md)（关键词调 API 池） | `1.6.0` | `tool` | `Epiphuany` | 指定群内按关键词机械触发预设接口，直接回发文本/图片/视频/音频，不经过模型、不消耗 token |
| [github-assistant](modules/github-assistant/README.md)（GitHub 助手） | `1.0.0` | `tool` | `HDB-Studio` | 私聊盯 CI 失败、待审 PR 与被 @，去重后汇总提醒主人；群内发 `#项目` 按别名查仓库状态，三档详细程度可调 |
| [multi-parser](modules/multi-parser/README.md)（内容解析） | `1.0.3` | `tools` | `lecheng2018` | 自动识别 B站/微博/小红书/知乎/微信/贴吧/番茄/GitHub 等链接，发送无水印图文视频并支持 AI 上下文注入 |
| [price-watch](modules/price-watch/README.md)（价格监控） | `1.1.0` | `tool` | `cdcp998` | 盯住商品价格与历史最低价（超级好价/早期好价/降价提醒）；`/监控价格` 与 `/查询价格` 支持多平台比价并按保留时长写入记忆 |
| [webdig](modules/webdig/README.md)（网页挖数据） | `1.0.0` | `tool` | `RookieApe-tao` | 给个公网网址就自己去翻数据：读 robots.txt、挖页面内嵌数据与公开接口落盘成 json，回摘要与内容线索；拒绝登录态与内网地址 |
| [xiaoai-music](modules/xiaoai-music/README.md)（小爱音箱） | `0.16.0` | `creative` | `YiheDD` | Windows 局域网小爱音箱：扫码登录、点歌/歌单/翻唱、语音口令与北京时间提醒；翻唱环境（网易云搜索、人声分离、RVC 换声）随模块自带，不依赖宿主内置 `song` |

### 群聊治理、人格与系统诊断

| 模块 | 版本 | 分类 | 作者 | 说明 |
| --- | --- | --- | --- | --- |
| [distill](modules/distill/README.md)（群友蒸馏） | `2.0.0` | `persona` | `lecheng2018` | 按群独立、高信噪比提炼群友短口癖与接话节奏；严格隔离机器人/广告/具体台词，带冷却、概率门禁与复读防线 |
| [group-engagement](modules/group-engagement/README.md)（群参与分级） | `1.1.0` | `tool` | `lecheng2018` | 群插话参与分级（`Shadow` / `TEXT_LITE` / `REACT` / `FULL`）：轻量评分声明插话形态、宿主执行；默认 `Shadow` 零副作用，数据按群隔离且有界 |
| [group-topic-boundary](modules/group-topic-boundary/README.md)（群聊话题边界） | `1.0.0` | `manage` | `b1ghawk119` | 群聊不深入敏感政治话题，明显内容发送前转开话题；私聊不受影响，无额外模型调用 |
| [workgroup](modules/workgroup/README.md)（指挥台） | `1.0.0` | `manage` | `asyncxt` | 把两人 QQ 群变成工作台：群内每条消息必回、可单独指定模型与思考强度、按工作方式回复、群内不发任何表情；群聊权限仍由宿主限定为社交档 |
| [delivery-inbox](modules/delivery-inbox/README.md)（投递异常） | `1.0.1` | `system` | `lecheng2018` | 只读查看未送达或送达状态不确定的消息（不提供重发），作为投递台账的排查出口 |

### 系统维护

| 模块 | 版本 | 分类 | 作者 | 说明 |
| --- | --- | --- | --- | --- |
| [qqhub-updater](modules/qqhub-updater/README.md)（版本更新） | `1.1.0` | `system` | `lecheng2018` | 检查并更新 QQ Hub 本体：稳定版 / Beta / 开发版三条通道，代理下载、更新进度与失败回滚 |

### 归档区（不发布）

* [`modules/_qq-enhance/`](modules/_qq-enhance/README.md)：从主仓核心移除、待重新开发的「QQ 增强」七件套归档（`ai-voice`、`ark-cards`、`flash-transfer`、`group-files`、`online-status`、`social-actions`、`workspace-files`）。
* 仓库约定：凡以 `_` 或 `.` 开头的目录均不参与打包与市场发布。

---

## 安全须知与宿主边界

> **装模块等于装进程内代码**：模块直接运行在插件进程内，`module.json` 中的 `capabilities` 仅作展示声明，**不是安全沙箱边界**。

* **信任与校验**：只安装你信任来源的模块。客户端安装时会校验 `sha256`、ZIP 解压路径安全及入口契约（`checkDef`），但无法拦截恶意代码本身。
* **运行与隔离约束**：模块必须遵守消息发送经 Outbox、记忆按会话隔离（fail-closed）以及凭证/密码脱敏等约束。
* **模块间数据共享**：插件可通过公开模块服务，或经双方明确约定的 `modules-data` 相对路径共享数据；不可信路径、凭证、ZIP 解压边界与记忆 scope 仍由各自独立检查约束。详见 [模块规范](docs/MODULE_SPEC.md) 与 [宿主契约](docs/HOST_CONTRACT.md)。
* **安全撤回**：已发布版本如发现安全问题，会在 [revoked.json](revoked.json) 中登记（当前无撤回记录），客户端将拦截该版本安装并向已安装用户发出提示。漏洞上报流程见 [安全报告](SECURITY.md)。

---

## 仓库结构

```text
.github/
  host-contract.json             固定宿主契约配置
  workflows/
    ci.yml                       PR / 主分支基础检查工作流
    quality.yml                  统一质量门禁（校验、测试、契约、打包、基准）
    release.yml                  基于已验收产物的发布与 registry 更新流水线
modules/
  <id>/                          一个模块一个扁平目录（分类写在 module.json 字段中）
    module.json                  市场清单（必填，遵循 schemas/module.schema.json）
    index.mjs                    入口（export default { id, name, version, setup(api) }）
    README.md                    使用与配置说明（必填）
    LICENSE                      许可证（必填）
    panel.js                     管理面板组件（可选）
    *.test.mjs                   单元测试（必填，外部 HTTP 请求一律 mock）
  _qq-enhance/                   归档区（_ 前缀不发布）
schemas/
  module.schema.json             模块清单 JSON Schema
  revoked.schema.json            撤回清单 JSON Schema
scripts/                         check / test / quality / host-contract / pack /
                                 release / publish-index / push-registry / benchmark /
                                 network-guard 及配套库与测试
templates/module/                可直接运行测试的最小模块脚手架
tests/contract/                  宿主集成契约测试与 fixtures
docs/                            模块规范、接口参考、开发基准、硬性要求与宿主契约
revoked.json                     已发布版本的撤回清单
CONTRIBUTING.md                  开发与贡献指南
SECURITY.md                      安全报告与撤回边界
```

---

## 质量门禁与发布流程

1. **统一质量门禁**（[`.github/workflows/quality.yml`](.github/workflows/quality.yml) / [`.github/workflows/ci.yml`](.github/workflows/ci.yml)）：PR 与 `main` 均依次执行「清单与 SemVer 纪律 → 全量测试与回环网络守卫 → 文档链接/凭证/模板/Schema 检查 → 固定宿主集成契约 → 打包验收与基准记录」。
2. **确定性发布与自恢复**（[`.github/workflows/release.yml`](.github/workflows/release.yml)）：发布流水线只消费同一提交下已验收通过的产物，核验 tag、ZIP 与元信息后再更新 registry 索引；若发布中途中断，支持孤儿 tag 自恢复并补齐缺失资产，不会覆盖内容不一致的已发布文件。
3. **客户端分发**：`dsh-qq-hub` 面板读取最新 registry 索引，结合 `revoked.json` 与完整性校验完成安装。

> 2026-11-20 起已启用可执行的版本/产物/发布门禁、固定宿主契约、模块模板与质量检查。当前实施范围与保留限制详见 [开发基准](docs/DEVELOPMENT_BASELINE.md)；分支保护配置以 GitHub 仓库实际规则为准。

---

## 本地开发与验证

新模块可直接复制 [`templates/module/`](templates/module/README.md) 作为起点。提交 PR 前请在仓库根目录（Node.js ≥ 22）运行以下检查：

```sh
node scripts/check.mjs                  # 严格清单、SemVer、Git 版本纪律
node scripts/test.mjs                   # 运行模块、脚本与模板测试；缺测试即失败；启用回环网络守卫
node scripts/quality.mjs                # 校验文档链接、凭证模式、模板与 JSON Schema
node scripts/host-contract.mjs          # 固定宿主的真实集成契约检查
node scripts/host-contract.mjs --strict # 强制已定义的集成契约全部通过
node scripts/pack.mjs --out dist        # 打包并验收 ZIP、sha256 摘要与入口一致性
node scripts/benchmark.mjs              # 输出 .artifacts/benchmark.json（仅记录实测数据）
```

---

## 文档索引

| 文档 | 用途 |
| --- | --- |
| [开发指南](CONTRIBUTING.md) | 环境准备、模块开发、测试、评审与发布流程 |
| [模块规范](docs/MODULE_SPEC.md) | 模块目录结构、清单字段与宿主 SDK 约定 |
| [接口参考](docs/API_REFERENCE.md) | 模块生命周期、SDK、面板桥接及接口证据边界 |
| [开发基准](docs/DEVELOPMENT_BASELINE.md) | 已核对的环境、CI、脚本参数、发布产物与现有缺口 |
| [硬性要求](docs/MANDATORY_REQUIREMENTS.md) | 必须满足的贡献规则、验收证据、阻断与例外流程 |
| [宿主契约](docs/HOST_CONTRACT.md) | 固定宿主集成行为、记忆边界与模块间数据共享约定 |
| [模块模板](templates/module/README.md) | 包含配置、工具与测试的最小模块起点 |
| [安全报告](SECURITY.md) | 私密报告渠道、凭证轮换与撤回边界 |

---

## 许可

本仓库采用 [MIT](LICENSE) 许可证。各模块目录下均附带独立 `LICENSE` 文件。
