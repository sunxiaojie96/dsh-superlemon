# 参与贡献

感谢你愿意改进 Super Lemon。无论是缺陷报告、文档修正、兼容性反馈还是功能提交，都欢迎先开 issue 讨论。

## 开始之前

- 提交缺陷前，请先搜索现有 issue，确认不是重复问题；并提供 DSH 版本、插件版本、Node.js 版本、复现步骤和已脱敏的日志或截图。
- 较大的功能、数据结构变更或新工具，请先开 issue 说明使用场景和方案，避免完成大量实现后才发现方向不合适。
- 一个 pull request 尽量只解决一个问题。不要混入与主题无关的格式化或重构，不要提交个人 `.lemon` 数据、模型密钥、私有路径或运行日志。
- 使用 AI 辅助完成贡献是可以的，但提交者需要对改动负责：理解代码、验证行为，并在 PR 中如实说明测试方式和 AI 参与程度。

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
| `scripts/` | 构建、测试、开发与发布验证脚本 | 修改脚本后同时核对 `package.json` 的命令入口与贡献指南 |

上下文注入的打分、预算和去重规则主要位于 `src/host/retrieval/`、`src/host/memory/context.ts` 和 `src/host/agent/context.ts`；调整实现时请同步核对用户可见的行为说明和测试。

### 编码约定

- 遵循现有 TypeScript 严格配置（含 `exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`），避免无理由的类型断言和 `any`。
- 沿用现有风格：两空格缩进、单引号、不写分号，源码内相对导入保留 `.ts` / `.tsx` 扩展名。
- 注释和用户界面以中文为主；对贡献者或 Agent 可见的提示词、错误信息和名称要保持一致。
- 文件写入和路径处理必须留在目标工作区或插件约定的数据目录内，不要绕过 `memoryDir` 校验或宿主权限边界。
- 涉及界面或交互的改动，请在 PR 中附上修改前后的截图，并说明测试过的 DSH 版本与主题。
- 新增依赖或第三方素材时，请说明必要性、许可证与来源，并更新 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)；优先使用已有依赖或小范围实现。

## 提交与评审

1. Fork 仓库并从默认分支创建主题分支。
2. 提交小而清晰的 commit，说明改了什么以及为什么改；可以采用 Conventional Commits 风格，但不强制。
3. 推送前至少运行 `npm run typecheck`、`npm test`、`npm run build`；文档改动也请检查相对链接和命令是否准确。
4. 在 PR 中写明问题背景、行为变化、验证方式和已知限制。[CHANGELOG.md](CHANGELOG.md) 只保留各版本的发版说明，由维护者在发版时统一整理，普通 PR 不需要更新它。
5. 维护者会尽快查看；评审意见可能需要几轮修改。合并前请解决冲突并保持工作区干净。

提交贡献即表示你同意按项目的 [MIT License](LICENSE) 发布该贡献，并确认自己有权提交相关内容。第三方素材不能仅因被提交到本仓库就自动适用项目许可证，请如实标注来源和授权状态。

## 安全问题

不要在公开 issue 或 PR 中披露漏洞细节、利用代码或未脱敏的记忆内容，请按 [SECURITY.md](SECURITY.md) 私下报告。一般使用问题、功能建议和许可证疑问可以使用公开 issue。
