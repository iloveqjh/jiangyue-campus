const escapedWebScheme = /\b(https?)\\*[:：]\\*[/／]\\*[/／]/giu
const noticeUrlPattern = /https?:\/\/[^\s<>"“”'‘’，。；、！？（）【】《》［］「」『』\x60]+/giu
const sourceLabel = /^(?:[\p{L}\p{N}·-]{0,20}(?:赛区|赛道)的?)?(?:原通知链接|来源链接|原文链接|公告原文|通知原文|原文出处|出处|官网(?:在这里|链接)?|官方网站(?:链接)?|官方(?:公告|报名)(?:链接)?)(?:\s*[：:]|\]\(\s*<?https?:\/\/)/u
const privateLink = '[已省略非公开链接]'
const credentialKey = /^(?:access.?token|refresh.?token|auth|authorization|token|password|app.?secret|api.?key|credential|secret|signature|x-amz-(?:signature|credential|security-token))$/iu

export function normalizeWebSchemes(text) {
  return text.replace(escapedWebScheme, '$1://')
}

// Works in the WeChat JS runtime as well as Node, without Node's net module
// or browser URL globals. Keep the original spelling as the source identity.
function isPublicLink(value) {
  const authority = /^https:\/\/([^/?#]+)/iu.exec(value)?.[1]
  if (!authority || value.length > 500 || /[\s\\\p{Cc}]/u.test(value))
    return false
  const parts = /^([\p{L}\p{N}.-]+)(?::(\d{1,5}))?$/u.exec(authority)
  if (!parts || (parts[2] && Number(parts[2]) > 65535))
    return false
  const hostname = parts[1].normalize('NFKC').toLowerCase().replace(/\.$/u, '')
  const labels = hostname.split('.')
  if (labels.length < 2 || labels.some(label => !/^[\p{L}\p{N}-]+$/u.test(label)) || /^(?:local|localhost|internal|0x[\da-f]+|\d+)$/u.test(labels[labels.length - 1]))
    return false
  try {
    for (const [, key] of value.matchAll(/[?&#]([^=?&#]+)(?=[=&#]|$)/gu)) {
      if (credentialKey.test(decodeURIComponent(key)))
        return false
    }
  }
  catch { return false }
  return true
}

function noticeLink(match, wholeInput) {
  // A bare pasted URL may intentionally end in punctuation.
  if (match === wholeInput)
    return match
  // Retain matching parentheses in a URL path, excluding the Markdown wrapper.
  const url = match.replace(/[.,;!?}\]]+$/u, '')
  const extra = (url.match(/\)/gu)?.length || 0) - (url.match(/\(/gu)?.length || 0)
  const suffix = url.match(/\)+$/u)?.[0] || ''
  return extra > 0 && suffix ? url.slice(0, -Math.min(extra, suffix.length)) : url
}

export function isNoticeSourceLine(line) {
  const label = line.trim().replace(/^(?:(?:>+|#{1,6}|[-*+]|\d+[.)、])\s+)+/u, '').replace(/\*{2}|__|\x60/gu, '').replace(/^\[/u, '')
  return sourceLabel.test(label)
}

export function preferredNoticeSource(links, labelledSources) {
  const labelled = labelledSources.filter(link => links.includes(link))
  return labelled.length === 1 ? labelled[0] : links.length === 1 ? links[0] : ''
}

export function publicNotice(text) {
  const links = new Set()
  const labelled = new Set()
  const normalized = normalizeWebSchemes(text)
  const wholeInput = normalized.trim()
  // Keep original newlines and any punctuation following a rejected URL.
  const notice = normalized.replace(/[^\r\n]+/gu, (line) => {
    const sourceLine = isNoticeSourceLine(line)
    return line.replace(noticeUrlPattern, (match) => {
      const link = noticeLink(match, wholeInput)
      if (!isPublicLink(link))
        return privateLink + match.slice(link.length)
      links.add(link)
      if (sourceLine)
        labelled.add(link)
      return match
    })
  })
  const options = [...links]
  const labelledSources = [...labelled]
  return { notice, links: options, labelledSources, preferredSource: preferredNoticeSource(options, labelledSources) }
}

export function stripNoticeLinks(text) {
  const normalized = normalizeWebSchemes(text)
  const wholeInput = normalized.trim()
  return normalized.replace(noticeUrlPattern, match => match.slice(noticeLink(match, wholeInput).length)).split(privateLink).join('')
}

export function parseNoticeJSON(content) {
  if (typeof content !== 'string')
    return
  const body = content.trim()
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/iu.exec(body)
  try {
    return JSON.parse(fenced?.[1] ?? body)
  }
  catch { return undefined }
}
