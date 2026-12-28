# AGENTS.md

本文件写给在本仓库工作的编码 Agent，本文件是导航和硬性约定，不是百科，具体实现细节以对应源码和文档为准。
凡是新增、完善或修改了功能，都必须在同一次改动中同步更新本文件，让功能地图、命令、规范等描述与代码保持一致；这是硬性规则，不单独补文档。
如果发现本文件与代码或可复现的结果不一致，以实际代码为准，并顺手更新本文件。

## 项目速览

Super Lemon（包名 `dsh-superlemon`）是 DeepSeek Harness 的长期记忆与自动化插件，包含宿主（Node.js）和浏览器（React）两端：

- 长期记忆：用户认知、知识、经验、日记录、事件流（未决事项），以工作区内的 Markdown 和 frontmatter 为唯一事实来源。
- 记忆增强：相关检索、工具、系统提示词与每轮上下文注入。
- 自动化：脚本任务 Job（代码中的 `watchdog`）和 AI Worker，支持定时触发、文件变化时触发、上游任务完成后触发以及为自己安排下一次醒来。
- 一个统一面板，负责查看和编辑记忆、事件流、日记录、Job、Worker 和设置。

## 常用命令

需要 Node.js `>= 22`，包管理器和版本以 `package.json` 的 `packageManager` 为准（当前为 npm `10.9.4`）。仓库提交了 `package-lock.json`，安装依赖和运行脚本都用 npm，不要混用 pnpm 或 yarn。脚本名称和行为以 `package.json` 的 `scripts` 与 `scripts/` 下的实现为准，不要凭记忆套用其他仓库的命令。

| 命令 | 作用 |
| --- | --- |
| `npm ci` | 按 lockfile 安装依赖 |
| `npm run typecheck` | 严格类型检查，不产出文件 |
| `npm test` | 用 esbuild 打包测试入口，再用 `node --test` 串行执行 |
| `npm run build` | 清理并生成 `dist/` |
| `npm run release:check -- vX.Y.Z` | 校验版本标签、`package.json`、`package-lock.json` 和 `CHANGELOG.md` 是否一致 |
| `npm run dev` | 监听源码增量构建并触发热更新，需当前 profile 以 `link:` 引用本目录并启用相应 HMR 插件 |
| `npm pack --dry-run` | 检查会进入 npm 发布包的文件 |

`dist/`、`.test-dist/`、`node_modules/` 是生成目录，不手改、不提交。测试使用 Node 内置的 `node:test` 和 `node:assert/strict`，新增 `tests/*.test.ts` 后必须在 `tests/all.test.ts` 中 import，否则不会被执行。测试只用临时目录，不依赖真实用户工作区，不访问外网。

## 功能地图

### 总体结构

- `src/index.ts`：宿主入口。定义配置 schema，注册记忆服务、提示词、工具、上下文注入、内置技能、脚本任务和 Worker。
- `src/client/index.tsx`：浏览器入口，只负责注册侧边栏入口和主面板；面板内部按页签拆在 `src/client/panel/`，顶层页签登记在 `src/client/panel/tabs.ts`。
- `src/host/`：只在 Node 运行；`src/client/`：只在浏览器运行，不能导入 Node 专有模块；`src/shared/`：两端共享的类型、契约与纯逻辑，不依赖任何一端专有 API，也不产生副作用。共享的评分、格式和默认值只保留一份实现，宿主和客户端都从这里引用。
- 宿主通过 Typert Remote 向客户端暴露命名空间，客户端调用集中在 `src/client/data/`。改动共享类型或远程接口时，要同时核对宿主实现、客户端调用和两侧共用的契约。
- 目前约定集中在本文件。如果某个子目录以后形成独立且较长的规则，可以在该目录放自己的 `AGENTS.md`，根文件只保留入口。

### 按功能查找

