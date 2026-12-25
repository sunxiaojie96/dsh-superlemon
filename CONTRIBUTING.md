# 参与贡献

感谢你愿意改进 Super Lemon。无论是缺陷报告、文档修正、兼容性反馈还是功能提交，都欢迎先开 issue 讨论。

## 开始之前

- 提交缺陷前，请先搜索现有 issue，确认不是重复问题；并提供 DSH 版本、插件版本、Node.js 版本、复现步骤和已脱敏的日志或截图。
- 较大的功能、数据结构变更或新工具，请先开 issue 说明使用场景和方案，避免完成大量实现后才发现方向不合适。
- 一个提交或 pull request 尽量只解决一个问题。不要混入与主题无关的格式化或重构，不要提交个人 `.lemon` 数据、模型密钥、私有路径或运行日志。
- 使用 AI 辅助完成贡献是可以的，但提交者需要对改动负责：理解代码、验证行为，并在 PR 中如实说明测试方式和 AI 参与程度。

## 分支与协作

仓库只长期保留 `main` 这一个分支，并保持它随时可发布。目前仓库只有唯一维护者，日常改动可以直接在 `main` 上提交并推送，不强制创建分支或 PR。需要并行开发或试验时，也可以从最新的 `main` 建 `feat/...`、`fix/...`、`docs/...` 或 `chore/...` 短命分支，完成后合入 `main` 并删除临时分支。没有上游写权限的外部贡献者在自己的 fork 里建同样的临时分支，再向上游 `main` 发起 PR。

`main` 和版本标签由 GitHub 的 active ruleset 保护：

- `main` 当前仅禁止强制推送和删除，唯一维护者可以直接推送，不要求 pull request 或必需状态检查。CI 仍会在推送到 `main` 时运行，维护者应在推送前本地完成类型检查、测试和构建。这不代表外部贡献不需要维护者审查；增加协作者后可以再按需要恢复 PR 和审批要求。
- 匹配 `refs/tags/v*.*.*` 的版本标签只允许仓库维护者创建、更新和删除。版本标签是发布凭据，不要为了试玩或标记临时提交而创建，也不要转发维护者的凭据给他人。
- 保护规则在 GitHub 服务端生效，本地钩子是额外的检查而不能替代它；规则本身不代替本地 `typecheck`、测试、构建和文档同步。维护者需要调整保护时，应同步更新本节和 [AGENTS.md](AGENTS.md)。

## 开发环境

需要 Node.js `>= 22` 和 npm `10.9.4`。仓库提交 `package-lock.json`，由 npm `10.9.4` 维护，请使用 npm 安装依赖：

```bash
npm ci
npm run typecheck
npm test
npm run build
```

| 命令 | 作用 |
| --- | --- |
| `npm run typecheck` | 对 `src/`、`tests/` 做严格 TypeScript 类型检查，不产出文件 |
| `npm test` | 用 esbuild 打包测试入口，再以 Node 内置测试运行器串行执行 |
| `npm run build` | 清理并生成 `dist/index.js`、`dist/client.js`、`dist/watchdog-daemon.js`、分词器 wasm 和内置技能 |
| `npm run release:check -- vX.Y.Z` | 只读校验版本标签、包版本、lockfile 与 CHANGELOG 是否一致，并确认发布所需元数据齐全 |
| `npm run dev` | 监听源码、locale 和插件图标，增量更新 `dist/` 并通知运行中的 DSH 热更新 |
| `npm pack --dry-run` | 检查实际会进入 npm 发布包的文件 |

`dist/`、`.test-dist/` 和 `node_modules/` 都是生成目录，不需要手动编辑或提交。`tests/all.test.ts` 是测试入口，**新增 `tests/*.test.ts` 后要在这里 import**，否则 `npm test` 不会执行它。测试应使用临时目录，不依赖真实用户工作区，也不访问外网。

### DSH 兼容性

升级 DSH 时，请先对齐相关依赖并完成类型检查、测试、构建和界面验证，再放宽 `package.json` 中 `engines.dsh` 的版本范围。

### 验证发布包

`npm pack --dry-run` 只检查清单。发版前还应实际打包，并在隔离的 `DSH_HOME` 和临时 profile 中安装，不要改动日常使用的 profile。下面假设当前 DSH CLI 可从 `dsh` 调用：

```bash
TMP=$(mktemp -d)
npm pack --pack-destination "$TMP"
DSH_HOME="$TMP/home" dsh plugin --profile smoke add "$TMP"/dsh-superlemon-*.tgz
DSH_HOME="$TMP/home" dsh --profile smoke --dump-config
```

