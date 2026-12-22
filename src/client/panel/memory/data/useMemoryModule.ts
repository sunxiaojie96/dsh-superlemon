/**
 * 一个模块（knowledge / experience / userCognition）的读取 hook。
 *
 * 返回列表、加载/错误状态、只读标记和详情加载函数，
 * MemoryModuleView 只消费这些，不直接依赖 Remote。
 */

import { useCallback, useMemo } from 'react'
import type {
  LemonMemoryModule,
  LemonMemoryUpdatePatch,
} from '../../../../shared/memory.ts'
import {
  experienceItem,
  knowledgeItem,
  userItem,
  withExperienceDetail,
  withKnowledgeDetail,
  withUserDetail,
} from '../model/adapters.ts'
import type { ModuleItem } from '../model/types.ts'
import { useMemoryData } from '../../data/MemoryDataProvider.tsx'
import type { PanelSearchFn } from '../../data/panel-search.ts'
import { fill } from '../../utils/format.ts'

export interface MemoryModuleState {
  items: readonly ModuleItem[]
  loading: boolean
  error: string | null
  warning: string | null
  readOnly: boolean
  reload: () => void
  searchEntries: PanelSearchFn
  loadDetail: (item: ModuleItem) => Promise<ModuleItem>
  saveEntry: (item: ModuleItem, patch: LemonMemoryUpdatePatch) => Promise<void>
  deleteEntry: (item: ModuleItem) => Promise<void>
}

export function useMemoryModule(
  module: LemonMemoryModule,
  t: (key: string) => string,
): MemoryModuleState {
  const {
    catalog,
    loading,
    error,
    reload,
    searchEntries,
    readDetail,
    updateEntry,
    removeEntry,
    updateUserCognition,
  } = useMemoryData()

  const items = useMemo<readonly ModuleItem[]>(() => {
    if (!catalog) return []
    const summaries = catalog.modules[module] ?? []
    return summaries.map((summary) => {
      if (module === 'knowledge') return knowledgeItem(summary, t)
      if (module === 'experience') return experienceItem(summary, t)
      return userItem(summary, t)
    })
  }, [module, catalog, t])

  const warning = useMemo(() => {
    if (!catalog) return null
    const diagnostic =
      catalog.diagnostics.find((entry) => entry.module === module) ??
      catalog.diagnostics.find((entry) => entry.module === 'root' || entry.module === 'tags')
    return diagnostic ? `${diagnostic.code}: ${diagnostic.message}` : null
  }, [module, catalog])

  const fatal = useMemo(() => {
    if (error) return error
    if (!catalog) return null
    if (!catalog.status.ok) return catalog.status.diagnostic ?? t('modules.noWorkspace')
    if (catalog.status.memoryRoot === null) return fill(t('modules.noMemoryRoot'), catalog.status.memoryDir)
    return null
  }, [error, catalog, t])

  const loadDetail = useCallback(
    async (item: ModuleItem): Promise<ModuleItem> => {
      const detail = await readDetail(item.filePath)
      if (module === 'knowledge') return withKnowledgeDetail(item, detail, t)
      if (module === 'experience') return withExperienceDetail(item, detail, t)
      return withUserDetail(item, detail, t)
    },
    [module, readDetail, t],
  )

  const saveEntry = useCallback(
    async (item: ModuleItem, patch: LemonMemoryUpdatePatch): Promise<void> => {
      if (item.version === undefined) throw new Error(t('editor.missingVersion'))
      if (module === 'userCognition') {
        await updateUserCognition(
          {
            id: item.id,
            version: item.version,
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(patch.tags === undefined ? {} : { tags: patch.tags }),
            ...(patch.sections === undefined ? {} : { sections: patch.sections }),
            changeNote: patch.changeNote ?? t('editor.note.default'),
          },
          item.filePath,
        )
        return
      }
      await updateEntry(item.filePath, item.version, patch)
    },
    [module, t, updateEntry, updateUserCognition],
  )

  const deleteEntry = useCallback(
    async (item: ModuleItem): Promise<void> => {
      if (item.version === undefined) throw new Error(t('editor.missingVersion'))
      await removeEntry(item.filePath, item.version)
    },
    [removeEntry, t],
  )

  return {
    items,
    loading,
    error: fatal,
    warning,
    readOnly: false,
    reload,
    searchEntries,
    loadDetail,
    saveEntry,
    deleteEntry,
  }
}