- 记忆存储（用户认知、知识、经验、日记录、事件流）：`src/host/memory/`，含各类型的读写、校验、版本号、写入日志、文件锁和目录布局；`src/host/file-base/` 是文档与 Markdown 基础层；服务入口是 `src/host/lemon-memory-service.ts`。共享格式在 `src/shared/memory.ts`、`open-loops.ts`、`open-loops-scoring.ts`、`user-cognition.ts`。用户认知更新支持整组替换 `sources`，并可显式传 `sourceDate` 保留来源日期。辅助状态单独放在 `<memoryDir>/status/views.json`（`src/host/memory/status.ts`），目前只记知识和经验的阅读数（`KnowledgeStore`/`ExperienceStore` 列表汇总、`ExperienceListOptions.minViews`），更新、废弃保留计数，真正删除才清理；旧正负向字段与“使用记录”小节不再对外返回或参与展示、搜索和统计；读取与写回时兼容已有 Markdown，写回剥离旧字段并保留历史小节原文。只有智能体的 `lemon_memory_get` 读取知识或经验详情才累加阅读数；`service.read`、面板查看、列表、搜索、后台读取和编辑更新都不增加，`LemonMemoryReadOptions` 已移除。状态账本不可读或不可写不阻断正文读取、删除与列表。阅读写入按单进程链和跨进程锁合并并原子替换，损坏账本留档为 `views.json.corrupt-*` 后重建；`tests/status.test.ts` 覆盖计数、并发、筛选、删除、工具、服务只读和不可用降级。界面显示“阅读/总阅读”，在 `src/client/panel/memory/`、`open-loops/`、`records/`、`relation/`。测试主要是 `tests/` 下的 `knowledge`、`experience`、`user`、`records`、`open-loops*`、`loop-*`、`record-plan`、`relation-graph`、`status`。
- Agent 工具、提示词与上下文注入：工具在 `src/host/agent/`（`tools.ts`、`open-loops-tools.ts`、`tool-mode.ts`、`records.ts` 等），提示词在 `prompt.ts`、`src/host/prompts.ts`、`src/host/tool-prompts.ts`，上下文组装在 `src/host/agent/context.ts` 与 `src/host/memory/context.ts`，意图规划在 `planner.ts`。`lemon_memory_list` 是只读工具，按模块分页列出全部摘要，不返回正文或文件路径，适合完整遍历；日记录按 `from`/`to` 筛日期，仅兼容 `status: "all"` 并忽略（等同不传），其他 status 值报错；`lemon_memory_search` 按关键词检索。Worker 默认可以用 `lemon_memory_list` 和 `lemon_memory_search` 等读取工具，`memory: off` 会把它们一起挡掉。界面在 `src/client/retrieval/`、`src/client/conversation/`、`src/client/token-debug/`。测试如 `agent-tools`、`open-loop-tools`、`tool-mode`、`tool-prompts`、`context`、`memory-budget`、`planner`、`retrieval-gating`、`memory-activity*`。
- 相关检索：`src/host/retrieval/`，负责分词、切分、索引、缓存、指纹、相关度计算、运行记录与诊断；关键词规则在 `src/shared/query.ts`，展示元数据在 `src/shared/retrieval.ts`。测试如 `retrieval*`、`related*`、`query`。`lemon_memory_search` 使用 OR 召回：命中任一分词即返回，再由 BM25 与标题/标签加权排序；不要改回严格 AND。自动相关记忆走独立的 relaxed 模式（OR 召回 + 覆盖度门槛），两者不要混用。面板的知识、经验、用户认知、日记录、事件流五个页签在查询非空时统一经 Remote `lemonMemory.searchEntries` 调用宿主 `searchMemoryAll`，共用同一套词法相关度排序且不套用工具的单次 50 条上限；客户端 `src/client/panel/data/usePanelSearch.ts` 负责快照、防旧响应覆盖、错误与重试，`panel-search.ts` 只按宿主命中顺序取条目并应用页签、月份或分组过滤，不再做本地子串兜底匹配。空查询保留各页签原有筛选与排序。检索逻辑必须可解释，新增或调整过滤、评分规则要有可复现的测试用例。
- 脚本任务 Job（内部名 `watchdog`）：`src/host/watchdog/` 包含生命周期注册、控制客户端、后台调度进程 `daemon/`、执行器、任务定义、状态与台账、日志、远程接口和工具；`src/host/watchdog/triggers/` 是任务自己的触发接入。契约在 `src/shared/watchdog.ts`。调度器为每次运行注入 `LEMON_WATCHDOG_SIGNAL_FILE`（本次运行专属文件路径），Job 成功退出时脚本可把 `ready` 或 `idle` 写入该文件抛出业务信号（“可继续 / 无事可做”），信号随运行记录写入台账（`WatchdogRunRow.signal`、`WatchdogJobRow.lastSignal`）；失败/超时/中断不携带信号，未知值忽略，收尾时清理信号文件。下游 Worker 或 Job 的 `job_done.on` 支持 `ready` / `idle` 条件，`success` 仍匹配所有成功运行，数组条件为“或”。Agent 的任务列表、调度状态和配置诊断统一由只读的 `lemon_work_job_list` 提供：不带 `name` 返回调度器、后台进程、运行中任务和每个任务的状态/配置问题，后台调度进程不可用时明确返回后台不可用、调度器与任务状态未知及原因，不能伪装成 0 个任务；给 `name` 返回详情；面板和远程接口仍可分别使用 `status()`/`check()`，不另设 `lemon_work_job_status`、`lemon_work_job_check` 工具。界面在 `src/client/panel/watchdog/`、`src/client/panel/schedule/`、`src/client/panel/relation/`，客户端调用在 `src/client/data/lemon-watchdog-*.ts`；Job 卡片、详情、调度面板和关系运行图会显示上游名称与触发条件（如“上游 Job「build」· 可继续或无事可做时触发”），连线文字由 `src/client/panel/relation/model.ts` 的 `relationEdgeLabel` 统一生成。测试如 `watchdog*`、`job-done`、`schedule-model`、`trigger-labels`、`relation-graph`。
- Worker：`src/host/worker/` 包含注册、服务、定义、会话、执行、运行记录、工具与远程接口；`register.ts` 接入插件生命周期，调度 leader 判定与脚本任务协作；模型目录在 `src/host/model-catalog.ts`。契约在 `src/shared/worker.ts` 和 `src/shared/model-catalog.ts`。Worker 运行记录额外固化触发上游名称与条件（`WorkerRunRecord.triggerAfter`、`triggerOn`），由 `src/host/worker/trigger-detail.ts` 的 `triggerDetailOf` 从配置或实际唤醒信号生成，并随运行中状态持久化，宿主重启补记中断时保留；旧记录没有这两个字段时面板回退到泛化触发方式。Agent 的 Worker 列表、状态和诊断统一由只读的 `lemon_work_worker_list` 提供：不带 `name` 返回列表、调度状态，并直接列出定义问题和最近运行问题的详情（支持按 `workspace` 过滤），未发现问题时摘要明确显示“未发现问题”；给 `name` 返回完整定义，不另设 `lemon_work_worker_check` 工具，服务层 `check()` 和远程接口继续保留。界面在 `src/client/panel/worker/`，客户端调用在 `src/client/data/lemon-worker-*.ts`；Worker 卡片、详情和运行记录显示上游名称与条件。测试如 `workers`、`worker-*`、`conversation`、`session-row`、`model-catalog`、`trigger-labels`。
- 触发方式：Worker 侧的引擎、解析与各类触发在 `src/host/triggers/`，通用类型在 `src/shared/trigger.ts`，展示名称在 `src/client/panel/trigger/labels.ts` 和 `src/client/panel/i18n/trigger.ts`。新增一种触发方式通常要同时改动共享类型、宿主解析与引擎、调度接入、客户端标签与文案、内置技能参考和测试；测试可参考 `trigger-engine`、`self-wake`、`job-done`、`schedule-model`。
- 配置与设置：配置 schema 和默认值在 `src/index.ts` 的 `Config`，读取整理在 `src/host/config.ts`，宿主与客户端共用的默认值和选项在 `src/shared/settings.ts`。设置在 `src/client/panel/settings/`，文案在 `src/client/panel/i18n/settings.ts` 与 `locale/`。新增配置要同时考虑默认值、校验、设置界面、中英文案、README 和测试，并兼容已有 profile。
- 工作区启用：状态契约在 `src/shared/workspace-activation.ts`，持久化、旧数据迁移、删除自动停用和变更通知在 `src/host/workspace-activation.ts`，设置文件是 `~/.dsh-superlemon/settings.json`（`LEMON_WATCHDOG_HOME` 可覆盖整个全局目录），键是归一到真实目录后的工作区路径，不写进记忆库，也不随 profile 隔离。DSH 0.4 的工作区记录不再直接带路径，`src/host/workspace-directory.ts` 通过 `workspaceRegistry`（Remote 依赖注入键是 `workspaceRegistry`，不再是旧的 `workspaces`）按 `defaultEnvironmentId` 取环境主目录并解析符号链接；旧记录仍支持 `path`，Worker 清理旧注册表时仍回退到 `resolveByPath`。同一目录的多个已登记工作区记录归并成一个空间，由 `registry.list()` 顺序中的第一条作代表；`status`/`workspaceForSession` 暴露代表工作区，任何别名 ID 都落到同一选项、启停状态和 Worker 自治空间（过滤 `.lemon/workers/*`）。新工作区默认 `unconfigured` 且不启用；已有记忆或自动化数据、但设置里没有记录的旧工作区首次读取时自动登记为启用；明确停用的记录优先于旧数据，停用只保留数据、不删除任何记忆或定义。目录缺失会在状态读取和批量对账时把原来的 `enabled: true` 原子改为 `false`；`src/host/workspace-reconcile.ts` 在插件生命周期内每 5 秒对账一次当前 profile 的工作区注册，同一目录的注册 id 全部消失（且没有其它注册指向同一路径）、连续两次确认后自动停用（过滤 Worker 自治空间），因此 DSH 删除工作区记录但保留目录也会关闭，删除同目录的一个别名但还有其它别名时不关闭，重新添加同路径仍保持停用。Worker 删除定义时通过 `findByMainDirectory` 清理同一自治空间路径下的全部工作区记录，旧注册表没有该方法时仍按 `resolveByPath` 查到的单个 id 删除。Agent 的记忆范围由 `src/host/agent/workspace.ts` 统一解析：用会话 ID 向注册表 `resolveBySession` 查归属工作区，再取该工作区的主目录；归属由会话记录决定，不按 `cwd` 猜测；会话确实没有归属或旧宿主没有该接口时才回退 `cwd`；有归属但目录解析失败或不可用时视为停用，不能退回仍有数据的 `cwd`；Lemon Worker 的有效记忆范围仍由定义所属工作区覆盖。Worker 管理工具通过注册包装器注入同一注册表，其中 `lemon_work_worker_deliverables` 也按 Agent 会话归属目录选择工作区，不跟随会话 `cwd`；只有没有 Agent 的服务层直接调用才保留 `cwd` 参数。`workspaceForSession` 对未归属、宿主不支持、目录不可用分别返回状态，已解析时返回代表工作区。`src/host/agent/tool-activation.ts` 为各 Agent 动态隐藏本插件的 `lemon_memory_*`、`lemon_open_loops_*`、`lemon_work_*` 工具并在执行前做全局兜底守卫；工具执行通过 `DshToolRunContext.workspaceRegistry` 传入同一注册表，提示词、记忆注入与相关检索、面板的写操作、Worker 与脚本任务的服务层都按同一状态判断，脚本调度和 Worker 在停用时取消在跑任务并保留中断记录。工作区弹窗只有一份实现 `src/client/panel/components/WorkspacePicker.tsx`（远程切换由 `LemonMemoryService` 的 `workspaces`/`setWorkspaceActivation` 提供），通过 `variant` 复用两个入口：面板顶部标题栏的轻量触发按钮和设置页「工作区」组的描边按钮；弹窗 portal 到 `body` 并 fixed 定位，避免被设置卡片或滚动容器裁切。弹窗里当前工作区只用高亮标记，不额外放勾选图标；标题下说明“这里只决定面板查看和操作的工作区，对话中的记忆始终自动跟随各自所属的工作区”，列表底部说明开关控制对应工作区的启停、关闭会停止其中的任务并保留已有数据。面板选中的工作区只影响面板展示与操作，不会改变对话的记忆范围，也无需自动跟随当前会话；切换当前工作区或启停当前工作区后重取目录。设置页「工作区」组的说明文案同步解释这一范围划分和启停后果（`src/client/panel/i18n/settings.ts`、`src/client/index.tsx`）。设置页入口由 `src/client/panel/settings/ui/SettingsView.tsx` 接收当前工作区与 `onWorkspaceChange` 渲染，顶部「设置」入口在 `src/client/panel/components/ModuleHeader.tsx`，齿轮和文字位于同一个中性浮起面按钮里，沿用 DSH 侧边栏「新会话」按钮的视觉语言，但采用更紧凑的标题栏尺寸：32px 高、10px 圆角、14px 齿轮图标、13px/500/20px 文字、5px 图文间距和 6px 10px 内边距；底色 `--dsw-alias-button-elevated-fill`、悬停切换为 `--dsw-alias-button-floating-hover`、`--dsw-alias-border-l3` 描边和 `--dsw-alias-label-primary` 文字，不使用蓝色实心主按钮。`components/WorkspaceEmptyState.tsx` 的未启用、已停用和不可用状态都打开同一个弹窗，工作区目录缺失时开关禁用。测试见 `tests/workspace-activation.test.ts` 和 `tests/workspace-directory.test.ts`。
- 面板外壳与通用交互：`src/client/index.tsx`、`src/client/panel/MemoryPanel.tsx`、`tabs.ts`、`sections/`、`components/`、`tip/`、`ui/` 以及 `src/client/ui/` 下的通知组件。界面文案分散在 `src/client/panel/i18n/`、各模块自己的语言文件和 `locale/zh.json`、`locale/en.json`，改动时中英文要同步。
- 内置技能：`skills/lemon-work-creator/`，由 `src/host/skills.ts` 注册，构建时复制到 `dist/skills/`。修改技能正文、参考资料或触发方式说明后，同步更新 `tests/skills.test.ts` 和相关文档。
- 构建与发布：`scripts/build.mjs` 生成 `dist/index.js`、`dist/client.js`、`dist/watchdog-daemon.js` 及分词器 wasm、内置技能；`scripts/build-options.mjs` 是共用打包选项；`scripts/dev.mjs` 负责开发监听；`scripts/test.mjs` 是测试入口；`scripts/release.mjs` 校验 `vX.Y.Z` 稳定版本标签与包名、`package.json`、`package-lock.json` 顶层和根包版本、`repository.url`、`private` 标记及 `CHANGELOG.md` 对应段落，`check` 做校验、`notes` 输出该段发布说明，只读本地文件且不访问网络。`.github/workflows/ci.yml` 在推送到 `main` 和 pull request 时用 Node 24 跑 `npm ci`、类型检查、测试与构建，只读仓库内容。`.github/workflows/release.yml` 在推送 `v*.*.*` 标签时先运行 `verify` 作业：检出完整历史，只读拉取 `origin main`，用 `git merge-base --is-ancestor "$GITHUB_SHA" FETCH_HEAD` 核对标签指向的提交已在 `main` 历史中，不满足即失败；它只申请 `contents: read`，不进入 `release` 环境也不持有 OIDC 权限。`publish` 作业以 `needs: verify` 依赖它，位于 GitHub `release` 环境（需配置 required reviewers），只申请 `contents: read` 与 `id-token: write`，升级到 npm `11.5.1` 且不设置 `registry-url` 或任何 npm token，先校验元数据与构建再以 `npm publish --provenance --access public` 经 Trusted Publishing（OIDC）发布；同一版本已由同一提交发布时跳过重复发布，被其它提交占用则失败。`github-release` 作业依赖发布成功，只申请 `contents: write`，用 `scripts/release.mjs notes` 从 CHANGELOG 提取说明并创建 GitHub Release，已存在时不改动。两个工作流的第三方 action 固定到完整 commit SHA。npm 包侧 Trusted Publisher 需配置为 GitHub 仓库 `sunxiaojie96/dsh-superlemon`、工作流 `release.yml`、环境 `release`。仓库治理配置在 GitHub 服务端：`main` 规则集当前仅禁止强制推送和删除，唯一维护者可以直接提交并推送到 `main`，不强制经过 pull request 或必需状态检查；本地提交前仍应完成类型检查和测试，构建后确认产物可用。版本标签规则集匹配 `refs/tags/v*.*.*`，只允许维护者账号创建、更新、删除，脚本和文档不能绕过或代替服务端规则。`cordis.patch.yml` 是插件 bundle patch，开发模式会临时写入重建标记，提交前要清理；`package.json` 是命令和发布清单的入口。