确认安装成功、组合配置包含 `dsh-superlemon`，并检查发布包内有 [docs](docs/README.md) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)、没有本机配置或构建缓存。再在隔离 profile 中短暂启动 Web 版，确认进程不报错并实际输出监听地址后正常退出。`pnpm` 在独立 profile 中可能提示宿主提供的 peer dependencies 未安装，这是安装器视角的警告；是否能在目标 DSH 版本中正常加载，仍以实际启动结果为准。不要把带访问令牌的启动日志提交到仓库或粘贴到 issue。

### 发布新版本

版本号、[CHANGELOG.md](CHANGELOG.md) 和是否发版由维护者决定。发布只通过推送 `vX.Y.Z` 形式的版本标签触发 [Release 工作流](.github/workflows/release.yml)，不要在本地执行 `npm publish`。日常提交和 pull request 由 [CI 工作流](.github/workflows/ci.yml) 使用 Node.js 24 执行 `npm ci`、类型检查、测试和构建。Release 工作流的第一个作业先校验标签指向的提交是否在 `main` 的历史中；不在历史中的标签会在审批和发布之前直接失败。

首次使用前需要维护者在仓库和 npm 完成两项配置：

1. 在 GitHub 仓库的 **Settings → Environments** 新建名为 `release` 的环境，并添加 **Required reviewers**（至少一位维护者）。审批开关在 GitHub 上，不在代码里；没有配置必需审批人时，标签触发的发布作业可能直接运行。
2. 在 npmjs.com 打开 `dsh-superlemon` 包的 **Settings → Trusted publishing**，选择 **GitHub Actions**，填写 Owner `sunxiaojie96`、Repository `dsh-superlemon`、Workflow filename `release.yml`、Environment name `release`。npm 只允许已经存在于 registry 的包配置 Trusted Publisher。

发布作业不读取 `NPM_TOKEN` 或仓库 Secret，也不需要设置 `registry-url`：它使用 GitHub 签发的短期身份令牌换取 npm 发布凭据，自动生成 provenance 证明。请移除仓库里旧的 npm 发布 token，不要把它重新加回工作流。

正常发版流程：

1. 从最新的 `main` 开始（需要并行时可以建一个短命的发布分支），更新版本并写入对应版本的发布说明。`release.mjs` 只接受稳定的 `X.Y.Z` 版本，标签必须与 `package.json` 完全一致：

   ```bash
   npm version 0.0.2 --no-git-tag-version
   # 编辑 CHANGELOG.md，新增 "## [0.0.2] - YYYY-MM-DD" 非空段落
   npm run release:check -- v0.0.2
   npm run typecheck
   npm test
   npm run build
   ```

   校验会核对 `package.json` 的包名、版本、非 `private` 和 `repository.url`，`package-lock.json` 的顶层版本与根包版本，以及 CHANGELOG 中唯一且非空的对应段落。需要发布新版本时同时更新 `package.json` 和 `package-lock.json`，不要手改 lockfile。建议按上一节先在临时目录验证一次实际打包结果。
2. 提交版本号和发布说明并推送到 `main`（需要审阅时可以通过一个聚焦的 pull request 合入），确认 `main` 上的 CI 通过。然后对确切的发布提交（该提交必须已在 `main` 的历史中）打带注释的标签并只推送这个标签：

   ```bash
   git tag -a v0.0.2 -m "SuperLemon v0.0.2"
   git push origin v0.0.2
   ```

3. 在 GitHub Actions 打开 `Release` 运行，确认第一个作业 `Verify tag is on main` 通过：它会获取完整的 `main` 历史，并用 `git merge-base --is-ancestor` 核对标签指向的提交。随后在 `release` 环境审批卡片中确认标签与提交后再批准。发布作业会再次校验元数据，安装依赖、类型检查、运行测试和构建，然后用 npm `11.5.1`（满足 Trusted Publishing 的最低要求）执行 `npm publish --provenance --access public`。发布成功后，另一个仅有仓库内容写权限的作业会用 `CHANGELOG.md` 对应段落创建 GitHub Release。
4. 核对 npm 包页面的版本、provenance 证明和 GitHub Releases 页面。也可用 `npm view dsh-superlemon@0.0.2 version gitHead dist.tarball` 核对版本、来源提交和压缩包地址。

工作流可以安全重跑：`main` 历史校验每次都会重新执行；若 npm 上的同一版本已由当前提交发布，会跳过重复发布；若该版本由其它提交发布则直接失败，不会覆盖，此时应提升版本号重新发布。GitHub Release 已存在时保留原内容。若发布在 npm 成功后、创建 Release 前中断，重新运行同一标签的流程即可补齐。缺少审批配置、Trusted Publisher 字段不一致或 npm 权限不足时，工作流会在发布步骤失败，不会改用长期 token 兜底。

### 在运行中的 DSH 里调试

