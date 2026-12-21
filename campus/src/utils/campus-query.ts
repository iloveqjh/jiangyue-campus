export function normalizeSearchText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '').replace(/饭堂/g, '食堂')
}
