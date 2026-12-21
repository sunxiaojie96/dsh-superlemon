/** 让 TypeScript 接受 `import css from './panel.css'`；esbuild 以 text loader 内联。 */
declare module '*.css' {
  const content: string
  export default content
}
