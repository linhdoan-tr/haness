/**
 * Custom error types for payment settlement system
 */

export class HarnessError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'HarnessError';
  }
}
