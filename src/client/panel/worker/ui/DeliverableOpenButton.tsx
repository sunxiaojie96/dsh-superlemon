/**
 * 交付物「打开」按钮：复用宿主 `remote.desktopFiles` 的默认打开 / 指定应用 / 显示位置能力。
 *
 * 主按钮用系统默认应用打开；右侧下拉懒加载该文件的可用应用列表，并支持在文件管理器中显示。
 * 列表里最多会有几百个交付物，因此不在挂载时为每一项预取应用列表。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ExternalLink, File, FolderOpen, Loader2 } from 'lucide-react'
import type { DesktopFilesClient, NativeFileApplication } from '../../../data/desktop-files-client.ts'
import { notify } from '../../../ui/notify.ts'
import { fill } from '../model/format.ts'

const MENU_WIDTH = 224
const MENU_MAX_HEIGHT = 260
const MENU_GAP = 4
const EDGE = 8

interface DeliverableOpenButtonProps {
  t: (key: string) => string
  desktop: DesktopFilesClient
  path: string
}

interface MenuPlacement {
  top: number
  left: number
  width: number
}

function menuPlacementFor(button: HTMLElement, menu: HTMLElement | null): MenuPlacement {
  const rect = button.getBoundingClientRect()
  const width = Math.min(MENU_WIDTH, window.innerWidth - EDGE * 2)
  const left = Math.min(Math.max(EDGE, rect.right - width), window.innerWidth - width - EDGE)
  const height = menu?.offsetHeight ?? 72
  const below = rect.bottom + MENU_GAP
  const above = rect.top - height - MENU_GAP
  const top = below + height <= window.innerHeight - EDGE ? below : Math.max(EDGE, above)
  return { top, left, width }
}

export function DeliverableOpenButton({ t, desktop, path }: DeliverableOpenButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [applications, setApplications] = useState<readonly NativeFileApplication[] | null>(null)
  const [applicationsLoading, setApplicationsLoading] = useState(false)
  const [applicationsError, setApplicationsError] = useState(false)
  const [busy, setBusy] = useState<'open' | 'reveal' | null>(null)
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!menuOpen || triggerRef.current === null) return
    setPlacement(menuPlacementFor(triggerRef.current, menuRef.current))
  }, [menuOpen, applications, applicationsError, applicationsLoading])

  const loadApplications = useCallback((): void => {
    if (applicationsLoading) return
    setApplicationsLoading(true)
    setApplicationsError(false)
    desktop
      .applications(path)
      .then((list) => {
        setApplications(list)
      })
      .catch(() => {
        setApplicationsError(true)
      })
      .finally(() => {
        setApplicationsLoading(false)
      })
  }, [applicationsLoading, desktop, path])

  const toggleMenu = (): void => {
    if (menuOpen) {
      setMenuOpen(false)
      return
    }
    setMenuOpen(true)
    if (applications === null && !applicationsLoading) loadApplications()
  }

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (menuRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setMenuOpen(false)
      triggerRef.current?.focus()
    }
    const close = (): void => setMenuOpen(false)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [menuOpen])

  const openDefault = async (): Promise<void> => {
    if (busy !== null) return
    setMenuOpen(false)
    setBusy('open')
    try {
      await desktop.open(path)
    } catch {
      notify(t('wk.openFailed'), { tone: 'warning' })
    } finally {
      setBusy(null)
    }
  }

  const openWith = async (application: NativeFileApplication): Promise<void> => {
    if (busy !== null) return
    setMenuOpen(false)
    setBusy('open')
    try {
      await desktop.open(path, application.id)
    } catch {
      notify(t('wk.openFailed'), { tone: 'warning' })
    } finally {
      setBusy(null)
    }
  }

  const reveal = async (): Promise<void> => {
    if (busy !== null) return
    setMenuOpen(false)
    setBusy('reveal')
    try {
      await desktop.reveal(path)
    } catch {
      notify(t('wk.revealFailed'), { tone: 'warning' })
    } finally {
      setBusy(null)
    }
  }

  const menu = menuOpen
    ? createPortal(
        <div
          ref={menuRef}
          className="dmp-wk-open-menu"
          role="menu"
          aria-label={t('wk.openWith')}
          style={
            placement === null
              ? { top: 0, left: 0, width: MENU_WIDTH, visibility: 'hidden' }
              : { top: placement.top, left: placement.left, width: placement.width }
          }
        >
          {applicationsLoading ? (
            <div className="dmp-wk-open-menu-note">
              <Loader2 size={12} className="dmp-wk-spin" aria-hidden="true" />
              <span>{t('wk.applicationsLoading')}</span>
            </div>
          ) : applicationsError ? (
            <p className="dmp-wk-open-menu-error">{t('wk.applicationsFailed')}</p>
          ) : applications !== null && applications.length === 0 ? (
            <p className="dmp-wk-open-menu-empty">{t('wk.applicationsEmpty')}</p>
          ) : (
            applications?.map((application) => (
              <button
                key={application.id}
                type="button"
                role="menuitem"
                className="dmp-wk-open-menu-item"
                title={fill(t('wk.openWithApp'), { app: application.name })}
                disabled={busy !== null}
                onClick={() => void openWith(application)}
              >
                <span className="dmp-wk-open-menu-icon" aria-hidden="true">
                  {application.icon === null ? (
                    <File size={13} strokeWidth={1.7} />
                  ) : (
                    <img src={application.icon} alt="" />
                  )}
                </span>
                <span className="dmp-wk-open-menu-name">{application.name}</span>
                {application.default ? (
                  <span className="dmp-wk-open-menu-default">{t('wk.defaultApplication')}</span>
                ) : null}
              </button>
            ))
          )}
          <div className="dmp-wk-open-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="dmp-wk-open-menu-item"
            disabled={busy !== null}
            onClick={() => void reveal()}
          >
            <span className="dmp-wk-open-menu-icon" aria-hidden="true">
              <FolderOpen size={13} strokeWidth={1.7} />
            </span>
            <span className="dmp-wk-open-menu-name">{t('wk.revealFile')}</span>
          </button>
        </div>,
        document.body,
      )
    : null

  return (
    <div
      className="dmp-wk-deliverable-actions"
      ref={rootRef}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="dmp-wk-open-primary"
        title={t('wk.openDefaultHint')}
        aria-label={t('wk.openDefaultHint')}
        disabled={busy !== null}
        onClick={() => void openDefault()}
      >
        {busy === 'open' ? (
          <Loader2 size={12} className="dmp-wk-spin" aria-hidden="true" />
        ) : (
          <ExternalLink size={12} strokeWidth={1.9} aria-hidden="true" />
        )}
        <span>{t('wk.openFile')}</span>
      </button>
      <button
        ref={triggerRef}
        type="button"
        className="dmp-wk-open-caret"
        title={t('wk.openWith')}
        aria-label={t('wk.openWith')}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={busy !== null}
        onClick={toggleMenu}
      >
        {busy === 'reveal' ? (
          <Loader2 size={12} className="dmp-wk-spin" aria-hidden="true" />
        ) : (
          <ChevronDown size={12} strokeWidth={1.9} aria-hidden="true" />
        )}
      </button>
      {menu}
    </div>
  )
}
