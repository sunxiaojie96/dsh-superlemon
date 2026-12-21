/**
 * 客户端侧的资源声明。
 *
 * PNG 由 scripts/build-options.mjs 里的 dataurl loader 内联进 dist/client.js，
 * 静态 import 得到的是一段 data: URL 字符串，所以可以直接当 <img src> 用。
 */

declare module '*.png' {
  const src: string
  export default src
}