- Agent 输出契约：`lemon_memory_list` 的 `module` 可省略，省略时按 knowledge→experience→user→records 汇总四个模块默认未过期视图并统一分页，每行带所属模块；`status` 和 `from`/`to` 必须与 `module` 一起使用。`lemon_memory_get` 正文每节最多显示 4000 字，截断小节会给出总字数和下一次的 offset，续读只展示未完整显示过的小节。`lemon_memory_get` 读取事件流时同时返回 `priority`、`due`、`dueReason`、`nextReview`、`reporter`，与写入、复核和转组使用的 camelCase 字段一致。面向 Agent 的创建、更新、复核、转组、删除、废弃和日记录写入结果只给结果与 version，不附带内部相对路径；路径仍留在存储层和面板内部。`lemon_open_loops_focus` 末尾报告参与评分、达标和低于阈值的条数，达到 limit 上限时说明隐藏了多少条；创建和转组的条件必填写在工具及参数描述里，因为需求参数依赖 group/targetGroup，无法用顶层 required 表达。`lemon_work_job_list` 和 `lemon_work_worker_list` 即使没有任务/Worker 也返回调度状态，并解释可调度工作区必须先登记、启用且目录存在；按工作区筛选时诊断只计算该工作区。

## 开发规范

### 代码与类型

