/** file-base 错误类型：与 Python runtime 的语义保持一致。 */

export class FileBaseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

export class NotFoundError extends FileBaseError {
  constructor(public readonly path: string, message = '文件不存在') {
    super(`${path}: ${message}`)
  }
}

export class ConflictError extends FileBaseError {
  constructor(
    public readonly path: string,
    public readonly expected: string | null,
    public readonly current: string | null,
  ) {
    super(
      `${path}: 版本冲突（expected=${expected ?? 'null'}, current=${current ?? 'null'}）`,
    )
  }
}

export class AmbiguousError extends FileBaseError {
  constructor(
    public readonly path: string,
    public readonly fragment: string,
    public readonly count: number,
  ) {
    super(`${path}: "${fragment}" 出现了 ${count} 次，必须唯一`)
  }
}

export class InvalidEditError extends FileBaseError {}
export class InvalidDocumentError extends FileBaseError {}
