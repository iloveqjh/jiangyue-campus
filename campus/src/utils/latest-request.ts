export class LatestRequest {
  private revision = 0

  begin(): number {
    return ++this.revision
  }

  isCurrent(revision: number): boolean {
    return revision === this.revision
  }
}
