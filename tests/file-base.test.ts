import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  append,
  applyEdits,
  checkVersion,
  create,
  move,
  readText,
  remove,
  replace,
  versionOf,
  write,
  writeFixture,
} from '../src/host/file-base/core.ts'
import {
  AmbiguousError,
  ConflictError,
  InvalidDocumentError,
  InvalidEditError,
  NotFoundError,
} from '../src/host/file-base/errors.ts'
import {
  createDocument,
  parseDocument,
  readDocument,
  renderDocument,
  splitFrontMatter,
} from '../src/host/file-base/document.ts'
import {
  appendSection,
  deleteSection,
  readSection,
  replaceSection,
  sections,
} from '../src/host/file-base/markdown.ts'

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-memory-filebase-'))
}

test('versionOf 对相同字节稳定，checkVersion 支持至少 8 位前缀', () => {
  const a = versionOf('hello')
  const b = versionOf(Buffer.from('hello', 'utf8'))
  assert.equal(a, b)
  assert.match(a, /^[0-9a-f]{8}$/)
  assert.doesNotThrow(() => checkVersion('x', a, a))
  assert.doesNotThrow(() => checkVersion('x', a.slice(0, 15), a))
  assert.throws(() => checkVersion('x', a.slice(0, 7), a), InvalidEditError)
  assert.throws(() => checkVersion('x', `${a.slice(0, 8)}dead`, a), ConflictError)
  assert.throws(() => checkVersion('x', 'sha256:1234', a), ConflictError)
  assert.throws(() => checkVersion('x', null, a), ConflictError)
})

test('create / write / readText 版本与冲突', async () => {
  const dir = await tempDir()
  try {
    const file = join(dir, 'a.md')
    const v1 = await create(file, 'one\n')
    assert.match(v1, /^[0-9a-f]{8}$/)
    await assert.rejects(create(file, 'again'), ConflictError)

    const { text, version } = await readText(file)
    assert.equal(text, 'one\n')
    const v2 = await write(file, 'two\n', version)
    assert.notEqual(v2, v1)
    await assert.rejects(write(file, 'three\n', version), ConflictError)

    const names = await readdir(dir)
    assert.deepEqual(names, ['a.md'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('append 保证换行，replace / applyEdits 保持版本语义', async () => {
  const dir = await tempDir()
  try {
    const file = join(dir, 'a.txt')
    let version = await create(file, 'first')
    version = await append(file, 'second', version)
    assert.equal((await readText(file)).text, 'first\nsecond\n')

    version = await replace(file, 'second', 'changed', version)
    assert.equal((await readText(file)).text, 'first\nchanged\n')
    await assert.rejects(replace(file, 'missing', 'x', version), NotFoundError)

    const ambiguous = join(dir, 'ambiguous.txt')
    await writeFixture(ambiguous, 'aa\n')
    const ambiguousVersion = (await readText(ambiguous)).version
    await assert.rejects(replace(ambiguous, 'a', 'b', ambiguousVersion), AmbiguousError)

    version = await replace(file, 'a', 'A', version)
    assert.equal((await readText(file)).text, 'first\nchAnged\n')

    version = await applyEdits(file, [['first', '1st'], ['chAnged', 'changed']], version)
    assert.equal((await readText(file)).text, '1st\nchanged\n')
    await assert.rejects(
      applyEdits(file, [['1st', 'x'], ['missing', 'y']], version),
      NotFoundError,
    )
    assert.equal((await readText(file)).text, '1st\nchanged\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('remove / move 不覆盖目标，missingOk 幂等', async () => {
  const dir = await tempDir()
  try {
    const src = join(dir, 'src.md')
    const dst = join(dir, 'dst.md')
    const version = await create(src, 'content\n')
    assert.equal(await move(src, src, version), version)

    const moved = await move(src, dst, version)
    assert.equal(moved, version)
    assert.equal((await readText(dst)).text, 'content\n')
    await assert.rejects(readText(src), NotFoundError)

    await writeFixture(dst, 'other\n')
    await assert.rejects(move(join(dir, 'x.md'), dst, version), NotFoundError)

    const dstVersion = (await readText(dst)).version
    await remove(dst, dstVersion)
    assert.equal(await remove(dst, dstVersion, true), null)
    await assert.rejects(remove(dst, dstVersion), NotFoundError)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('frontmatter 拆分、解析、渲染与往返', () => {
  assert.deepEqual(splitFrontMatter('no front matter'), [null, 'no front matter'])
  const [head, body] = splitFrontMatter('\ufeff---\r\ntitle: t\r\n---\r\n\r\nbody\r\n')
  assert.equal(head, 'title: t\r\n')
  assert.equal(body, 'body\r\n')

  const [meta, parsedBody] = parseDocument('---\ntitle: 测试\ntags:\n  - 编码/API请求\n---\n\n## A\n正文\n')
  assert.equal(meta.title, '测试')
  assert.equal(parsedBody, '## A\n正文\n')

  const rendered = renderDocument(meta, parsedBody)
  const [roundMeta, roundBody] = parseDocument(rendered)
  assert.deepEqual(roundMeta, meta)
  assert.equal(roundBody, parsedBody)

  assert.throws(() => parseDocument('---\ntitle: [bad\n---\n'), InvalidDocumentError)
  assert.throws(() => parseDocument('---\n- a\n- b\n---\n'), InvalidDocumentError)
})

test('document 读写带 version，create 已存在冲突', async () => {
  const dir = await tempDir()
  try {
    const file = join(dir, 'doc.md')
    const v1 = await createDocument(file, { title: '标题' }, '## A\n内容\n')
    const [meta, body, version] = await readDocument(file)
    assert.equal(meta.title, '标题')
    assert.equal(body, '## A\n内容\n')
    assert.equal(version, v1)
    await assert.rejects(createDocument(file, { title: 'x' }, 'body'), ConflictError)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Markdown 小节跳过 fenced code，支持读写改删', async () => {
  const dir = await tempDir()
  try {
    const file = join(dir, 'doc.md')
    await writeFixture(
      file,
      '## A\none\n\n```md\n## fake\n```\n\n## B\ntwo\n',
    )
    assert.deepEqual(await sections(file), ['A', 'B'])
    assert.equal((await readSection(file, 'A')).text, 'one\n\n```md\n## fake\n```')
    assert.equal((await readSection(file, 'B')).text, 'two')

    let version = (await readText(file)).version
    version = await appendSection(file, 'A', 'more', version)
    assert.match((await readText(file)).text, /one\n\n```md\n## fake\n```\n\nmore/)
    version = await replaceSection(file, 'B', 'three', version)
    assert.match((await readText(file)).text, /## B\n\nthree/)
    version = await deleteSection(file, 'A', version)
    assert.equal((await readText(file)).text, '## B\n\nthree\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Markdown 小节边界：重复、缺失、CRLF', async () => {
  const dir = await tempDir()
  try {
    const file = join(dir, 'doc.md')
    await writeFixture(file, '## A\none\n\n## A\ntwo\n')
    await assert.rejects(readSection(file, 'A'), AmbiguousError)
    await assert.rejects(readSection(file, 'missing'), NotFoundError)

    const crlf = join(dir, 'crlf.md')
    await writeFixture(crlf, '## A\r\none\r\n')
    await assert.rejects(readSection(crlf, 'A'), InvalidEditError)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
