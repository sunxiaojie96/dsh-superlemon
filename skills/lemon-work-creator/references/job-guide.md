# 脚本 job：定义、触发和运行

脚本 job 是 dsh-superlemon 的另一条自动化线：**到点或事件发生时，后台调度器启动一个固定命令**，看退出码、写日志和台账。它不启动 AI，不做判断，也不写报告。

一句话：**Worker 管“到点判断”，job 管“到点执行”。**

## 放在哪

```
<工作区>/.lemon/jobs/<name>/
  job.yml     # 任务定义
  run.sh      # 可选；lemon_work_job_create 默认生成
```

- 目录名就是任务名；`job.yml` 里的 `name` 不参与解析。
- 同一个工作区内任务名唯一，建议用 kebab-case。
- 修改 `job.yml` 后调度器会自动发现，不需要重启宿主。

## 产物和中间文件放哪

- 产物（生成的数据、报告、导出文件）写到这个 job 自己的 `output/`；
- 中间文件写到 `work/`，任务结束能删就删；
- 不要写到工作区根或 `.lemon/runtime/`：那里只放日志、状态和调度数据，可能被当成运行期数据清理；
- 下游要读结果时，直接读这个 job 的 `output/`，把路径写进日志或上游报告，不要约定共享目录；
- 长期运行要自己定保留策略，例如只留最近 N 份，旧文件移到 `output/archive/`。

## 最小 cron job

```yaml
description: 每天备份数据库

trigger: cron
schedule: "0 3 * * *"

command: bash scripts/backup.sh --full
timeout_minutes: 30
enabled: true
```

`command` 的第一个参数可以是工作区内的相对路径，也可以是 `PATH` 里的可执行文件。

## 字段

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `description` | 空 | 一句话说明，面板和工具会显示 |
| `trigger` | `cron` | `cron` / `file-change` / `worker-done` / `job-done` |
| `schedule` | cron 必填 | 5 段 cron：分 时 日 月 周；没有秒 |
| `watch` | — | 仅 file-change：`path`、`recursive`、`patterns`、`ignore`、`settle_seconds` |
| `worker_done` | — | 仅 worker-done：`after` 上游 Worker 名，`on` 默认 `success` |
| `job_done` | — | 仅 job-done：`after` 上游 job 名，`on` 默认 `success`，可写数组；支持业务信号 `ready` / `idle` |
| `command` | 必填 | 命令和参数；不经过 shell |
| `timeout_minutes` | `10` | 1–1440；超时会杀掉整个进程组 |
| `enabled` | `true` | `false` 时仍显示，但不触发 |
| `alert_on_failure` | `true` | 失败标记；当前没有独立通知通道，失败看台账/日志 |

job 支持四种触发：`cron`、`file-change`、`worker-done`、`job-done`；**不支持 `self-wake`**，它只属于 Worker。job 可以等 job（`job-done`），也可以等 Worker（`worker-done`）。

## 触发方式

job 可以等上游 Worker（`worker-done`），也可以等上游 job（`job-done`）；`self-wake` 只属于 Worker。

| 下游 | 上游 | 触发 | `after` 写 |
| --- | --- | --- | --- |
| job | Worker | `worker-done` | Worker 名 |
| job | job | `job-done` | job 名 |
| Worker | job | `job-done` | job 名 |

- 默认只等成功；等失败要显式写 `on: failure` 或数组。
- 上下游必须在同一工作区；名字写错不会报错，任务会一直等（`job_done` 指向自己除外）。
- 首次只建水位，不补跑历史；停机期间完成的，重启后按水位补一次。

### cron

```yaml
trigger: cron
schedule: "*/10 * * * *"
```

- 每个分钟窗口最多一次；上一轮没结束就跳过，不排队。
- 错过的分钟不补跑；宿主/daemon 恢复后只处理当前分钟。
- `schedule: ""` 表示只手动运行；用 `lemon_work_job_create` 创建时 schedule 必填，只手动运行的 job 直接写 `job.yml`。

### file-change

```yaml
trigger: file-change
watch:
  path: inbox
  recursive: false
  patterns: ["*.csv"]
  ignore: ["*.tmp", "processed/*"]
  settle_seconds: 60
```

- `path` 相对工作区根，或写绝对路径。
- 第一次看到路径只建基线，不补跑已有文件。
- 默认不递归；`patterns`/`ignore` 同时匹配相对路径和文件名。
- 指纹只看元数据（大小、mtime、inode）；从最后一次变化起等 `settle_seconds` 才触发，默认 60 秒。
- 目录条目上限 10000；大目录不要递归监听整个工作区。

