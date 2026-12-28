# worker.yml 配置参考

一个 Worker 定义在：

```
<工作区>/.lemon/workers/<name>/worker.yml
```

`memoryDir` 可配置；默认 `.lemon`。同一工作区内目录名必须唯一；worker.yml 里的 `name` 字段不参与解析。

目录名要体现职责，不要用 `worker1`、`test`、`demo`、`tmp` 这类泛名；用户没给名字时先提议几个职责导向的名字让用户选。名字不能是中文，只允许 ASCII 字母、数字、点、下划线和短横线，最长 64 个字符，且不能以 `.yml` 结尾。

> `trigger`、`space`、`permission`、`session_workspace`、`memory`、`tools`、`model`、`timeout_minutes`、`max_runs_per_day` 会改变 Worker 的运行方式、可访问范围和成本，不是装饰。用户没说清楚时先问，不要用默认值猜。

## 最小配置

```yaml
description: 每次运行生成一句问候
enabled: true

trigger: cron
schedule: "0 9 * * *"

timeout_minutes: 30
```

目录里还需要 `Worker.md`（系统提示词）和 `task.md`（默认任务；没有本次输入时执行）。运行时会把 `task.md` 读出来，替换变量后注入为本次任务正文，模型不需要再读文件。用 `lemon_work_worker_create` 创建时会自动生成。

## 字段总表

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `name` | — | 不读取 | 写了也不生效；Worker 名以目录名为准，建议 kebab-case，同工作区唯一 |
| `description` | string | 空 | 一句话说明 |
| `enabled` | boolean | `true` | `false` 时只保留定义，不调度 |
| `trigger` | string | `cron` | `cron` / `file-change` / `worker-done` / `job-done` / `self-wake` |
| `schedule` | string | 空 | 仅 cron；5 段 cron；空表示只手动运行 |
| `watch` | object | — | 仅 file-change |
| `worker_done` | object | — | 仅 worker-done |
| `job_done` | object | — | 仅 job-done |
| `timeout_minutes` | integer | `30` | 单次运行上限，1–1440 |
| `max_runs_per_day` | integer | `0` | 每天最多触发次数，0 不限；限制自动触发，手动运行不受限 |
| `space` | string | `autonomous` | `autonomous` / `project` |
| `permission` | string | `workspace-write` | `read-only` / `workspace-write` / `danger-full-access` |
| `memory` | string / object | `read` | `read` / `readwrite` / `off`，或 `{ mode: ... }` |
| `model` | object | 继承 | `{ provider?, model? }`；两个都写才生效，不写用宿主默认 |
| `agent_preset` | string | 继承 | 指定 agent 预设 |
| `tools` | object | `{}` | `{ allow?, deny? }`，工具名数组 |
| `session_workspace` | string | `none` | `none`：不挂工作区、会话隐藏；`auto`：挂到执行空间对应工作区、可打开 |
| `session_workspace_name` | string | 空 | 与 `session_workspace: auto` 搭配 |
| `conversation` | object / boolean | `{ reuse: false, max_age_hours: null, max_runs: null, on_failure: reuse }` | 会话复用；`true` 等价于 `{ reuse: true }`，见「conversation（会话复用）」 |
| `system_prompt_file` | string | `Worker.md` | 一般不改 |
| `task_file` | string | `task.md` | 一般不改 |
| `skills_dir` | string | `skills` | 一般不改 |

未知字段会被忽略，不会报错；拼写错误会静默失效，改完用 `lemon_work_worker_list` 确认。

### 头像

用户头像不是写在 `worker.yml` 里的，而是 Worker 目录下的文件：

```
.lemon/workers/<name>/worker.png | worker.jpg | worker.jpeg | worker.webp | worker.gif | worker.svg
```

- 读取优先级：`png` → `jpg` → `jpeg` → `webp` → `gif` → `svg`；取第一个普通文件，符号链接跳过。
- 创建/修改 Worker 时不需要处理头像文件，也不要用占位图；交给用户在面板上传即可。
- 面板“选择推荐头像”会从 `assets/worker-imgs/` 内置头像里选一个 id 写入 `worker.yml` 的 `avatar`；“上传头像”会校验格式和大小后原子写入，并清掉其它格式的旧文件，优先于推荐头像；选择新的推荐头像并保存会替换上传的文件头像；恢复默认只删掉文件头像，没有内置头像时由界面显示图标。
- 大小上限：普通图片 2 MB，SVG 512 KB。SVG 会拒绝 `<script>`、`<foreignObject>`、`javascript:` 和 `on*=`。
- 头像内容只在读取时以 data URL 返回，不写进 `runs.jsonl` 或 state；文件更新后版本号变化，面板会重新加载。

