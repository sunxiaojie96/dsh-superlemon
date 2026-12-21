/**
 * Typert Remote 方法标记。
 *
 * DSH 的 @Remote 装饰器最终会在类原型上写入同样形状的 descriptor。
 * 这里用普通函数完成标记，避免 esbuild 对标准装饰器的转换差异。
 */

const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods'

export function markRemoteMethods(prototype: object, methods: readonly string[]): void {
  Object.defineProperty(prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(
        methods.map((method) =>
          Object.freeze({
            method,
            invocation: Object.freeze({ kind: 'direct' as const }),
          }),
        ),
      ),
    }),
  })
}
