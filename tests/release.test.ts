import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'

const RELEASE_SCRIPT = join(process.cwd(), 'scripts/release.mjs')
const DEFAULT_CHANGELOG = [
  '# 变更记录',
  '',
  '## [1.2.4] - 2026-12-24',
  '',
  '- 更新的版本',
  '',
  '## [1.2.3] - 2026-12-23',
  '',
  '- 功能 A',
  '- 修复 B',
  '',
  '## [1.2.0] - 2026-12-01',
  '',
  '- 旧版本',
  '',
].join('\n')

interface FixtureOptions {
  version?: string
  pkg?: Record<string, unknown>
  lockVersion?: string
  lockRootVersion?: string
  changelog?: string
}

function makeFixture(t: { after(fn: () => void): void }, options: FixtureOptions = {}): string {
  const version = options.version ?? '1.2.3'
  const root = mkdtempSync(join(tmpdir(), 'superlemon-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pkg = {
    name: 'dsh-superlemon',
    version,
    repository: { type: 'git', url: 'git+https://example.invalid/repo.git' },
    ...options.pkg,
  }
  const lock = {
    name: 'dsh-superlemon',
    version: options.lockVersion ?? version,
    lockfileVersion: 3,
    packages: {
      '': {
        name: 'dsh-superlemon',
        version: options.lockRootVersion ?? version,
      },
    },
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2))
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(lock, null, 2))
  writeFileSync(join(root, 'CHANGELOG.md'), options.changelog ?? DEFAULT_CHANGELOG)
  return root
}

function runRelease(args: string[]) {
  return spawnSync(process.execPath, [RELEASE_SCRIPT, ...args], { encoding: 'utf8' })
}

test('release metadata：标签、锁文件和版本说明一致时 check 通过', (t) => {
  const root = makeFixture(t)
  const result = runRelease(['check', '--tag', 'v1.2.3', '--root', root])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /dsh-superlemon@1\.2\.3/)
})

test('release notes：只输出目标版本的 CHANGELOG 正文并支持写文件', (t) => {
  const root = makeFixture(t)
  const expected = '- 功能 A\n- 修复 B\n'
  const printed = runRelease(['notes', '--tag', 'v1.2.3', '--root', root])
  assert.equal(printed.status, 0, printed.stderr)
  assert.equal(printed.stdout, expected)

  const out = join(root, 'notes.md')
  const written = runRelease(['notes', '--tag', 'v1.2.3', '--root', root, '--out', out])
  assert.equal(written.status, 0, written.stderr)
  assert.equal(written.stdout, '')
  assert.equal(readFileSync(out, 'utf8'), expected)
})

const REJECTIONS: Array<{
  name: string
  options?: FixtureOptions
  tag?: string
  expected: string
}> = [
  {
    name: '标签缺少 v 前缀',
    tag: '1.2.3',
    expected: '版本标签必须以 v 开头',
  },
  {
    name: '标签与 package.json 版本不一致',
    tag: 'v1.2.4',
    expected: '标签 v1.2.4 与 package.json 版本 1.2.3 不一致',
  },
  {
    name: '预发布标签不是稳定版本',
    tag: 'v1.2.3-beta.1',
    expected: '稳定语义化版本 vX.Y.Z',
  },
  {
    name: '包声明 private',
    options: { pkg: { private: true } },
    expected: '标记了 private',
  },
  {
    name: '缺少 provenance 所需的仓库地址',
    options: { pkg: { repository: undefined } },
    expected: '缺少 repository.url',
  },
  {
    name: 'lock 顶层版本不一致',
    options: { lockVersion: '1.2.2' },
    expected: 'package-lock.json 顶层版本 1.2.2 与 1.2.3 不一致',
  },
  {
    name: 'lock 根包版本不一致',
    options: { lockRootVersion: '1.2.2' },
    expected: 'packages[""].version 与 1.2.3 不一致',
  },
  {
    name: '缺少目标版本的 CHANGELOG 段落',
    options: { changelog: DEFAULT_CHANGELOG.replace('## [1.2.3] - 2026-12-23', '## [9.9.9] - 2026-12-23') },
    expected: '缺少 "## [1.2.3] - YYYY-MM-DD" 段落',
  },
  {
    name: '目标版本段落重复',
    options: { changelog: `## [1.2.3] - 2026-12-23\n\n- 重复段落\n\n${DEFAULT_CHANGELOG}` },
    expected: '出现了 2 次',
  },
  {
    name: '目标版本段落为空',
    options: { changelog: '# 变更记录\n\n## [1.2.3] - 2026-12-23\n\n## [1.2.0] - 2026-12-01\n\n- 旧版本\n' },
    expected: '没有发布说明',
  },
  {
    name: '日期不存在',
    options: { changelog: DEFAULT_CHANGELOG.replace('## [1.2.3] - 2026-12-23', '## [1.2.3] - 2026-02-30') },
    expected: '日期无效：2026-02-30',
  },
]

