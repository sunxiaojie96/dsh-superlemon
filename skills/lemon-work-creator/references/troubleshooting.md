# 排查

先看三处，多数问题在这一步就能定位：

1. 状态：`lemon_work_worker_list` / `lemon_work_job_list`。看 `enabled`、下次运行时间、运行中任务和上次结果。
2. 定义和问题：同样看 `lemon_work_worker_list` / `lemon_work_job_list`。不带 `name` 时会直接列出问题及原因；Worker 分定义问题和最近运行问题，健康摘要明确显示“未发现问题”；job 看配置问题，若后台调度进程不可用则显示状态未知及原因，需先修复后台进程。重点看解析、cron、命令、上游名字有没有报错。
3. 最近一次：Worker 用 `lemon_work_worker_run_history("<name>")`，job 用 `lemon_work_job_logs("<name>")`；产物用 `lemon_work_worker_deliverables("<name>")`。

然后按症状对下表。表里的路径都在工作区下：

| 症状 | 先查 |
|---|---|
| 建好后从没跑过 | 是否 `enabled: false`；列表里有没有问题；宿主是否连着；`schedule` 是否为空 |
| 到点了但这一轮没跑 | 并发是否满、上一次是否还没结束、可用内存是否低于阈值 |
| 跑了，但没有预期产物 | 先确认这个 Worker 本来就该产出文件；再看约定路径、是不是只写了中间文件；只有约定用交付物清单时，才查 report.deliverables |
| 模型说失败了，结果却记成功 | 是否约定了 report 的 failure / question；没有 report 时正常结束统一记 success，文字里的“失败”不改变 outcome |
| 每次都超时 | 单次上限是否太短；任务范围是否太大；提示词有没有说清“做完就停” |
| 总是报 `no_work` | 判断条件是否太严；输入源是否真的没数据；触发是否太密 |
| 上游完成了，下游不跑 | `after` 名字、`on` 值、上游有没有成功过一次、下游是否停用 |
| 文件变了不触发 | `settle_seconds`、`patterns`、`ignore`、监听路径；是不是创建前就存在的变化 |
| 同一次改动跑了两遍 | `settle_seconds` 太短；写入方在连续写多个文件 |
| 应该用 AI 判断的地方 | 选型错了，回 `SKILL.md` 第 4 节 |
| Worker 的会话找不到 | `session_workspace: none` 时本来就不挂到侧栏 |

## 没跑

- **停用**：`enabled: false` 时不会按计划跑，只能手动 `run`。这是创建后试跑阶段的正常状态，别忘了改回来。
- **定义有问题**：`lemon_work_worker_list` / `lemon_work_job_list` 会列出问题，有问题的任务不会运行。最常见的是 cron 段数不对、`command` 找不对应程序、`worker_done.after` 写错、`job_done.after` 指向自己。
- **`schedule` 为空**：Worker 允许留空，含义是“只手动运行”；job 的 `cron` 留空是配置错误。
- **没有宿主**：Worker 的调度由插件在宿主里执行；最后一个宿主断开约 30 秒后 daemon 退出。机器上没有任何宿主连着时，到点也不会跑。job 也一样，daemon 不在就没有调度。
- **被挡下**：全局并发满了（默认 2）、这个任务上一次还没结束、可用内存低于阈值。`cron` 被挡下时这一轮直接丢掉，不补；`file-change` 和上游触发会留着下一轮再试。

## 没产物

- 先确认这个 Worker 是否本来就该产出文件。只做检查、给判断、处理一次消息或直接用最终回复交代结果的 Worker，没有产物文件、也没有交付物登记是正常的，不是每个 Worker 都要 report 或交付物。
- 确有文件产出时，Worker 默认 `space: autonomous`，在 `.lemon/workers/<name>/workspace/` 里跑。没有约定其他位置时，产物放 `.lemon/workers/<name>/workspace/out/`。改成 `space: project` 后，工作目录是工作区根，产物按工作区里的真实路径写，不要又塞回自己的 `out/`。
- 只有用户或下游靠 `lemon_work_worker_deliverables` 找文件时，才在约定里要求调用 report 并把文件以绝对路径列进 `deliverables`。约定按清单交接却没登记，别人在清单里就找不到；没有这种约定时，直接按 Worker.md / task.md 约定的位置读，不要拿 `deliverables` 是否为空判断有没有产出。
- 约定要产出文件却找不到：先看是不是只写了中间文件，最后一步没做实。中间文件可放 `work/`，最终结果放 `out/` 或工作区里约定的位置。
- 没有 report 不会被记成 `timeout`。正常结束会记 `success`，运行记录把正文标成“模型回复”而不是“报告”（`runs.jsonl` 中 `reported: false`），`run_history` 的 text 保留模型最后回复；只有实际超时或异常收尾才按对应 outcome 查。

