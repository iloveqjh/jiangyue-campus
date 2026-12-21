// 微信分享标题：折叠换行与多余空格，超长时截断，避免把整段正文塞进聊天卡片。
export const SHARE_TITLE_LIMIT = 30
export const CAMPUS_SHARE_COVER = '/static/campus-share.png'

export function shareTitleFrom(text: string | undefined, fallback: string, limit = SHARE_TITLE_LIMIT): string {
  const normalized = (text ?? '').replace(/\s+/gu, ' ').trim()
  if (!normalized)
    return fallback
  if (normalized.length <= limit)
    return normalized
  return `${normalized.slice(0, limit).trimEnd()}…`
}

// 朋友圈分享不支持自定义 path，只接受当前页面的 query，这里统一编码与空值处理。
export function shareQuery(params: Record<string, string | undefined>): string {
  const pairs: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value)
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  }
  return pairs.join('&')
}
