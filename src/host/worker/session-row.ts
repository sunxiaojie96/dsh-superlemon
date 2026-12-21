/**
 * Worker 运行结束后，给客户端补一条“冷会话”列表行。
 *
 * ## 为什么需要它
 * Worker 是一次性执行模型：一次运行 = 一个 agent 拿着会话 id 跑一轮，跑完调用
 * `handle.dispose()` 释放 agent。DSH 释放会话时会广播 `session/disposed`，客户端
 * 收到后转成 `api-session/removed`，把侧栏里对应的行删掉。会话本身还在磁盘上
 * （下一轮还能 reuse），但当前页面里的行已经没了；刷新或重启时宿主重新
 * `list()` 冷会话，行又会出现——这就是“运行中可见、跑完消失、重启又回来”的成因。
 *
 * DSH 没有“释放 agent 但保留列表行”的公开 API，但 `api-session/added` 在
 * `dsh-api-remotes` 的可转发事件白名单里（mode: 'emit'），客户端也注册了
 * `ctx.remote.$on('api-session/added', summary => sessions.handleSessionAdded(summary))`。
 * 所以插件在 dispose 之后补发一条和宿主“冷会话摘要”同形状的 payload，客户端就会
 * 把行插回去。字段形状照 `dsh-api-session-controller` 的 `summarizeCold` / `summaryFor`
 * 抄，别自己发明字段。
 *
 * ## 弊端与边界（改这里之前先读）
 * - payload 只在编译期有类型，客户端运行时**不做 schema 校验**：字段或枚举写错，
 *   要到客户端渲染时才报错。`origin` 只能是 'subagent'，`projections` 必须带
 *   `asOfSeq`，`formatStatus` 只能是 'current' | 'migration-required'。
 * - `updatedAt` 用补发时刻、标题用 `projections.values.title` 提示，都是**近似值**；
 *   下一次刷新/重启后宿主真实的 `list()` 会覆盖成权威值。
 * - 如果运行期间用户点开过这个 Worker 会话，客户端常驻实例已经被
 *   `handleSessionRemoved` 打上 removed 标记；补回来的行点开时输入区仍是禁用状态，
 *   要关掉标签页再点开（触发 `manager.drop` 重建）或刷新页面才恢复。这是本方案
 *   唯一的体验缺口，只影响“运行中恰好点开过”的场景。
 * - 只适用于 `session_workspace: auto`：`none` 的会话 header 带 origin='subagent'，
 *   按设计要从侧栏隐藏，不能补行。
 * - 依赖 `api-session/added` 这个转发契约（DSH 升级可能变化），但它在可转发事件
 *   白名单里，属于公开通道，不是私有内部实现。
 */

/** 补发用的列表行；与 `SessionSummary` 的冷会话形状一致。 */
export interface WorkerSessionRow {
  sessionId: string
  updatedAt: number
  agentAvailable: false
  formatStatus: 'current'
  running: false
  blank: false
  cwd: string
  projections: {
    kind: 'cached'
    asOfSeq: number
    values: { title?: string }
  }
}

/** 构造补发的列表行。 */
export function workerSessionRow(options: {
  sessionId: string
  cwd: string
  /** 会话标题提示；没有就留空，交给客户端按 cwd 兜底显示。 */
  title?: string | undefined
  /** 会话最后事件的序号；作为 cached 投影的水位。 */
  seq: number
  updatedAt?: number | undefined
}): WorkerSessionRow {
  return {
    sessionId: options.sessionId,
    updatedAt: options.updatedAt ?? Date.now(),
    agentAvailable: false,
    formatStatus: 'current',
    running: false,
    blank: false,
    cwd: options.cwd,
    projections: {
      kind: 'cached',
      asOfSeq: options.seq,
      values: options.title === undefined || options.title === '' ? {} : { title: options.title },
    },
  }
}
