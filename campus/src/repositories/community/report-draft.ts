import type { ReportTextIssue } from '../../types/community'
import { createCopyAction } from '../../utils/clipboard'

const messages: Record<ReportTextIssue, string> = {
  CONTENT_REJECTED: '文字未通过内容审核。',
  MODERATION_UNAVAILABLE: '文字审核暂时不可用。',
  RATE_LIMITED: '文字审核请求过于频繁。',
  ALREADY_HANDLED: '此条记录已有提交结果，本次文字未补入。',
}

export function reportDraftPrefix(mode: string, environment: string, userId: string) {
  return `nanyue:report-draft:v1:${[mode, environment, userId].map(encodeURIComponent).join(':')}:`
}

export function readReportDraft(key: string): string {
  try {
    const value: unknown = uni.getStorageSync(key)
    return typeof value === 'string' ? value : ''
  }
  catch { return '' }
}

export function saveReportDraft(key: string, value: string) {
  if (!value)
    return true
  try {
    uni.setStorageSync(key, value)
    return true
  }
  catch { return false }
}

export function clearReportDraft(key: string, submitted: string) {
  if (!submitted || readReportDraft(key) !== submitted)
    return
  try {
    uni.removeStorageSync(key)
  }
  catch { /* The saved text can still be accessed on this device. */ }
}

export function showReportTextIssue(issue: ReportTextIssue, action: string, draft: string, saved: boolean, isCurrent: () => boolean) {
  const copy = createCopyAction()
  return uni.showModal({
    title: action,
    content: `${messages[issue]}${saved ? '本次文字已保存在本机草稿中。' : '草稿未能保存，请复制后自行保留。'}`,
    showCancel: true,
    cancelText: '关闭',
    confirmText: '复制草稿',
  }).then((result) => {
    if (result.confirm)
      return copy(draft, isCurrent)
  })
}
