import { normalizeWebSchemes } from './campus-notice-input.mjs'
import { keepsAccountOrInboxLocal } from './campus-sections.mjs'

const categories = ['audience', 'schedule', 'eligibility', 'registration', 'deadline']
const attributions = ['notice', 'reported', 'suggestion']
const factFields = ['category', 'attribution', 'text']
const maxText = 220
export const maxCloudNoticeFacts = 16
export const maxCloudNoticeIndices = 5

function containsNonpublicText(value) {
  const normalized = normalizeWebSchemes(value.normalize('NFKC')).replace(/[\u200B-\u200D\u2060\uFEFF\\]/gu, '')
  const digits = normalized.replace(/(?<=\d)[\s().\p{Dash_Punctuation}]+(?=\d)/gu, '')
  return keepsAccountOrInboxLocal(normalized)
    || /[a-z][a-z0-9+.-]*\s*:\s*\/\s*\/|(?:https?|mailto|tel|www)\s*[:.]|(?:[a-z0-9-]+\.)+[a-z]{2,63}(?![a-z0-9-])/iu.test(normalized)
    || /联系人|联络人|联系方式|个人微信|个人资料|投稿备注|审核备注|内部备注|私密备注|内部资料|仅内部|内部群|提取码|验证码|访问凭证|(?:姓名|学号|身份证|手机号|号码|固话|电话|邮箱|微信号|qq号|网盘密码|password|token|secret|api[_-]?key)\s*[:=]/iu.test(normalized)
    || /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/iu.test(normalized)
    || /(?<!\d)(?:1[3-9]\d{9}|\d{17}[\dx]|\d{15})(?!\d)/iu.test(digits)
    || /(?<!\d)0\d{2,3}[-\s]\d{7,8}(?!\d)/u.test(normalized)
}

export function isCloudNoticeFact(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return false
  const keys = Object.keys(value)
  return keys.length === factFields.length && keys.every(key => factFields.includes(key))
    && categories.includes(value.category) && attributions.includes(value.attribution)
    && typeof value.text === 'string' && !!value.text.trim() && value.text.length <= maxText
    && !containsNonpublicText(value.text)
}
