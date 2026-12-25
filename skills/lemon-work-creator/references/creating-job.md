# 创建一个脚本 job

job 是一个进程：一条命令、一个超时、一个退出码。它适合“每次做法完全一样、成功与否看着退出码就知道”的事。需要读内容再判断的，读 `creating-worker.md`，先想清楚是不是该用 Worker。

## 0. 一次运行怎么走

1. 调度器判断该不该跑：时间到点、文件变化稳定下来、上游有新的台账记录。
2. 启动条件不满足就跳过本轮：全局并发已满（默认 2）、这个 job 上一次还没结束、可用内存低于阈值、`enabled: false`、定义有错。cron 这一轮算错过，不补。
3. 起进程：`command` 不经过 shell，cwd 是工作区根，stdout/stderr 写进本次日志。
4. 判定结果：退出码 0 成功、非 0 失败、被杀记 timeout，结果写进台账；成功时脚本还可以把 `ready` 或 `idle` 写入 `LEMON_WATCHDOG_SIGNAL_FILE` 指向的文件，声明“可继续 / 无事可做”。
5. 下游 `job-done` 读台账决定要不要跑。

调度跑在后台 daemon 里，job 由 daemon 直接拉起；最后一个宿主断开约 30 秒后 daemon 退出，运行中的任务最多再等 60 秒。机器上得有宿主连着，否则到点也不会跑。

## 1. 澄清

先确认四件事，不清楚就一次问完：

1. 跑什么：现有命令是什么？靠什么参数区分“今天该处理什么”？
2. 什么时候跑：每天几点、多久一次、等文件还是等上游？错过一轮要不要紧？
3. 产物写哪：最终文件放在工作区的哪一层？中间文件放哪、谁清理？
4. 失败怎么知道：退出码之外，日志里要留下什么，才能一眼看出卡在哪？

一个 job 应该能在终端里手跑一遍。把它写成“只有在调度器里才能跑”的脚本，是后面所有麻烦的来源。

## 2. 定契约

| 决定 | 常见选择 |
|---|---|
| 名字 | 职责命名，如 `sync-inbox`、`backup-notes`；同一工作区内唯一 |
| 触发 | 时间用 `cron`（必须写 schedule）；等文件用 `file-change`；等上游用 `worker-done` / `job-done`；没有 `self-wake` |
| 命令 | 简单命令直接写 `command`；有管道、重定向、`&&`、环境判断时写成 `run.sh` |
| 超时 | 正常耗时的 2 到 3 倍；超时会杀掉进程并记 `timeout` |
| 时间窗口 | 命令靠什么知道“这次该处理哪些”？用 `{{date}}` 之类不行，job 不替换变量，得在脚本里自己算 |
| 失败提示 | `alert_on_failure` 默认 `true`；要关掉就在 yml 里显式写 `false` |

## 3. 写脚本

默认约定是任务目录下的 `run.sh`，由调度器用 `bash` 执行。脚本从工作区根目录开始跑，所以路径可以直接相对工作区写：

```bash
#!/usr/bin/env bash
set -euo pipefail

# 任务目录在 .lemon/jobs/<name>/，上三级是工作区根；不依赖“从哪个目录启动”
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$root"

stamp="$(date +%F)"
mkdir -p out work

# 中间文件放 work/，最终结果放 out/
cp -f inbox/incoming.csv "work/inbox-$stamp.csv"
python3 scripts/archive.py "work/inbox-$stamp.csv" "out/inbox-$stamp.json"
rm -f "work/inbox-$stamp.csv"

echo "archived $stamp"
```

几条约定：