- 遵循仓库的严格 TypeScript 配置（含 `exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax`），避免 `any` 和无理由的类型断言；仅类型导入使用 `import type`。
- 沿用现有风格：两空格缩进、单引号、不写分号；源码内相对导入保留 `.ts` / `.tsx` 扩展名。
- 注释和界面文案以中文为主；工具名、错误信息、提示词和面向贡献者的名称保持两端一致。
- 改动保持小而聚焦，不顺手重构无关代码。注释解释为什么这样做、有什么隐含契约，不复述代码表面在做什么。
- 优先使用已有依赖和小范围实现。新增依赖或第三方素材要说明必要性、许可证与来源，并更新 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。许可证信息以 [LICENSE](LICENSE) 为准。

### 数据与安全边界

- 记忆是用户资产。改动数据格式时保留对已有 Markdown、frontmatter 和目录布局的兼容；写入继续走现有校验、版本检查和并发保护，不要绕过。
- 文件写入和路径处理必须留在目标工作区或插件约定的数据目录内，不要绕过 `memoryDir` 校验或宿主权限边界。工具权限档位、错误信息和预算限制属于行为契约，不能只改提示词。
- 涉及记忆数据格式、配置默认值或目录布局、工具权限或对外接口、引入新依赖等影响面较大的改动，先说明方案和影响，得到确认后再动手。按工作区启用的规则属于权限与配置默认值的一部分：改状态名、迁移规则或工具可见性时先核对这里的契约。
- `.lemon/` 可能包含个人记忆、对话摘要和运行日志，禁止提交，也不要粘贴到 issue、PR 或测试里。测试先用临时目录构造数据，并清理干净。
- 涉及子进程、持久化状态和并发的改动（Job、Worker、调度、运行记录），优先补异常路径和重启恢复场景的测试。