### worker-done

```yaml
trigger: worker-done
worker_done:
  after: report-writer
  on: success
```

`on` 的映射与 Worker 的 worker-done 一致：`success` 含 `no_work`，`failure` 含 `timeout`/`error`/`interrupted`。注意 job 的 `worker-done` 只等 Worker；等上游 job 用 `job-done`，其 `on` 按值精确匹配。

- 等同一工作区的上游 Worker 运行结束，读它的 `runs.jsonl`。
- `on`：`success`（含 success/no_work）、`failure`（含 failure/timeout/error/interrupted）、`any`。
- 第一次只建基线，不补跑历史；两次探测之间多次运行只取最新匹配。
- `after` 写错不会立刻报错，任务会一直等；先确认上游 Worker 存在。

### job-done

```yaml
trigger: job-done
job_done:
  after: fetch-metrics
  on: [success, failure]
```

- 等同一工作区的上游 job 运行结束，读 watchdog 的 `ledger/jobs`（带 runId/outcome/ts）。
- `on` 按值精确匹配：`success` / `failure` / `timeout` / `error` / `interrupted` / `ready` / `idle` / `unsuccessful`（四种非成功简写）/ `any`；可写数组，默认 `success`。
- `ready` / `idle` 是脚本成功退出时额外抛出的业务信号：`ready` 表示有下一步可做，`idle` 表示无事可做。调度器为每次运行注入 `LEMON_WATCHDOG_SIGNAL_FILE`（本次运行专属文件路径），脚本把 `ready` 或 `idle` 写入该文件来声明；不写、写空或写其它值都视为没有信号，只按 `success` 匹配。信号只记录在成功运行上，失败/超时/中断的运行不携带信号。
- 第一次只建基线，不补跑历史；两次探测之间多次完成取最新匹配。
- `after` 不能指向自己，加载时直接报配置问题；注意不要写环形依赖（A 等 B、B 等 A 会永远不跑）。
- `after` 写错不会立刻报错，任务会一直等；先确认上游 job 存在。

### 业务信号

job 的退出码只说明脚本有没有跑完，业务上“有没有下一步”由脚本自己声明：

```bash
if [ -z "$(ls -A inbox 2>/dev/null)" ]; then
  echo "inbox empty"
  printf 'idle' > "$LEMON_WATCHDOG_SIGNAL_FILE"
  exit 0
fi
# 处理并产出结果
printf 'ready' > "$LEMON_WATCHDOG_SIGNAL_FILE"
```

- 只认 `LEMON_WATCHDOG_SIGNAL_FILE` 指向的文件内容，取值为 `ready` 或 `idle`（前后空白忽略）；其它值忽略。文件由调度器为每次运行单独创建路径，脚本不需要自己拼路径，也不要把信号写到固定文件里。
- 信号只在退出码 0 时生效，并随运行记录写入台账；`lemon_work_job_list` 和面板会显示“可继续 / 无事可做”。运行收尾后调度器会清理该信号文件。
- 下游 Worker 或 job 用 `job_done.on: ready` 只在“成功且有下一步”时触发，用 `job_done.on: idle` 只在“成功且无事可做”时触发；`on: success` 仍然匹配所有成功运行（含带信号的）。
- 需要同时接住失败和业务信号时写数组，例如 `on: [ready, failure]`。

## command 和运行环境

`command` 不经过 shell，按空格/引号切分成 argv：

- 不支持管道、重定向、变量展开、通配符、`&&`、`;`。
- 需要这些时写进 `run.sh`，再让 job 执行 `bash run.sh`。
- cwd 是工作区根；stdout/stderr 写同一个日志文件。
- 命令找不到、不可执行、引号不闭合都会让任务变成不可运行。

运行时注入的环境变量：

| 变量 | 含义 |
| --- | --- |
| `LEMON_WATCHDOG_JOB` | 当前任务名 |
| `LEMON_WATCHDOG_RUN_ID` | 本次运行 id |
| `LEMON_WATCHDOG_TRIGGER` | `cron` / `file-change` / `worker-done` / `manual` |
| `LEMON_WATCHDOG_TRIGGER_KEY` / `_VERSION` / `_DETAIL` / `_PATH` | 本次事件；cron 为分钟，file-change 为路径/指纹 |
| `LEMON_WATCHDOG_WORKSPACE` | 工作区绝对路径 |
| `LEMON_WATCHDOG_LOG` | 本次日志文件 |