for (const entry of REJECTIONS) {
  test(`release check：拒绝${entry.name}`, (t) => {
    const root = makeFixture(t, entry.options)
    const result = runRelease(['check', '--tag', entry.tag ?? 'v1.2.3', '--root', root])
    assert.equal(result.status, 1)
    assert.ok(result.stderr.includes(entry.expected), result.stderr)
  })
}

interface WorkflowStep {
  uses?: string
  run?: string
  with?: Record<string, unknown>
  if?: string
  env?: Record<string, unknown>
}

interface WorkflowJob {
  environment?: string
  needs?: string
  permissions?: Record<string, string>
  steps?: WorkflowStep[]
}

interface Workflow {
  on?: Record<string, unknown>
  permissions?: Record<string, string>
  jobs?: Record<string, WorkflowJob>
}

function readWorkflow(name: string): Workflow {
  return parse(readFileSync(join(process.cwd(), '.github/workflows', name), 'utf8')) as Workflow
}

test('CI workflow：在 main 和 PR 上使用最小权限验证类型、测试和构建', () => {
  const workflow = readWorkflow('ci.yml')
  assert.deepEqual(workflow.on?.push, { branches: ['main'] })
  assert.ok(workflow.on !== undefined && 'pull_request' in workflow.on)
  assert.equal(workflow.permissions?.contents, 'read')
  const job = workflow.jobs?.verify
  assert.ok(job?.steps !== undefined && job.steps.length > 0)
  const text = JSON.stringify(job.steps)
  for (const command of ['npm ci', 'npm run typecheck', 'npm test', 'npm run build']) {
    assert.ok(job.steps.some((step) => step.run === command), `缺少命令 ${command}`)
  }
  assert.match(text, /actions\/checkout@[0-9a-f]{40}/)
  assert.match(text, /actions\/setup-node@[0-9a-f]{40}/)
  assert.doesNotMatch(text, /secrets\.|NPM_TOKEN|id-token/)
})