`npm run dev` 需要当前 profile 已通过 `link:` 引用本目录，并且宿主启用了 `dsh-client-hmr` 与 `dsh-hmr`。浏览器半边产物更新后会由客户端 HMR 自动替换；宿主半边更新后，脚本会在 `cordis.patch.yml` 顶部写入 `# dev rebuild #...` 注释来触发 profile 重组合，因此开发期间该文件会出现在 `git status` 中。提交前请移除这类本地时间戳标记，并只保留 patch 本身需要的内容；释放调试端口或运行 `Ctrl+C` 停止开发进程。完成后建议再执行一次 `npm run build`，确认干净构建成功。

## 改哪里

| 位置 | 职责 | 注意事项 |
| --- | --- | --- |
| `src/index.ts` | 宿主入口、配置 schema、服务与工具注册 | 新增配置要同时考虑默认值、校验、设置界面、README 和测试；兼容旧 profile |
| `src/host/memory/` | 五类记忆与事件流的读写、校验、版本号、写入日志 | 记忆是用户资产；改动数据格式时保留对已有 Markdown 和 frontmatter 的兼容 |
| `src/host/retrieval/` | 分词、索引、相关检索、运行历史 | 检索逻辑必须可解释，新增过滤或评分规则要有可复现的测试用例 |
| `src/host/agent/` | Agent 工具、提示词、上下文注入 | 工具权限档位、错误信息和预算限制属于行为契约，不能只改提示词 |
| `src/host/worker/`、`src/host/watchdog/` | Worker 与脚本任务的定义、调度、执行和恢复 | 涉及子进程、持久化状态和并发，优先补异常与重启场景测试 |
| `src/shared/` | 可共享的数据契约、路径和纯逻辑 | 保持无副作用，不依赖 Node 或浏览器专有 API |
| `src/client/` | 浏览器半边：面板、设置页、对话内视图 | 不要导入只能在 Node 运行的文件；界面文案同步更新 `locale/zh.json` 与 `locale/en.json` |
| `skills/` | 内置技能及其参考资料 | 构建会原样复制到 `dist/skills`；修改后更新技能测试与必要的说明 |
| `docs/` | 随包发布的多语言文档、截图等资料 | 遵守 [文档约定](docs/README.md)；新增文件要相对链接有效、脱敏并确认进入发布包 |
| `tests/` | 自动化测试和 fixture | 新行为先补测试；缺陷修复附带回归用例 |
| `scripts/` | 构建、测试、开发脚本与发版元数据校验 | 修改脚本后同时核对 `package.json` 的命令入口与贡献指南；`release.mjs` 不访问网络、不改写仓库文件 |

上下文注入的打分、预算和去重规则主要位于 `src/host/retrieval/`、`src/host/memory/context.ts` 和 `src/host/agent/context.ts`；调整实现时请同步核对用户可见的行为说明和测试。

### 编码约定

- 遵循现有 TypeScript 严格配置（含 `exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`），避免无理由的类型断言和 `any`。
- 沿用现有风格：两空格缩进、单引号、不写分号，源码内相对导入保留 `.ts` / `.tsx` 扩展名。
- 注释和用户界面以中文为主；对贡献者或 Agent 可见的提示词、错误信息和名称要保持一致。
- 文件写入和路径处理必须留在目标工作区或插件约定的数据目录内，不要绕过 `memoryDir` 校验或宿主权限边界。
- 涉及界面或交互的改动，请在交付说明或 PR 中附上修改前后的截图，并说明测试过的 DSH 版本与主题。
- 新增依赖或第三方素材时，请说明必要性、许可证与来源，并更新 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；优先使用已有依赖或小范围实现。

## 提交与评审

仓库维护者当前可以直接向 `main` 提交；以下流程面向没有写权限的外部贡献者以及可选的 PR。

1. Fork 仓库并从默认分支创建主题分支。
2. 提交小而清晰的 commit，说明改了什么以及为什么改；可以采用 Conventional Commits 风格，但不强制。
3. 推送前至少运行 `npm run typecheck`、`npm test`、`npm run build`；文档改动也请检查相对链接和命令是否准确。
4. 在 PR 中写明问题背景、行为变化、验证方式和已知限制。[CHANGELOG.md](CHANGELOG.md) 只保留各版本的发版说明，由维护者在发版时统一整理，普通 PR 不需要更新它。
5. 维护者会尽快查看；评审意见可能需要几轮修改。合并前请解决冲突并保持工作区干净。

提交贡献即表示你同意按项目的 [MIT License](LICENSE) 发布该贡献，并确认自己有权提交相关内容。第三方素材不能仅因被提交到本仓库就自动适用项目许可证，请如实标注来源和授权状态。

## 安全问题

不要在公开 issue 或 PR 中披露漏洞细节、利用代码或未脱敏的记忆内容，请按 [SECURITY.md](SECURITY.md) 私下报告。一般使用问题、功能建议和许可证疑问可以使用公开 issue。