## 触发方式

Worker 支持全部五种触发；job 只支持除 `self-wake` 外的四种。上下游类型决定下游用哪个触发：

| 下游 | 上游 | 用哪个触发 | `after` 写 |
|---|---|---|---|
| Worker | Worker | `worker-done` | Worker 名 |
| Worker | job | `job-done` | job 名 |
| job | Worker | `worker-done` | Worker 名 |
| job | job | `job-done` | job 名 |

触发条件满足后，还要过启动检查：全局并发已满、上一次还没结束、可用内存低于阈值、没启用或有配置问题，都会跳过本轮。cron 到点就算消费掉，被挡下不补；另外四种启动不成功会留着下一轮再看。

调度跑在后台 daemon 里，最早连上的宿主负责 Worker 调度；最后一个宿主断开约 30 秒后 daemon 退出，运行中的任务最多再等 60 秒。

### cron

```yaml
trigger: cron
schedule: "*/15 * * * *"
```

- 5 段：分 时 日 月 周；本地时区；没有秒。
- 每个分钟窗口最多一次；上一轮未结束会跳过，不排队。
- 错过的分钟不补跑；宿主重启后只处理当前分钟。
- `schedule: ""` 等价于“只手动运行”。
- Worker 调度 tick 约 20 秒，实际启动时间可能比整点晚几秒到二十几秒。
- 常用：`0 9 * * *`（每天 9 点）、`*/30 * * * *`（每 30 分钟）、`0 9 * * 1-5`（工作日 9 点）。

### file-change

```yaml
trigger: file-change
watch:
  path: inbox
  recursive: false
  patterns: ["*.csv", "*.md"]
  ignore: ["*.tmp", "processed/*"]
  settle_seconds: 60
```

字段：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `path` | 必填 | 相对工作区根，或绝对路径 |
| `recursive` | `false` | 是否递归子目录 |
| `patterns` | `[]` | 只看匹配的文件；同时匹配相对路径和文件名 |
| `ignore` | `[]` | 排除匹配的文件/目录；同时匹配相对路径和文件名 |
| `settle_seconds` | `60` | 最后一次变化后稳定多久才触发；0–3600 |

行为：

- 第一次看到路径只建基线，不补跑历史文件。
- 指纹只看文件元数据（大小、mtimeNs、inode）；内容变了但元数据完全没变，检测不到。
- 路径消失也算一次变化。
- 从最后一次变化起等 `settle_seconds`，不是从第一次变化起等。
- 超过 10000 个条目会截断扫描并标记；不要监听整个大工作区。
- `patterns` / `ignore` 使用 glob，同时匹配相对路径和文件名；`*.md` 会匹配所有被扫描到的 `.md`，要限制子目录用 `sub/*.md`。
- Worker 每约 20 秒调度一次；`settle_seconds` 从探测到变化起算，实际延迟约 20 秒 + settle 的余量。

### worker-done

```yaml
trigger: worker-done
worker_done:
  after: upstream-worker
  on: success
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `after` | 必填 | 同一工作区的上游 Worker 名；不能是自己 |
| `on` | `success` | `success` / `failure` / `any` |

结果映射：

- `success`：`success`、`no_work`
- `failure`：`failure`、`timeout`、`error`、`interrupted`
- `any`：全部

行为：

- 第一次只建基线，不补跑上游历史运行。
- 两个 tick 之间上游跑了多次，只取最新一条匹配结果。
- 上游运行结束写 `runs.jsonl`，下游在 Worker tick（约 20 秒）内发现。
- 上游必须存在，否则 `lemon_work_worker_list` 会报问题，任务不可运行。

### job-done

```yaml
trigger: job-done
job_done:
  after: fetch-data
  on: [success, failure]
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `after` | 必填 | 同一工作区的脚本 job 名 |
| `on` | `success` | 一个条件或条件数组 |

