export class PendingRequest {
  private pending?: { key: string, requestId: string }
  private readonly createId: () => string

  constructor(createId: () => string) {
    this.createId = createId
  }

  requestId(key: string): string {
    if (this.pending?.key !== key)
      this.pending = { key, requestId: this.createId() }
    return this.pending.requestId
  }

  succeeded(key: string, requestId: string): void {
    if (this.pending?.key === key && this.pending.requestId === requestId)
      this.pending = undefined
  }

  abandon(): void {
    this.pending = undefined
  }
}
