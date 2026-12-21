/**
 * build.mjs 与 dev.mjs 共用的打包选项。
 *
 *   dist/index.js            —— 宿主半边（Node，ESM）
 *   dist/watchdog-daemon.js  —— 脚本任务的后台调度进程（Node，ESM，可独立运行）
 *   dist/client.js           —— 浏览器半边（classic script，注册到 __ModuleLoader__）
 */

import { readFile, copyFile, cp, mkdir } from 'node:fs/promises'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))

/** 必须与 package.json 的 name 一致：宿主用它在模块表里找到这个插件。 */
export const PLUGIN_ID = pkg.name

/**
 * 分词器的 wasm 没法内联进 bundle（它用 __dirname 找同目录的 wasm），
 * 构建后拷到 dist/ 与 index.js 同级，运行时由注入的 __dirname 定位。
 */
const WASM_ASSETS = [
  ['node_modules/@isdk/nlp-jieba/dist/nodejs/jieba_bg.wasm', 'dist/jieba_bg.wasm'],
]

export async function copyWasmAssets(target = 'dist') {
  await mkdir(target, { recursive: true })
  for (const [from, to] of WASM_ASSETS) {
    await copyFile(from, to.replace(/^dist\//, '').replace(/^/, `${target}/`))
  }
}

/**
 * 插件自带的 skill 必须跟着发布产物走：源码在 skills/，构建后拷到
 * dist/skills/，宿主侧用 __dirname 定位并注册。新版插件包只发布 dist，
 * 所以不能把 skills/ 留在包外。
 */
export async function copySkillAssets(target = 'dist') {
  await mkdir(target, { recursive: true })
  await cp('skills', `${target}/skills`, { recursive: true, force: true })
}

/** 浏览器产物的外壳：把 CJS bundle 包进宿主要求的 factory(require) 形态。 */
const clientBanner = `(function () {
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return;
  window.__ModuleLoader__.load({
    id: ${JSON.stringify(PLUGIN_ID)},
    factory: function (require) {
      var module = { exports: {} };
      var exports = module.exports;
`

const clientFooter = `
      return module.exports;
    },
  });
})();
`

/**
 * 每次构建变一次：客户端用它判断连上的 daemon 是不是同一份代码。
 * 没重新构建时 daemon 不会因为插件热更新而被误换掉。
 */
const BUILD_STAMP = `${pkg.version}+${Date.now().toString(36)}`

/** 宿主半边：@deepseek-ai/* 与 cordis 由宿主提供，保持 external。 */
export const nodeOptions = {
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outfile: 'dist/index.js',
  loader: { '.txt': 'text' },
  external: ['@deepseek-ai/*', 'cordis'],
  define: { __LEMON_BUILD__: JSON.stringify(BUILD_STAMP) },
  banner: {
    js: [
      "import __nodeModule from 'node:module'",
      "import __nodeUrl from 'node:url'",
      "import __nodePath from 'node:path'",
      'const require = __nodeModule.createRequire(import.meta.url)',
      'const __dirname = __nodePath.dirname(__nodeUrl.fileURLToPath(import.meta.url))',
      `// ${PLUGIN_ID} · 宿主半边 · 由 scripts/build.mjs 生成，请勿直接编辑`,
    ].join('\n'),
  },
}

/**
 * 后台调度进程：只依赖 Node 内置模块，独立入口，宿主不在也能跑。
 * 不能用宿主注入的 require/__dirname 横幅（它要能直接 `node dist/watchdog-daemon.js`）。
 */
export const daemonOptions = {
  entryPoints: ['src/host/watchdog/daemon/main.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outfile: 'dist/watchdog-daemon.js',
  loader: { '.txt': 'text' },
  external: ['@deepseek-ai/*', 'cordis'],
  define: { __LEMON_BUILD__: JSON.stringify(BUILD_STAMP) },
  banner: {
    // yaml 这类 CJS 依赖会用到 require，ESM 产物里补一个 createRequire。
    js: [
      "import __nodeModule from 'node:module'",
      'const require = __nodeModule.createRequire(import.meta.url)',
      `// ${PLUGIN_ID} · 脚本任务后台调度进程 · 由 scripts/build.mjs 生成，请勿直接编辑`,
    ].join('\n'),
  },
}

/** 浏览器半边：只 external React 系列，它们来自浏览器的共享模块表。 */
export const clientOptions = {
  entryPoints: ['src/client/index.tsx'],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  outfile: 'dist/client.js',
  external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
  loader: { '.css': 'text', '.png': 'dataurl' },
  banner: { js: clientBanner },
  footer: { js: clientFooter },
}
