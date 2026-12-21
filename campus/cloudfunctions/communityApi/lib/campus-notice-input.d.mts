export function normalizeWebSchemes(text: string): string
export function publicNotice(text: string): { notice: string, links: string[], labelledSources: string[], preferredSource: string }
export function stripNoticeLinks(text: string): string
export function isNoticeSourceLine(line: string): boolean
export function preferredNoticeSource(links: string[], labelledSources: string[]): string
export function parseNoticeJSON(content: unknown): unknown
