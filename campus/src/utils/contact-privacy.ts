// A reminder only: numbers can be ordinary text and contact details can be obfuscated.
export function mayContainContact(content: string): boolean {
  return /(?:^|\D)1[3-9]\d{9}(?:\D|$)/.test(content)
    || /(?:微信|wechat|wx|v信)(?:号|id)?[:：=]?[\w-]{5,}/i.test(content.replace(/\s+/g, ''))
}
