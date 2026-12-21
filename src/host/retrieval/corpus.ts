/**
 * 记忆库 → 检索文档的适配层。
 *
 * 每个 store 的 list/get 只负责读文件；这里只做字段映射，不保留各模块
 * 原来的匹配规则。后续替换 lemon_memory_search 时，删掉 tool 里的分支即可。
 */

import { ExperienceStore } from '../memory/experience.ts'
import { KnowledgeStore } from '../memory/knowledge.ts'
import { OpenLoopsStore } from '../memory/open-loops.ts'
import { RecordsStore } from '../memory/records.ts'
import { UserStore } from '../memory/user.ts'
import type { SearchDocument, SearchModuleId } from './types.ts'

export interface CorpusIssue {
  module: SearchModuleId
  message: string
}

interface DocumentInput {
  id: string
  module: SearchModuleId
  title: string
  body: string
  tags: string[]
  updated: string
  status?: string
  version?: string
}

function documentOf(input: DocumentInput): SearchDocument {
  const doc: SearchDocument = {
    id: input.id,
    module: input.module,
    title: input.title,
    body: input.body,
    tags: input.tags,
    updated: input.updated,
  }
  if (input.status !== undefined) doc.status = input.status
  if (input.version !== undefined) doc.version = input.version
  return doc
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface LoadedCorpus {
  docs: SearchDocument[]
  issues: CorpusIssue[]
}

export async function loadDocuments(root: string): Promise<LoadedCorpus> {
  const docs: SearchDocument[] = []
  const issues: CorpusIssue[] = []

  async function load(
    module: SearchModuleId,
    run: () => Promise<SearchDocument[]>,
  ): Promise<void> {
    try {
      docs.push(...(await run()))
    } catch (error) {
      issues.push({ module, message: messageOf(error) })
    }
  }

  await load('knowledge', async () => {
    const items = await new KnowledgeStore(root).list({ status: 'all', includeBody: true })
    return items.map((item) =>
      documentOf({
        id: item.id,
        module: 'knowledge',
        title: item.title,
        body: item.body ?? item.preview,
        tags: item.tags,
        updated: item.updateTime,
        status: item.status,
        version: item.version,
      }),
    )
  })

  await load('experience', async () => {
    const items = await new ExperienceStore(root).list({ status: 'all', includeBody: true })
    return items.map((item) =>
      documentOf({
        id: item.id,
        module: 'experience',
        title: item.title,
        body: item.body ?? item.preview,
        tags: item.tags,
        updated: item.updateTime,
        status: item.status,
        version: item.version,
      }),
    )
  })

  await load('user', async () => {
    const result = await new UserStore(root).list({ includeBody: true })
    return result.items.map((item) =>
      documentOf({
        id: item.id,
        module: 'user',
        title: item.title,
        body: item.body ?? item.preview,
        tags: item.tags,
        updated: item.updateTime,
        status: item.status,
        version: item.version,
      }),
    )
  })

  await load('open_loops', async () => {
    const store = new OpenLoopsStore(root)
    const result = await store.list()
    const items: SearchDocument[] = []
    for (const item of result.items) {
      let body = `${item.summary}\n${item.preview}`
      try {
        body = (await store.get(item.id)).body
      } catch {
        // 单条读失败时退回摘要，不影响整个模块。
      }
      items.push(
        documentOf({
          id: item.id,
          module: 'open_loops',
          title: item.title,
          body,
          tags: item.tags,
          updated: item.updateTime,
          status: item.group,
          version: item.version,
        }),
      )
    }
    return items
  })

  await load('records', async () => {
    const items = await new RecordsStore(root).list({ includeBody: true })
    return items.map((item) =>
      documentOf({
        id: item.date,
        module: 'records',
        title: item.title,
        body: item.body ?? item.summary,
        tags: item.tags,
        updated: item.date,
        status: item.date,
        version: item.version,
      }),
    )
  })

  return { docs, issues }
}
