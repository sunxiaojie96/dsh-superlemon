/** memory 业务层的字段错误与校验错误。 */

export class FieldError {
  constructor(
    public readonly field: string,
    public readonly message: string,
  ) {}
}

export class ValidationError extends Error {
  constructor(public readonly errors: readonly FieldError[]) {
    super(errors.map((error) => `${error.field}: ${error.message}`).join('；'))
    this.name = 'ValidationError'
  }
}
