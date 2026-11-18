# magpie 的 Trae 用量

[English](README.en.md) · **简体中文**

[![CI](https://github.com/yoshinosk/magpie-trae-usage/actions/workflows/ci.yml/badge.svg)](https://github.com/yoshinosk/magpie-trae-usage/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-lightgrey.svg)](#环境要求)

新版 **Trae CN** 客户端自己发起模型调用，用量只存在本地加密数据库里，magpie 不会去读。本插件把这段补上：**每次 Trae 模型调用写一条账本记录**，于是 Trae 的用量与网关调用一起出现在 **Usage → Requests**、**Usage → Sessions** 和 **Sessions** 页面，按会话、模型和时间归类。没有新页面，没有侧边栏，也不联网。

> **非官方，仅 Windows + 新版 Trae CN。** 与字节跳动及 Trae 团队没有关联，也未获其支持；读取的是 Trae 未公开说明的本地数据库，使用前请自行确认服务条款，风险自负。首次读取时 Trae CN 必须正在运行。

## 环境要求

- **Windows。** 密钥用 PowerShell 加少量 C#，通过 `ReadProcessMemory` 从运行中的进程读取。导入器和测试在其他平台也能跑，密钥读取不能。
- **magpie 0.1.1273 或更高。** 本包是网关钩子，由 magpie 的 Bun 宿主加载。
- 无运行时依赖，无需登录。

## 安装

```sh
git clone https://github.com/yoshinosk/magpie-trae-usage.git
magpie plugin add ./magpie-trae-usage
```

Windows 上把最后一行换成 `magpie plugin add "$PWD\magpie-trae-usage"`。包从代码检出或发布压缩包安装，没有发布到 npm。

装好即生效，无需登录，也没有页面要打开：magpie 启动时加载钩子，约 4 秒后跑第一次导入，之后每 5 分钟一次。

### 首次运行

保持 **Trae CN 开着**：首次读取从 Trae 的 `ai` 进程取 SQLCipher 密钥，用数据库校验后按 salt 缓存，之后只在数据库有写入时才重新解密。如果 Trae 以管理员权限运行，magpie 也要以管理员权限启动，否则读不到它的内存。

## 数据出现在哪里

| 位置 | 你会看到 |
|---|---|
| **Usage → Requests** | 每次 Trae **模型调用**一行：时间、Agent、服务商、模型、Token、缓存和会话。 |
| **Usage → Sessions** | Trae 的会话及其 Token、模型和调用次数，与已有的 Agent 会话并排。 |
| **Sessions**（侧边栏） | 同一批会话，按 `trae-cn` 和文件夹分组。 |
| **Usage → Overview** | 这些调用计入总数、模型/Agent 列表和趋势。 |

- 一个用户回合不等于一次请求：多步工具调用会让同一回合产生多行，`chat_turn.token_usage` 只描述最后一次。
- 页面按需读取账本，已经打开的页面要刷新才能看到之后导入的行。

## 它不做什么

- **不显示会话正文。** magpie 读的是 Claude Code/Codex/OpenCode 的会话文件，不是 Trae 的数据库，所以 Trae 会话只有 Token 数据，没有对话内容。
- **不读提问、回复或工具内容。** 只选取下面的 Token 与名称字段，包内没有任何网络代码。
- **不折算金额。** Trae 按积分计费，视图里这些调用显示为无价格。
- **不读其他 Trae 应用。** TRAE SOLO CN（旧版）和 Trae Global 的数据在别处，不读取。

## 统计口径

导入器读 `server_history_info` 里 `source = 'llm_default'` 的行——Trae 在这张表记录每一次模型调用。只有当回合没有对应调用（较早或已取消）时，才用 `chat_turn` 兜底，避免这部分 Token 丢失。

| Trae 字段 | 账本字段 | 含义 |
|---|---|---|
| `history_id` | `rid` | `trae-cn:call:<history_id>`，去重键 |
| `conversation_id` | `session` | Sessions 分组用的会话 |
| `created_at` | `t` | 调用时间，RFC 3339 |
| `token_usage`、`exact_total_tokens_v1` | 总量 | 有精确总数时优先取精确值 |
| `exact_prompt_tokens_v1`、`exact_output_tokens_v1`、`exact_cache_read_input_tokens_v1` | `in`、`out`、`cache_read` | 整次调用的拆分；`exact_reasoning_tokens_v1` 记为 `reasoning`，已含在 `out` 里 |
| `config_name`（否则 `auto_router_model_name_v1`） | `model`、`req`、`served` | 本次调用使用的模型 |
| `item_token_usage` | `out` | 仅旧调用没有精确输出数时使用，属估算 |

- 总数优先取 `extra_info.exact_total_tokens_v1`；与 `token_usage` 不一致时仍采用精确值，并记 `trae_total_source`、`trae_total_mismatch`。
- 缓存字段缺失时标 `cache_unknown`：该行 `Input` 含拆不出来的缓存，但不计入命中率分母。
- 输出缺失时用 `item_token_usage` 估算，标 `trae_out_estimated`。
- **不写** `source: "reported"`：magpie 有意把 reported 调用排除在 Sessions 之外，没有 source 的记录才算作本地调用。
- 默认计入 Trae 标记为删除的回合和调用（`includeDeleted: true`）——这些 Token 已经花掉了。
- 去重按 `rid`；状态文件丢失或漏记时，每轮扫描账本把缺的 `rid` 补回来，不会重复追加。
- 卸载只停止后续导入，已写入的行留在 `usage.jsonl`，直到清空 magpie 用量。要让新口径重算旧行：停 magpie，运行 `node tools/rewrite-trae-rows.mjs`（先备份账本，再删除本插件的行并重置状态）。

## 为什么总数与 Trae Token Analyzer 不同

Trae Token Analyzer 的**总消耗**把三个来源相加，而这三者是重叠的：`server_history_info` 记录每一次服务商调用；`chat_turn` 只记录每个回合的最后一次调用，已经在其中；`history_v2` 的条目 Token 也已包含在下一次调用的 prompt 里。相加等于把同一批 Token 数了两三遍。

本插件只读 `server_history_info`，每次调用计一次；多步工具回合按它实际发出的每一次调用分别计入，所以 Requests 的数量本来就比按「用户回合」统计的更大。缓存和输出同理：按回合的视图只反映每回合一次调用，逐次调用的行才有每次调用各自的缓存读取与输出。Trae 自己的消费页按积分或美元计，又是另一个单位。

## 工作原理

```text
Trae CN 进程内存 ──(Windows PowerShell + C#)──> 密钥
%APPDATA%\Trae CN\...\database.db ──(SQLCipher 4，WAL 回放)──> %LOCALAPPDATA%\magpie\trae-usage\trae-cn.db
                                                                       │
                                                            只取 Token 字段
                                                                       │
                                              %USERPROFILE%\.config\magpie\usage.jsonl
                                                                       │
                                                Usage → Requests / Sessions、Sessions 页面
```

1. **定位数据库** `%APPDATA%\Trae CN\ModularData\ai-agent\database.db`；可以用 `sourcePath` 指定其他路径。
2. **取密钥** `tools/TraeKeyScan.ps1` 在 Trae 已提交、可读的内存里找 SQLCipher 的 `x'<64 hex key><32 hex salt>'` 字符串（或带引号的 64 位十六进制密钥），用第 1 页的 HMAC 校验，再按 salt 缓存到 `keys.json`。
3. **解密** SQLCipher 4 页格式（4096 字节、AES-256-CBC、IV 在每页末尾 80 字节内），然后回放当前 WAL 代次的已提交帧——主文件可能落后最新回合几个小时。副本按源文件的大小、mtime 和 WAL 缓存，没变就不重新解密。
4. **读调用** 取 `llm_default` 行的 Token 数量、时间、模型和会话；`extra_info` 只解析精确 Token 字段，`messages` 和任何文本都不读取。
5. **追加** 每个新调用写一行到 `usage.jsonl`，按 `rid` 去重；没有服务端调用的回合从 `chat_turn` 以 `trae-cn:turn:<turn_id>` 兜底，旧库缺 `reply_to_message_id` 时改按会话判断，避免双计。

导入器跑在 magpie 的 Bun 宿主里，不修改请求，也不新增页面。

## 参考项目

[**Oh-My-Trae/trae-db-decrypt**](https://github.com/Oh-My-Trae/trae-db-decrypt)（MIT，Python）用 Windows API 从进程内存取 Trae CN 的 SQLCipher 4 密钥、逐页解密，并按项目/日期出 Token 报告。本包借用了它的页格式、在已提交内存里搜索密钥串的思路，以及 HMAC-SHA512 校验，用 Bun/Node 和 PowerShell 重写；实时导入需要的部分（WAL 回放、按调用查询、带去重的账本写入器、钩子）是本包新增的。它未随包分发，运行时不依赖。

只想要一次性导出 Trae 数据、或想在 magpie 之外看 Token 报告，直接用那个项目即可。

## 隐私

- 全部处理在本机完成，不向 Trae 或任何其他地址发请求；账本里没有 prompt 文本。
- `extra_info` 只解析精确 Token 和模型键，其余不保留；提问、回复、工具调用与工具输出不会被读出、记日志或发送。
- 解密副本是 Trae 数据库的完整副本，包含对话文本，放在 `%LOCALAPPDATA%\magpie\trae-usage\` 下。删掉这个目录，副本和密钥缓存一起消失。

### 文件位置

| 路径 | 内容 | 说明 |
|---|---|---|
| `%APPDATA%\Trae CN\ModularData\ai-agent\database.db` | Trae 自己的加密数据库 | 只读，插件从不写入 |
| `%LOCALAPPDATA%\magpie\trae-usage\trae-cn.db` | 解密副本，含对话文本 | 删除后下次重新解密 |
| `%LOCALAPPDATA%\magpie\trae-usage\trae-cn.json` | 缓存元数据：源文件大小、mtime、WAL、页数 | 可随副本一起删除 |
| `%LOCALAPPDATA%\magpie\trae-usage\keys.json` | 按 salt 保存的数据库密钥 | 删除后重新扫描内存 |
| `%LOCALAPPDATA%\magpie\trae-usage\imported.json` | 已写入账本的 id | 丢失后从账本重建 |
| `%USERPROFILE%\.config\magpie\usage.jsonl` | magpie 的用量账本 | 每次调用一行；`MAGPIE_USAGE_LOG` 可覆盖 |

使用自定义 `sourcePath` 时，副本和元数据名为 `custom.db` 和 `custom.json`。要清空本插件保存的所有内容，删掉 `%LOCALAPPDATA%\magpie\trae-usage`；已经写入 `usage.jsonl` 的行要清空 magpie 用量才会消失。

## 选项

在 magpie 的 **Plugins → Installed → Options** 里设置（即包的 Options JSON）：

| 选项 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 开关导入器 |
| `intervalMinutes` | `5` | 读取数据库的间隔（分钟） |
| `processName` | `Trae CN.exe` | 持有密钥的 Trae 进程 |
| `sourcePath` | 空 | 默认路径之外的数据库路径 |
| `agent` | `trae-cn` | 视图显示的 Agent 名 |
| `provider` | `trae-cn` | 视图显示的服务商名 |
| `host` | `api.trae.cn` | Requests 详情显示的主机 |
| `includeDeleted` | `true` | 是否统计 Trae 标记为删除的回合/调用 |

高级：设 `TRAE_DB_KEY` 为 64 位 hex 密钥可跳过内存扫描；magpie 是便携版、或宿主目录不是 magpie 配置目录时，用 `MAGPIE_USAGE_LOG` 指定账本路径。

## 故障排查

**看不到 Trae 的行** — 保持 Trae CN 打开，等一个间隔（默认 5 分钟）后刷新页面。日志行以 `[trae-usage]` 开头，写入时显示 `added N Trae usage records (M model calls)`。

**日志出现 "no source" / "no database key"** — 先打开一次 Trae CN；数据在别处就设 `sourcePath`；Trae 以管理员权限运行就让 magpie 同样运行。

**有行但没有会话正文** — 正常：magpie 不读 Trae 的对话文件，只导入 Token 和会话数据。

**数量或数字和 Trae 页面对不上** — 正常：这里按模型调用计数，Trae 按用户回合计数；这里导入 Token，Trae 的消费页按积分或美元。见[为什么总数与 Trae Token Analyzer 不同](#为什么总数与-trae-token-analyzer-不同)。

## 开发

需要 Bun（插件宿主和测试运行器）；命令行工具需要 Node 22.5+。

```sh
cd magpie-trae-usage
bun test
```

测试覆盖 SQLCipher 页格式与 WAL 回放、密钥缓存，以及导入器的记录结构、精确总数优先、缓存缺失标记、估算输出、兜底回合、旧库兼容、追加、去重和从账本恢复状态；CI 在 Windows 和 Ubuntu 上跑同一套。提 PR 前先读 [CONTRIBUTING.md](CONTRIBUTING.md)。

```text
trae-usage.hooks.mjs         网关钩子：启动导入器
lib/importer.mjs             扫描 → 解密 → 读调用/回合 → 追加账本行
lib/calls.mjs                按模型调用的 Token 查询
lib/turns.mjs                兜底的按回合查询
lib/ledger.mjs               usage.jsonl 路径、追加、去重状态
lib/key.mjs                  密钥扫描与缓存
lib/decrypt.mjs              SQLCipher 4 与 WAL 回放
lib/sources.mjs              数据库探测与缓存路径
lib/sqlite.mjs               bun:sqlite / node:sqlite 适配层
lib/time.mjs                 时间戳与时长归一
tools/TraeKeyScan.ps1        Windows 内存扫描（PowerShell + C#）
tools/rewrite-trae-rows.mjs  删除本插件的账本行，先备份
test/helpers.mjs             测试用的 SQLCipher 格式数据库
```

## 参与贡献

欢迎提交问题、修复和测试。开发环境、变更必须遵守的隐私规则、测试运行方式见 [CONTRIBUTING.md](CONTRIBUTING.md)；参与即表示同意 [Code of Conduct](CODE_OF_CONDUCT.md)。

## 安全

插件会读取另一个进程的内存、解密本地数据库并写入 magpie 的账本，所以请私下报告问题：见 [SECURITY.md](SECURITY.md)。密钥泄露、越出缓存目录的路径、任何会把数据发到本机之外的问题，都不要开公开 issue。

## 许可证

MIT — 见 [LICENSE](LICENSE)。个人社区项目，与字节跳动及 Trae 团队无关。

---

**本文另有 [English 版本](README.en.md)。**