### 界面约定

- 同一类控件在不同面板和模块间保持同一套视觉规格：尺寸、圆角、激活态、计数和辅助文字的处理一致。主模块页签用底部指示线，筛选页签用胶囊，详情弹窗的页签可以沿用底部指示线；语义不同的控件不强行合并。
- 同一信息在一个面板里只出现一处：筛选页签已经带计数时，不在页签上方再放一组状态汇总胶囊，顶部只保留操作按钮。只有状态会影响操作安全时，才保留一条简短提示。
- 用整体表面色差、四边均匀的描边、字重、颜色或图标表达层级和选中，不做单边加粗、单边亮色描边或局部发光边。键盘焦点的 `:focus-visible` 轮廓必须保留。
- 可折叠区域在折叠状态下，点击折叠条的任意内容（文字、摘要、整行）都能展开或收起；展开后的正文里，按钮和链接等独立操作不能被整块点击拦截。
- 面向用户的说明用自然语言描述功能，例如“定时触发、文件变化时触发、上游任务完成后触发、为自己安排下一次醒来”，不要直接堆 `cron`、`file-change`、`worker-done`、`job-done`、`self-wake` 这类内部标识；配置字段、开发者参考和技能里的准确键名与取值仍保留代码化名称，方便复制和校验。

### 文档约定