这些是环境变量，不是 `{{}}` 模板；`job.yml` 不做占位符替换。命令本身不经过 shell，所以 `$LEMON_WATCHDOG_TRIGGER` 这类写法要放进 `run.sh` 里才会展开。

## 创建和使用

创建步骤和试跑流程见 `creating-job.md`，这里只记工具行为。优先用 `lemon_work_job_create`：不传 `command` 时默认生成 `run.sh` 并把 `command` 指向它；传了 `command` 就不生成脚本（除非显式 `create_script: true`）。

创建后：

- `lemon_work_job_list`：不带 `name` 时列出调度器与后台进程状态、最近检查时间、运行中任务、工作区读取错误，以及每个任务的触发方式、下次运行、上次结果和配置问题；后台调度进程不可用时明确显示状态未知及原因，不会伪装成没有任务；给 `name` 看详情。只读，不执行命令。
- `lemon_work_job_run`：手动跑一次，仍受“运行中/并发上限”约束。
- `lemon_work_job_logs`：看最近一次日志尾部。
- 删除任务用面板或直接删目录；目前没有对应的删除工具。

## 运行语义

- 调度器在后台 daemon 里跑，不对应某一个窗口；只要有宿主连着就继续调度。最后一个宿主断开约 30 秒后 daemon 退出，运行中的任务最多再等 60 秒。
- cron 按分钟窗口；file-change 每约 5 秒探测；worker-done / job-done 每约 5 秒读一次上游记录。
- 同一任务不重入；全局并发由 `maxConcurrent` 控制（默认 2），可用内存低于 `minAvailableMb` 时跳过。
- 退出码 0 成功；非 0、超时、spawn error 失败。
- 日志：`.lemon/runtime/jobs/logs/<job>/<date>.log`
- 台账：`.lemon/runtime/jobs/ledger/jobs/<date>.jsonl`
- 状态：`.lemon/runtime/jobs/state.json`
- 不补跑错过的触发；事件型被跳过时按 pending 留到下一轮。

## 常见例子

### 每天备份

```yaml
description: 每天备份数据库
trigger: cron
schedule: "0 3 * * *"
command: bash scripts/backup.sh --full
timeout_minutes: 60
```

### inbox 有新 CSV 就归档

```yaml
description: 把 inbox 的 CSV 移到 processed
trigger: file-change
watch:
  path: inbox
  patterns: ["*.csv"]
  settle_seconds: 30
command: bash scripts/archive-csv.sh
```

### Worker 写完报告后发布

```yaml
description: 发布 report-writer 生成的报告
trigger: worker-done
worker_done:
  after: report-writer
  on: success
command: bash scripts/publish-report.sh
```

### job 等 job

```yaml
description: 上游导出成功后再压缩
trigger: job-done
job_done:
  after: export-db
  on: success
command: bash scripts/compress-export.sh
```

### job 抓数据 → Worker 分析

job 只负责抓取：

```yaml
description: 抓取指标
trigger: cron
schedule: "0 * * * *"
command: bash scripts/fetch-metrics.sh
```

Worker 用 `job-done` 等它：

```yaml
trigger: job-done
job_done:
  after: fetch-metrics
  on: success
```

## 常见错误

- 在 `command` 里写管道、重定向、变量：不会经过 shell，直接失败；写进脚本。
- 用 job 做“判断邮件重要不重要”：job 不会理解内容；用 Worker。
- 用 Worker 跑 `cp`/`rsync`/`npm build`：贵、慢、结果不稳定；用 job。
- 把 `worker_done.after` 写成不存在的名字：任务会一直等，不会报错。
- 把 `success` 当成“数据一定可用”：退出码 0 只代表命令成功。
- 脚本成功但业务上无事可做时仍让下游按 `success` 跑：让脚本把 `idle` 写入 `LEMON_WATCHDOG_SIGNAL_FILE`，下游用 `on: ready` 等它。
- 文件变化监听整个大目录：缩小 `path`，用 `patterns`/`ignore`，默认不递归。
- 以为 job 能 `self-wake`：`self-wake` 只属于 Worker。
- `job_done.after` 写成任务自己，或 A 等 B、B 等 A：自引用会被判配置问题，环形依赖则永远不触发。

选型、两条线怎么衔接、以及 job 在什么情况下该换 Worker，见 `SKILL.md` 第 1 节和第 3 节。