## 结果不对

- 先看这次运行实际收到的任务：`task.md` 渲染后的内容决定了它这次的目标。改了 `task.md` 但没重新跑，看到的是旧任务。
- 提示词被忽略，常见原因是覆盖掉了模板里“任务已注入，不要再去读 task.md”那几行，或者把长期流程写进了 `task.md` 而不是 `Worker.md`。
- `no_work` 泛滥：判断条件写成了“有完美的新内容才做”。给一个“什么算有活”的明确例子，再给一个“确实没活”的例子。
- 同一件事反复处理：多半没有记录已处理到哪。把游标记到工作区的状态文件里，下次先读它，而不是每次从头扫。
- 输出像模板：检查 `Worker.md` 里有没有“这里是……”之类的占位符，以及有没有把读者不知道的上下文当成已知。

## 会话复用没生效

- 先确认 `conversation.reuse: true` 真的被解析：`worker_list` 给 name 看完整定义；字段写错会被静默忽略。
- 上一轮失败且 `on_failure: fresh`，这一轮会强制新建。
- 超过 `max_runs` 或 `max_age_hours`（从会话创建时算）会轮换到新会话；看 `runs.jsonl` 里的会话 id 有没有变。
- 会话被归档，或用户正在界面里打开这个会话（写句柄被占用），复用会失败并退化为新建，`runs.jsonl` 里会记 fallback 原因。
- 复用后每轮历史都在变长，成本随之上涨；长期任务给个 `max_runs` / `max_age_hours`，别让它无限长。

## 链式没接上

- `worker_done.after` 写错时，`lemon_work_worker_list` 会报“找不到上游 Worker”；`job_done.after` 不会校验，写错就是永远等，用 `lemon_work_job_list` 核对上游名字。
- `worker-done` 的 `success` 包含上游的 `no_work`；`job-done` 的 `failure` 不包含 `timeout`，要超时也接住就写 `on: [failure, timeout]`。上游 job 成功但下游没触发时，先看 `lemon_work_job_list` 里上次运行是否带了 `ready` / `idle` 信号，以及 `job_done.on` 是否写成了对应的信号。
- 上游从没成功过：第一次只建基线，不补历史。先手动把上游跑成功一次。
- 两次探测之间上游跑了多次，只处理最新的一条匹配，更早的不补；需要每一条都处理，就不要用链式触发。
- 上游的结果不会自动传下来。下游要自己读上游的产物、日志或 `runs.jsonl`。
- 环形的等待（A 等 B、B 等 A）永远不会触发，别这样配。

## 文件变化不触发

- 首次创建或改了 `watch` 配置时，当前状态只作为基线，已有的文件不算“变化”。要触发一次，就在创建之后改文件。
- `settle_seconds` 是“最后一次变化之后安静多久”。写入方连续写多个文件时，时间太短会在写到一半时触发，太长会让人觉得没反应。
- `patterns` 同时匹配相对路径和文件名；写 `*.csv` 能匹配子目录里的文件，但递归要先打开 `recursive`。
- `ignore` 会先过滤掉匹配的路径，再算指纹。
- 目录条目超过 10000 个会被截断，指纹只代表前 10000 个。监听大目录时收窄 `patterns`。
- 路径不存在也算一种状态：路径从有到无、从无到有都会改变指纹。

## 运行中卡住

- 先看状态，确认它真的在跑而不是排队：`job_list` 或 `worker_list`。正在运行的任务不会重入，下一轮会跳过。
- 卡住不结束就停掉：`lemon_work_job_stop("<name>")` 会杀掉整个进程组；Worker 用 `lemon_work_worker_stop("<name>")` 打断本轮，记录是 `canceled`，不算失败，不会触发下游的 `on: failure`。
- 反复卡在同一处，改的是任务范围或输入，不是超时时间。

## 找记录

- Worker：`.lemon/workers/<name>/runs.jsonl`，最近 200 条，每条有 outcome、文本摘要、会话 id、产物路径。
- job：日志 `.lemon/runtime/jobs/logs/<name>/<date>.log`，台账 `.lemon/runtime/jobs/ledger/jobs/<date>.jsonl`，都只留最近 30 天。
- 要判断“是不是从来没错过”，看台账里有没有缺的日期；缺失通常意味着那几天没有宿主，或者任务被并发挡下了。
