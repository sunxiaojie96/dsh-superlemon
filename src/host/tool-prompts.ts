/**
 * 所有 lemon_* 工具的工具级描述集中定义在这里。
 * 工具实现引用 TOOL_PROMPTS.<工具名>，参数说明仍留在各自 parameters 定义旁。
 */

import { OPEN_LOOP_GROUPS, OPEN_LOOP_SPECS } from '../shared/open-loops.ts'
import type { OpenLoopGroup } from '../shared/open-loops.ts'

const GROUP_MEANING: Record<OpenLoopGroup, string> = {
  W: 'Worker 卡住，要人处理或权限',
  A: '等他拍板，没他定不了',
  C: '我该做，还没做',
  B: '等外部事件或条件',
  D: '缺一个信息才能判断',
  S: '先不做，等条件重启',
  N: '长期关注，不是单次任务',
}

export const GROUP_HELP = OPEN_LOOP_GROUPS.map((group) => {
  const spec = OPEN_LOOP_SPECS[group]
  const contents = spec.sections.filter((name) => name !== spec.logSection).join('/')
  return `${group}（${GROUP_MEANING[group]}）：${contents}`
}).join('；')

export const TOOL_PROMPTS = {
  lemon_memory_search:
    '检索记忆库，返回匹配条目的摘要、id 和当前 version。\n' +
    '搜索机制为 OR：命中任一分词即可返回，命中多个词的结果通常更靠前。关键词用空格或逗号分隔；建议用具体的关键词，可同时带上同义说法或相关线索。',
  lemon_memory_get:
    '按 id 读取一条记忆条目的正文、来源和当前 version。事件流条目一并返回 priority、due、dueReason、nextReview、reporter 等分诊字段。知识或经验详情含被智能体读取的阅读数 views；调用本工具读取这类详情会增加一次阅读数，返回的 views 已计入本次读取；列表、搜索和用户在面板中查看不增加。正文每节最多显示 4000 字，超出的部分不会一次全部带出：被截断的小节末尾会写明本节总字数和下一次该传的 offset。把那个 offset 传回来，会继续显示被截断小节的后续内容；已经完整显示过的小节不再重复。',
  lemon_memory_list:
    '按模块列出条目摘要，不需要关键词，适合完整遍历或分页查看；只返回摘要、总数和分页信息，不返回正文和文件路径。module 可省略：不传时按 knowledge、experience、user、records 的顺序列出全部模块的未过期条目，每条前标出所属模块，并统一分页。传入 module 时按编号升序（knowledge/experience/user 按编号，records 按日期倒序）。知识和经验的摘要含阅读数 views，列表读取不增加阅读数。status 必须与 module 一起使用；不传 status 时只列未过期条目：knowledge 可用 items/expired/all，experience 可用 active/expired/all，user 可用 confirmed/observed/hypothesis/expired/all；records 不筛选状态，可按 from/to 日期筛选，传 status=all 会被忽略（等同不传），其他 status 值会报错。读取失败会单独告警，不会当作完整覆盖。',
  lemon_memory_record:
    `把刚发生的决定、证据、承诺、更正或新事实追加到当天日记录，作为后续回顾和沉淀的原始记录。

记什么：
- 决定/结论：选了什么、为什么、谁定的；
- 承诺/下一步：谁在什么时候做什么；
- 证据/数据：数字、来源、命令、文件、测试结果；
- 更正/错误：之前说错了什么、改成了什么；
- 偏好/长期变化：明确说“以后都这样”的事；
- 系统变更，以及新出现的卡点、待定项。

不记：寒暄、确认、闲聊、Worker 执行日志和没有信息量的过程。

正文写法：第一句写清这是决定、事实、证据还是后续变化；可以自由分段，但不要出现裸的 ## 或 ###（要分层用 #### 或代码块）。
title 是单行小标题；date 默认今天，at 是 24 小时制 HH:MM，默认当前时间，今天的时间不能晚于现在。当天没有日记录会自动创建；相同内容重复调用不会重复追加。
日记录只用于新增事实、证据或更正，不改写旧条目；如果是在更正已有长期结论，应更新对应条目，而不是在日记录里覆盖历史。
日记录是后续按主题归纳长期记忆的原始素材；不要把每条记录逐条复制成长期条目。`,
  lemon_memory_create:
    `按主题创建或归纳一条长期记忆，保存有明确来源、以后可复用的知识、经验或用户认知，返回条目 id 和 version。只在有明确来源和长期复用价值时使用；原始事件、未形成主题的零散事实适合记入日记录。
一个条目对应一个可复用主题，不是一条孤立事实：同一主题的相关事实、结论、条件、例外应合并写入同一条目，标题和概览概括主题范围；不要把每个知识点拆成独立条目，也不要为同一主题重复建条。

module=knowledge（可引用的事实/结论）：
- 概览（必填）：1-3 句话写清“是什么 + 适用范围 + 主要限制”，约 200 字内；这是最先被看到的部分，不写证据和过程；
- 机制和事实（必填）：这条知识断言什么、怎么运作，写结论不写过程；
- 适用条件（必填）：版本、地区、前提；
- 局限性（必填）：边界、例外、没验证的地方；
- 依据来源（必填）：怎么核的、看到什么，一行一件事；
- 可选：概念和原理、关键特征、争议与未解决问题、关联知识；没有就整节不传。

module=experience（可复用做法）：
- 概览（必填）：1-3 句话写清“是什么 + 适用场景 + 主要限制”，约 200 字内；这是最先被看到的部分，不写证据和过程；
- 经验（必填）：一句话结论 + 为什么；
- 适用范围（必填）：什么场景适用，不适用也写清；
- 限制（必填）：阈值、前提、未验证的地方。

module=user（对用户的稳定理解）：还要给 kind 和 dimension。
- fact：说明/来源，直接 confirmed；
- rule：规则/来源/例外，直接 confirmed；
- pattern：说明/来源/反证，先进 Hypotheses；来源覆盖满 3 天后升 Observed，等他确认；
- 说明用“他”做主语，写他在什么情况下会怎么做、在意什么、判断标准；来源写日期、数字、案例、反例、原话。

创建前先按主题检索，确认没有可归并的同主题条目；单条零散事实未形成主题时不要新建长期条目。

通用约束：sources 至少一条，pattern 创建时只能一条；records 路径能推导日期，session/URL 这类看不出日期的来源要同时给 sourceDate，同一天多条只算 1 天；tags 2-8 个；各模块的修改记录/验证记录/变更记录由宿主维护，不要传。`,
  lemon_memory_update:
    `修改已有知识、经验或用户认知条目的标题、标签、来源或正文小节，适用于结论过时、补充适用条件或修正错误，返回新的 version。同主题的新事实、补充条件、反例或修正优先归并进已有条目，不另建平行条目。过期条目不可编辑。

必须带条目当前 version 和 changeNote；changeNote 会追加到变更记录，说明为什么改。未传的小节保持不变；对被修改的小节，除非是纯新增事实，否则不要在末尾追加一行，应整体重写该小节，把新信息润色进原文，保持一份连贯的当前结论。
传 sources 时是整组替换来源，不能把仍然有效的来源丢掉；用户认知的来源路径看不出日期时用 sourceDate 指定；只改来源也要带 changeNote。

可改的小节：
- knowledge：概览、机制和事实、适用条件、局限性、依据来源及选填节；
- experience：概览、经验、适用范围、限制；
- user：说明、规则、来源、例外、反证。
修改记录、验证记录、变更记录由宿主维护，不能改。`,
  lemon_memory_expire:
    `把知识、经验或用户认知条目标记为过期，保留正文、来源和历史，同时记录废弃日期和原因；不做物理删除。适用于事实被证伪、接口或版本下线、被新条目替代、适用范围失效、用户情况已变化。

必须带条目当前 version，版本不一致会拒绝。reason 必填，写清为什么废弃。experience 可选 supersededBy，标明替代它的新经验编号；knowledge/user 不支持。过期后条目不可再编辑；需要重新启用时创建新条目。`,
  lemon_memory_remove:
    `永久删除一条知识、经验或用户认知条目，删除后无法恢复。只在确认条目重复、内容完全错误或不再需要保留历史时使用；如果只是过时或失效，应保留历史并标记过期。

必须带条目当前 version，版本不一致会拒绝，避免误删刚被修改的条目。`,

  lemon_open_loops_focus:
    '用途：事件流（open-loops）的每日分诊。按规则给每条打分，告诉你“现在最该看什么”，而不是把所有未决事项平铺出来。\n' +
    '默认看 W/A/C/B/D，阈值 25；N 组单独列为长期关注，S 组默认不显示（可用 includeS 打开）。\n' +
    '每条返回 id、组、标题、摘要、priority、due、nextReview、分数和加分原因；末尾说明参与评分、达标和低于阈值被过滤的条数。\n' +
    '什么时候用：用户问“现在最该做什么/有什么卡着/今天该跟什么”，或每轮开始需要判断优先级。\n' +
    '本工具只读，只返回摘要和评分，不返回完整正文。',
  lemon_open_loops_create:
    `把一件需要持续跟踪的事创建为事件流条目，返回 OL 编号和 version。适用于用户说“记一下这件事/等 X 回复/我需要做 Y/缺 Z 信息”；一次性、已经完成的事实不建事件流。同一事项只保留一条。

条件必填（不在顶层 required 列表中，必须按 group 补齐）：priority 除 N 外必传；A 组还必须给 nextReview；W 组还必须给 reporter；有 due 时必须同时给 dueReason。缺任何一个都会校验失败。

正文小节写“现在”的快照，不写编年史：每次变化整节重写，过时事实删掉；变动记录由宿主维护，不要传。

due 是“再晚做就没意义”的日期，不是事件发生日；有 due 必须同时给 dueReason；nextReview 一般早于 due；N 组不写 due；S 组的 due 是历史，nextReview 可以晚于它。
tags 2-5 个。

group 决定语义和正文小节：${GROUP_HELP}。`,
  lemon_open_loops_update:
    `更新已有事件流条目的字段或正文，适用于状态变化但组不变：补充卡点、改下一步、更新背景、调整 due/nextReview。

正文小节是“现在”的快照：除了纯新增信息，禁止在末尾追加；应整体重写该小节，把新信息润色进原文。变动记录由宿主维护，不要传。

必须带 id、version 和 changeNote；version 为条目当前 version，changeNote 会追加到变动记录。本工具只修改组内字段和正文，不改变组。

due 和 dueReason 必须成对出现；nextReview 一般早于 due；N 不写 due；S 的 due 是历史，nextReview 可以晚于它；传空字符串可以清空。`,
  lemon_open_loops_review:
    `记一次“看过了”的复核，不修改正文，适用于“今天跟了一下，还没消息，下次 X 再看”。

note 写这次看到什么、为什么还没推进、下次要做什么；会追加到变动记录。nextReview 可选，用来设置下次查看日期，传空字符串清空。必须带 id 和条目当前 version。`,
  lemon_open_loops_move:
    `把事件流条目从一个组转到另一个组，返回新的组和 version，原条目会被移除。

目标组字段是条件必填（不在顶层 required 列表中，必须按 targetGroup 补齐）：priority 除 N 外必传；A 组还必须给 nextReview；W 组还必须给 reporter；有 due 时必须同时给 dueReason。缺任何一个都会校验失败。

必须提供目标组的完整内容：title、summary、tags、sections 及上述条件必填字段；不能只传 targetGroup。sections 写目标组的当前状态快照，不写编年史，按目标组的字段要求填写。

组别语义：等他拍板 → A，等外部 → B，我该做 → C，缺信息 → D，Worker 卡住 → W，先搁置 → S，长期关注 → N。`,
  lemon_open_loops_remove:
    '删除一条事件流条目，不写任何记录，适用于重复创建、误建或确认不需要保留的条目。必须带 id 和条目当前 version，删除后不可恢复。',
  lemon_open_loops_close:
    `结束一条事件流：把最终结论写进当天日记录，然后删除条目，适用于事情完成、放弃或不再跟踪。

必须带 id、version 和 conclusion；conclusion 写最终结论和为什么结束，不要只写“结束了”，它会写进日记录。title/date/at 可选。如果结论已写入日记录但删除条目失败，会返回错误并说明记录已写入，避免结论丢失。`,

  lemon_work_job_list:
    '查看脚本任务（job）和调度状态：后台调度进程、调度器启停、最近一次检查、运行中的任务，以及每个任务的触发方式、下次运行/监听路径、上次结果和配置问题。没有任务或没有可调度的 DSH 工作区时也会返回调度状态；只有已在 DSH 中登记并在 Super Lemon 中启用的工作区可调度，仅从某个目录启动会话或已有记忆不会自动登记。有配置问题时直接列出原因；后台进程不可用时明确说明原因和状态未知，不伪装成没有任务；给 name 时输出单个任务的详情；用 workspace 限定到一个已启用工作区，不会返回其它或已停用工作区的任务。定义在 <工作区>/.lemon/jobs/<名字>/job.yml，只读。',
  lemon_work_job_create:
    '按规范创建一个脚本任务：生成 <工作区>/.lemon/jobs/<name>/job.yml，默认同时生成 run.sh 模板并让 command 指向它。只创建，不修改和删除任务；创建后请在任务目录里写脚本并测试。',
  lemon_work_job_run:
    '立即手动运行一次指定任务（不等 cron）。仍受并发上限和“正在运行”检查约束；返回 runId 和日志路径。',
  lemon_work_job_stop:
    '停止正在运行的任务：杀掉整个进程组，运行记录落 interrupted（note 为“用户手动停止”）。没有在运行时返回错误。',
  lemon_work_job_logs:
    '查看任务最近一次运行的日志尾部。',

  lemon_work_worker_list:
    '查看 AI Worker 的列表、状态和问题诊断：每个 Worker 的启用/停用、触发方式、上次结果、是否正在运行，以及定义问题和最近运行问题的详细原因；未发现问题时明确显示“未发现问题”；不运行任何 Task。即使一个 Worker 都没有配置，也返回调度启停状态、Worker 数量和空列表说明；用 workspace 限定时只统计该工作区的 Worker 与问题。给 name 时输出单个 Worker 的完整定义（模型、执行空间、记忆、权限、超时、会话复用等）；用 workspace 限定到一个已启用工作区，不会返回其它或已停用工作区的 Worker。定义在 <工作区>/.lemon/workers/<名字>/worker.yml，只读。',
  lemon_work_worker_create:
    '创建一个新的 Worker 目录，生成带注释的 worker.yml、系统提示词 Worker.md、任务 task.md 和 skills/。创建后按需修改这些文件；不要覆盖已有目录。',
  lemon_work_worker_delete:
    '删除一个 Worker：删掉它的整个定义目录（worker.yml、Worker.md、task.md、skills/、workspace/、runs.jsonl）和对应的 DSH 工作区记录；会话记录保留。正在运行的 Worker 不能删除。',
  lemon_work_worker_run:
    '手动运行一次 Worker（会等它跑完并返回结果摘要）。运行前会检查配置问题。不传 task 时执行 Worker 自己的 task.md；只有确实要临时改任务时才传 task，它会替换本次的 task.md；Worker 的流程和输出标准在 Worker.md 里。',
  lemon_work_worker_stop:
    '停止正在运行的 Worker：打断本轮并落一条 outcome=canceled 的运行记录（不算失败，不会触发 on=failure 的下游）。请求发出后运行会很快结束；没有在运行时返回错误。',
  lemon_work_worker_wake:
    '设置或取消这个 self-wake Worker 的下一次唤醒。只能由 trigger: self-wake 的 Worker 对自己调用；正常 Worker 不要调用。after_seconds 和 after_worker 二选一：延迟多少秒后醒来，或等某个上游 Worker 下一次完成。一次只能有一个计划，再设会覆盖。',
  lemon_work_worker_run_history:
    '查看某个 Worker 最近的运行记录（runs.jsonl）：结果、耗时、触发方式、会话 id 和摘要。',
  lemon_work_worker_deliverables:
    '查看当前工作区其它 Worker 最近的交付物（产出/修改的文件）。默认不传参数：列出每个 Worker 最近一次运行的交付物；也可以只看一个 Worker 的最近几次。返回绝对路径、是否存在和说明，文件内容需要自己用 read/bash 读取。任务依赖其它 Worker 的产出时先调用这个工具。',
  lemon_work_worker_raise_blocker:
    'Worker 专用：遇到自己无法解决、需要人处理/授权/决策的卡点时，写入 open-loops 的 W 组（Worker 上报）。\n' +
    '只在真正卡住、无法继续时调用；能自己绕过或解决的问题不要上报。\n' +
    '上报不会自动结束本次运行：如果因此无法继续，请在最终结果里说明仍卡住，并引用返回的 OL 编号；如果 Worker.md 约定了结构化报告，也可在报告里写明，否则最终回复即可。\n' +
    '同一卡点请用相同 title；已存在的未关闭 W 条目不会重复创建。Worker 只负责上报，不要尝试关闭自己上报的卡点。',
} as const

export type LemonToolName = keyof typeof TOOL_PROMPTS