条件：`success` / `failure` / `timeout` / `error` / `interrupted` / `ready` / `idle` / `unsuccessful` / `any`。

注意：这里按值精确匹配，`failure` 只匹配 failure，不含 timeout/error/interrupted；要让超时也触发，写 `on: [failure, timeout]`。（这与 worker-done 的 `on: failure` 语义相反，后者包含超时。）

`ready` / `idle` 是上游 job 成功退出时写入 `LEMON_WATCHDOG_SIGNAL_FILE` 指向文件的业务信号：`ready` 表示有下一步可做，`idle` 表示无事可做。`on: success` 仍匹配所有成功运行；`on: ready` 只匹配带 `ready` 信号的成功运行，`on: idle` 只匹配带 `idle` 信号的成功运行。失败/超时/中断的运行不携带信号。

行为：

- 上游 job 必须存在，否则报问题。
- 读的是 job 的台账（ledger），不是队列。
- `success` 只表示退出码 0；数据是否可用要 Worker 自己判断。脚本能判断“有没有下一步”时，让它抛出 `ready` / `idle` 信号，Worker 用 `on: ready` 或 `on: idle` 条件触发。
- 适合“脚本抓数据，AI 做分析/写报告”。

### self-wake

```yaml
trigger: self-wake
```

没有固定时间表。**`Worker.md` 必须写清本轮结束后是否调用 `lemon_work_worker_wake`**；只写“完成任务”通常会让模型直接结束，不会再醒。是否调用 `lemon_work_worker_report` 与安排下一次无关，按场景另行约定，不要求每轮都汇报。两种安排方式：

1. 创建时传 `initial_wake`：

```json
{
  "name": "watcher",
  "trigger": "self-wake",
  "initial_wake": {
    "after_seconds": 300,
    "reason": "10 分钟后再检查一次"
  }
}
```

2. 运行中由 Worker 调 `lemon_work_worker_wake`：

```json
{ "after_seconds": 300, "reason": "等构建完成" }
```

或等上游 Worker：

```json
{ "after_worker": "builder", "on": "success" }
```

限制：

- `after_seconds` 60–2592000（30 天）。
- 一次只能有一个计划，再设会覆盖。
- `expires_in_seconds` 默认 7 天，只对 `after_worker` 有效。
- 只能对自己设置，不能等自己。
- 可以 `{ "cancel": true }` 取消。

## 运行环境

### space

- `autonomous`（默认）：执行目录是 `.lemon/workers/<name>/workspace/`；适合大多数“整理/分析/写报告”任务。
- `project`：执行目录是工作区根；适合需要直接读写项目文件的任务，权限要相应放开。

`autonomous` 空间是隔离的，不要假设项目根目录的文件可直接读写；需要项目文件时用 `project` 或明确路径。

### permission

- `read-only`：只读；适合检查、汇总、分析。
- `workspace-write`（默认）：可写工作区/自主空间；适合生成报告、整理文件。
- `danger-full-access`：可写任意路径；只在确实需要时使用，先验证再放开。

### memory

- `read`（默认）：可搜索/读取记忆，不能写普通记忆；仍可使用卡点上报、交付物、report。
- `readwrite`：可写知识、经验、用户认知、日记等。
- `off`：记忆工具全部禁用。

需要 Worker 自己沉淀长期知识时用 `readwrite`；只是读背景用 `read` 就够。

### tools

```yaml
tools:
  allow: ["read", "bash", "lemon_work_worker_report", "lemon_work_worker_deliverables"]
  # 或
  deny: ["bash"]
```

- `allow` 非空时优先，只保留列出的宿主内置或全局工具；名称按当前宿主实际暴露的工具填写（例如 `read`、`write`、`edit`、`apply_patch`、`bash`、`glob`、`grep`、`web_search`）。DSH 0.4 会在列出未知的 inherited 工具名时拒绝启动，`run_code` 也不能写进 `allow` 或 `deny`。
- 否则按默认限制：deny 脚本 job 管理、Worker 管理、记忆写工具（取决于 memory 模式），再合并 `deny`。
- `lemon_work_worker_report`、`lemon_work_worker_raise_blocker` 和只在 self-wake Worker 上注册的 `lemon_work_worker_wake` 是运行通道，由插件直接注册在 Worker 自己的作用域里，不受 `allow` / `deny` 过滤；旧配置里把它们写在 `allow` 中仍然兼容（会被忽略，不会报未知工具）。普通 Worker 和主会话看不到 `lemon_work_worker_wake`。
- `lemon_work_worker_deliverables` 是全局只读工具，需要列在 `allow` 里才会在显式白名单下保留。
- 不要为了省事直接 allow 全部管理工具；Worker 不应该创建/删除其它 Worker 或 job。

