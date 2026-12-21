import { dismissNotice } from './notify.ts'
import { useNotices } from './use-notices.ts'

/**
 * 插件级提示宿主：右下角浮层，不参与布局、点击关闭。
 * 每个客户端根节点挂一次即可（同页面共享同一个队列）。
 */
export function NoticeHost() {
  const notices = useNotices()
  if (notices.length === 0) return null
  return (
    <div className="dmp-notice-host" aria-live="polite">
      {notices.map((notice) => (
        <button
          key={notice.id}
          type="button"
          className={`dmp-notice tone-${notice.tone}`}
          role="status"
          onClick={() => dismissNotice(notice.id)}
        >
          {notice.text}
        </button>
      ))}
    </div>
  )
}