test('Release workflow：凭 OIDC 可信发布并只给发布作业短期身份权限', () => {
  const workflow = readWorkflow('release.yml')
  assert.deepEqual(workflow.on?.push, { tags: ['v*.*.*'] })
  assert.equal(workflow.permissions?.contents, 'read')

  const verify = workflow.jobs?.verify
  assert.ok(verify?.steps !== undefined)
  assert.equal(verify.environment, undefined)
  assert.deepEqual(verify.permissions, { contents: 'read' })
  const verifyCheckout = verify.steps.find((step) => step.uses?.startsWith('actions/checkout@'))
  assert.ok(verifyCheckout !== undefined)
  assert.equal(verifyCheckout.with?.['fetch-depth'], 0)
  assert.equal(verifyCheckout.with?.['persist-credentials'], false)
  const verifyText = JSON.stringify(verify)
  assert.match(verifyText, /actions\/checkout@[0-9a-f]{40}/)
  assert.match(verifyText, /git fetch --no-tags origin main/)
  assert.match(verifyText, /git merge-base --is-ancestor/)
  assert.doesNotMatch(verifyText, /id-token|secrets\.|NPM_TOKEN/)

  const publish = workflow.jobs?.publish
  assert.ok(publish?.steps !== undefined)
  assert.equal(publish.needs, 'verify')
  assert.equal(publish.environment, 'release')
  assert.deepEqual(publish.permissions, { contents: 'read', 'id-token': 'write' })
  const publishRuns = publish.steps.map((step) => step.run ?? '')
  const commandOrder = [
    'scripts/release.mjs check',
    'npm run typecheck',
    'npm test',
    'npm run build',
    'npm publish --provenance --access public',
  ]
  let previous = -1
  for (const needle of commandOrder) {
    const index = publishRuns.findIndex((run) => run.includes(needle))
    assert.ok(index > previous, `发布作业缺少或错序：${needle}`)
    previous = index
  }
  assert.ok(publishRuns.some((run) => run.includes('npm install --global npm@11.5.1')))
  const publishText = JSON.stringify(publish)
  assert.doesNotMatch(publishText, /NPM_TOKEN|NODE_AUTH_TOKEN|secrets\.|registry-url/)

  const githubRelease = workflow.jobs?.['github-release']
  assert.ok(githubRelease?.steps !== undefined)
  assert.equal(githubRelease.needs, 'publish')
  assert.deepEqual(githubRelease.permissions, { contents: 'write' })
  const releaseText = JSON.stringify(githubRelease)
  assert.ok(releaseText.includes('scripts/release.mjs notes'))
  assert.ok(releaseText.includes('gh release create'))
  assert.ok(releaseText.includes('--verify-tag'))
  assert.ok(releaseText.includes('GH_TOKEN'))
  assert.doesNotMatch(releaseText, /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN|id-token/)
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN/)
})

test('Release tag ancestry：只有 main 历史中的提交能通过 verify 脚本', (t) => {
  const workflow = readWorkflow('release.yml')
  const verify = workflow.jobs?.verify?.steps?.find((step) => step.run?.includes('git merge-base --is-ancestor'))
  assert.ok(verify?.run !== undefined)

  const root = mkdtempSync(join(tmpdir(), 'superlemon-release-git-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd: work, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const runGit = (args: string[], cwd: string) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  }
  const verifyCommit = (sha: string) => spawnSync('bash', ['-eo', 'pipefail', '-c', verify.run!], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_SHA: sha, GITHUB_REF_NAME: 'v9.9.9' },
  })

  runGit(['init', '--bare', origin], root)
  runGit(['init', '-b', 'main', work], root)
  runGit(['config', 'user.name', 'Release Test'], work)
  runGit(['config', 'user.email', 'release-test@example.invalid'], work)
  writeFileSync(join(work, 'base.txt'), 'base\n')
  runGit(['add', 'base.txt'], work)
  runGit(['commit', '-m', 'base'], work)
  runGit(['remote', 'add', 'origin', origin], work)
  runGit(['push', 'origin', 'main:refs/heads/main'], work)

  runGit(['switch', '-c', 'feature'], work)
  writeFileSync(join(work, 'feature.txt'), 'feature\n')
  runGit(['add', 'feature.txt'], work)
  runGit(['commit', '-m', 'feature'], work)
  const featureSha = git(['rev-parse', 'HEAD'])

  const rejected = verifyCommit(featureSha)
  assert.equal(rejected.status, 1)
  assert.match(`${rejected.stdout}${rejected.stderr}`, /不在 main 的历史中/)

  runGit(['switch', 'main'], work)
  runGit(['merge', '--no-ff', 'feature', '-m', 'merge feature'], work)
  runGit(['push', 'origin', 'main:refs/heads/main'], work)
  const accepted = verifyCommit(featureSha)
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /已在 main 的历史中/)
})