- 退出码就是结论：`0` 成功，非 0 失败，被超时打断记 `timeout`。脚本内部有可接受的失败（某一行脏数据）时自己处理掉并照常退出 0，把情况写进日志。
- 成功时如果业务上“有下一步”或“无事可做”，在退出前把 `ready` 或 `idle` 写入环境变量 `LEMON_WATCHDOG_SIGNAL_FILE` 指向的文件，例如 `printf 'ready' > "$LEMON_WATCHDOG_SIGNAL_FILE"`；下游 Worker 用 `job_done.on: ready` / `idle` 按信号触发。不写信号时下游按 `success` 匹配。
- 日志要能独立看懂。调度器只帮你把 stdout 和 stderr 收进同一个文件，不会替你写“处理了几条、跳过几条、为什么跳过”。
- 产物写到它在工作区里该在的位置；中间文件用完清掉。不要写 `.lemon/runtime/`，那里是运行时的日志和台账。

## 4. 写 job.yml

用 `lemon_work_job_create` 建骨架，默认同时生成 `run.sh` 并把 `command` 指向它：

```
lemon_work_job_create({
  name: "archive-inbox",
  description: "每天把收件目录归档成 JSON",
  trigger: "cron",
  schedule: "0 7 * * *",
  timeout_minutes: 10
})
```

生成后改 `job.yml`。一个完整的 cron 配置：

```yaml
description: 每天把收件目录归档成 JSON
enabled: true
trigger: cron
schedule: "0 7 * * *"
command: bash .lemon/jobs/archive-inbox/run.sh
timeout_minutes: 10
alert_on_failure: true
```

细节说明见 `job-guide.md`，这里只列最容易踩的：

- `command` 不经过 shell。写 `python a.py | tee b.log` 不会按你预期执行，要么包进 `run.sh`，要么改成单条命令。命令的相对路径按工作区根解析。
- 每次运行的日期、运行 id、触发方式放在环境变量里：`LEMON_WATCHDOG_JOB`、`LEMON_WATCHDOG_RUN_ID`、`LEMON_WATCHDOG_TRIGGER`、`LEMON_WATCHDOG_TRIGGER_PATH`、`LEMON_WATCHDOG_WORKSPACE`、`LEMON_WATCHDOG_LOG`。`{{date}}` 这类占位符只对 Worker 的 `task.md` 生效，job 里不替换。
- `cron` 必须写 `schedule`，留空是配置错误；这一点和 Worker 不同。
- 等上游时把触发段换成下面这种，其余字段不动：

```yaml
trigger: worker-done
worker_done:
  after: daily-digest
  on: success
```

## 5. 试跑

先在终端里从工作区根目录手跑一遍 `bash .lemon/jobs/archive-inbox/run.sh`，确认输入、输出、退出码都对。然后交给调度器跑：

```
lemon_work_job_run("archive-inbox")
lemon_work_job_logs("archive-inbox")
```

检查四处：

1. 日志：有没有报错、有没有留下“处理了多少”的数字。
2. 台账：`.lemon/runtime/jobs/ledger/jobs/<date>.jsonl` 里这次是 `success`、`failure` 还是 `timeout`。
3. 产物：文件在不在该在的位置，内容是否能直接用。
4. 失败路径：临时把输入挪走或让脚本 `exit 1`，确认失败的运行被记成 `failure`，并且日志能看出原因；试完还原。

最后跑 `lemon_work_job_list`，确认任务没有配置问题，再打开触发。

## 6. 启用与交接

```yaml
enabled: true
```

交接时说清三件事：

```
已创建 archive-inbox：每天 7:00 把 inbox/incoming.csv 归档成 out/inbox-<日期>.json。
日志在 .lemon/runtime/jobs/logs/archive-inbox/，失败默认会提示。
试跑过一次，结果是 <结论>；第一次自动运行在 <时间>。
```

维护只有几条：改频率改 `schedule`；临时停用写 `enabled: false`（停用后仍可手动运行）；删任务没有专用工具，删掉 `.lemon/jobs/<name>/` 目录；同时跑的任务多了会撞上全局并发上限（默认 2），撞上时这一轮直接跳过而不是排队，所以不要把多个耗时任务排在同一分钟。