### session_workspace

- `none`（默认）：不挂工作区，会话隐藏；运行结束后 session id 记进 `runs.jsonl`。
- `auto`：挂到执行空间对应的工作区，可打开；适合需要延续上下文的场景。
- `session_workspace_name` 与 `auto` 搭配；不写则用默认命名。

### conversation（会话复用）

```yaml
conversation:
  reuse: true
  max_age_hours: 72
  max_runs: 20
  on_failure: fresh
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `reuse` | `false` | 是否复用会话；`true` 时下一次接着上一次的对话历史跑 |
| `max_age_hours` | 不限 | 从会话创建时算，超过就新建 |
| `max_runs` | 不限 | 同一会话最多跑多少次（含失败和超时），超过就新建 |
| `on_failure` | `reuse` | `fresh`：任一次运行失败后，下一轮强制新建 |

- `conversation: true` 等价于 `{ reuse: true }`，只开复用。
- 复用时恢复的是对话历史；`Worker.md` 作为系统提示词每轮重新挂上，改了下一轮生效；本次任务作为新消息追加进同一段对话。
- 会话快照记在 `.lemon/runtime/workers/state.json`，会话本身由 dsh-agent 持久化。
- 以下情况无法复用，会新建：超过时限或次数、运行失败且 `on_failure: fresh`、会话已归档、会话状态缺失或损坏、恢复失败（包括用户在界面里正打开这个会话、写句柄被占用）。
- 需要跨轮记住判断结果、跟踪一个长期对象时再开；一次性汇总、每次独立的任务用默认新建即可，历史越长每轮越贵。

## 校验和排错

```text
lemon_work_worker_list      # 列表、状态和问题详情（定义 / 运行 两类）；给 name 看完整定义
lemon_work_worker_run_history      # 最近运行记录
```

常见 `problems`：

- `schedule` 不是 5 段 cron，或永远不会命中。
- `trigger: worker-done` 的 `after` 找不到/等于自己。
- `trigger: job-done` 的 `after` 找不到对应 job。
- `watch.path` 为空或路径解析失败。
- `Watch` 的 `settle_seconds` 不在 0–3600。
- `space` / `permission` / `memory` 写了不认识的值。
- `tools` 不是对象，或 allow/deny 不是字符串数组。

定义有问题时 Worker 不可运行；先修 `problems`，不要反复手动运行。

## 配置文件示例

### 每日摘要

```yaml
description: 每天汇总仓库变更
enabled: true
trigger: cron
schedule: "0 9 * * *"
timeout_minutes: 30
max_runs_per_day: 1
space: project
permission: read-only
memory: read
```

### 收件箱分类

```yaml
description: 新文件到达后分类并生成待办
enabled: true
trigger: file-change
watch:
  path: inbox
  recursive: false
  patterns: ["*.md", "*.txt"]
  ignore: ["*.tmp"]
  settle_seconds: 60
timeout_minutes: 20
space: autonomous
permission: workspace-write
memory: read
```

### 上游完成后写报告

```yaml
description: 上游抓取完成后写分析报告
enabled: true
trigger: worker-done
worker_done:
  after: data-fetcher
  on: success
timeout_minutes: 30
space: autonomous
permission: workspace-write
memory: read
```

### 脚本完成后分析

```yaml
description: 指标脚本完成后分析异常
enabled: true
trigger: job-done
job_done:
  after: fetch-metrics
  on: [success, failure]
timeout_minutes: 20
space: autonomous
permission: workspace-write
memory: read
```

### 自我轮询

```yaml
description: 等构建完成后检查结果
enabled: true
trigger: self-wake
timeout_minutes: 15
space: autonomous
permission: read-only
memory: read
```