- [README.md](README.md) 只介绍产品和用法：功能是什么、如何安装和上手、数据放在哪里、可信边界和运行方式。开发环境、命令、调试方法、源码结构和实现位置放在 [CONTRIBUTING.md](CONTRIBUTING.md)，README 最多保留一句参与贡献的入口。
- [CHANGELOG.md](CHANGELOG.md) 只保留各版本的发版说明，由维护者在发版时统一整理，普通改动不需要更新它。
- `docs/` 存放随包发布的文档、截图等资料。新增或修改资料时保持相对链接有效，内容脱敏，并确认会进入发布包。

## 提交规范

- 提交信息采用 Conventional Commits 风格：`<type>(<scope>): <subject>`，scope 可省略。常用 type 有 `feat`、`fix`、`docs`、`refactor`、`test`、`chore`、`perf`；scope 写功能领域，如 `memory`、`retrieval`、`agent`、`worker`、`watchdog`、`panel`、`settings`、`docs`。标题沿用仓库习惯，用英文祈使句、简短、小写开头、不加句号，例如 `fix(memory): reject stale writes on concurrent edits`、`feat(worker): add manual run from the panel`。正文说明为什么改、行为有什么变化以及验证方式；破坏性变更在 type 后加 `!`，或在正文写 `BREAKING CHANGE:`。
- 一个提交只做一件事，不混入无关的格式化或重构。每个提交都应通过 `npm run typecheck`、`npm test` 和 `npm run build`；只改文档时至少核对链接和命令是否准确。
- 不要提交生成物和本地数据：`dist/`、`.test-dist/`、`node_modules/`、`.lemon/`、`.npm-cache/`、`coverage/`、`*.log`、`*.tsbuildinfo` 等。不要提交密钥、私有路径、运行日志或任何真实用户数据。
- `main` 是唯一的长期分支，也是当前唯一维护者日常提交的目标。目前仓库没有其他协作者，允许直接从本地 `main` 提交并推送，不强制创建分支、PR 或等待远端状态检查。需要并行开发或试验时仍可使用短命分支（如 `feat/...`、`fix/...`、`docs/...`、`chore/...`），是否创建 PR 由维护者决定；无上游写权限的外部贡献者在自己的 fork 建分支并向上游发 PR。`main` 规则集仅保留禁止强制推送和删除的保护，调整协作方式时同步更新本段和 [CONTRIBUTING.md](CONTRIBUTING.md)。
- `package-lock.json` 由 npm 维护，不手工编辑；依赖变化通过 npm 更新并一并提交。
- 提交前查看 `git status` 和 `git diff`，只纳入本次任务相关的文件，不顺手提交或回退工作区里原有的改动。自动化 Agent 只在用户明确要求时执行 commit、push、打 tag 或发布；不擅自 amend 或 force-push 已推送的提交，不修改 git remote。版本号、发版说明和发布决定由维护者负责；只有维护者明确要求发版或调整标签时才创建、更新或删除版本标签，版本标签必须打在已在 `main` 历史中的确切发布提交上，不要推探测用版本标签。`v*.*.*` 标签由维护者权限保护，且 `Release` 工作流的 `verify` 会拒绝不在 `main` 历史中的提交；通过后仍需 `release` 环境人工审批，不要用本地 `npm publish` 代替这条链路（除非维护者明确要求处理失败发布）。
- 提交 PR 时说明问题背景、行为变化、验证方式和已知限制。涉及界面的改动附修改前后的截图，并说明验证过的 DSH 版本与主题。

