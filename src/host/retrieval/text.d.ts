/** 让 TypeScript 接受 `import text from '../../../assets/stopwords/x.txt'`；esbuild 以 text loader 内联。 */
declare module '*.txt' {
  const content: string
  export default content
}