## 验证与交付

- 新行为先补测试；缺陷修复先复现问题，再补一条修复前失败、修复后通过的回归用例。新增测试文件记得在 `tests/all.test.ts` 登记。
- 按改动类型完成验证：

| 改动类型 | 至少验证什么 |
| --- | --- |
| 文档、注释 | 核对相对链接、命令和描述与代码是否一致 |
| 代码 | `npm run typecheck`、`npm test`、`npm run build` |
| 配置、共享契约、远程接口、文案 | 除类型检查、测试和构建外，同时检查宿主、客户端、中英文案、文档和对应测试 |
| 界面、交互 | 除上述检查外，在运行中的 DSH 里实际操作验证交互和样式，附修改前后截图；单测或构建通过不代表界面已验证 |

- 没有运行的验证要在交付时如实说明原因和影响，不能用类型检查、构建或 mock 测试代替真实运行确认。
- 插件相关功能（尤其是 Agent 工具、提示词和权限）除自动化测试外，交付前还要让一个独立的 subagent 在运行中的 DSH 里做黑盒试用：只看真实暴露的工具定义，不参考源码、测试或实现，实际调用工具并报告成功、失败、卡点和歧义。直接调用源码函数、单元测试或构建通过不能替代这一层；若运行中宿主仍是旧构建，先重载到新产物再测，并把发现的问题及处理结果写入交付说明。
- 每次新增、完善或修改功能，都要在同一次改动里同步更新本文件：功能所在目录、入口、命令、规范等有变化就改对应段落，没有独立变化也要核对原有描述是否仍然准确。目录结构或贡献流程变化时，同时更新 [CONTRIBUTING.md](CONTRIBUTING.md)。功能改动没有同步更新本文件，视为未完成。
