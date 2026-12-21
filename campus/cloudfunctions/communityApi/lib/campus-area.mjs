// A selection is a short answer to a clarification, not a new directory search.
export function campusChoice(text) {
  const q = text.normalize('NFKC').replace(/\s+/gu, '')
  if (/什么|怎么|哪[个儿里]|在哪|属于|区.*区|[这该哪各本]个?校区/.test(q))
    return
  const match = /^(?:我指的是|我说的是|指的是|我在|[那是在选])?([东西南北中]区|[\p{Script=Han}a-z\d]{1,12}校区)(?:的?(?:那边|那家|那一?个|这边|这家))?[的呢吧呀啊吗]?[?。!]*$/iu.exec(q)
  return match?.[1].replace(/^([东西南北中])区$/u, '$1校区')
}

// Only the published scope can qualify a record. Neither titles nor directions in its body count.
export function campusNames(value = '', known, subjects = []) {
  const text = value.normalize('NFKC').replace(/\s+/gu, '')
  const names = []
  const pattern = /[东西南北中]区(?!域)|(?:(?![东西南北中]区)[\p{Script=Han}a-z\d])+?校区/giu
  for (const match of text.matchAll(pattern)) {
    const afterCampus = text.slice(0, match.index).endsWith('区')
    const raw = afterCampus ? match[0].replace(/^(?:以及|[与和])/, '') : match[0]
    if (raw.length === 2) {
      names.push(`${raw[0]}校区`)
      continue
    }
    const exact = known?.find(name => raw.endsWith(name) && (raw === name || /(?:[在去到从问选是那成]|学校)$/.test(raw.slice(0, -name.length))))
    if (exact) {
      names.push(exact)
      continue
    }
    const stem = raw.slice(0, -2)
    // Do not turn a proper name such as 河东校区 into 东校区 on suffix alone.
    if (known && /[东西南北中]$/u.test(stem) && subjects.some(title => title.length >= 2 && stem.slice(0, -1).endsWith(title))) {
      names.push(raw.slice(-3))
      continue
    }
    const prefix = known
      ? stem.split(/位于|关于|适用于|所在|我指的是|我说的是|换到|换成|换作|改问|请问|想问|我问|还是|学校的?|学院的?|说的是|问的是|[在去到]/u).at(-1) || ''
      : stem.replace(/^(?:适用于?|学校|本校)+/u, '')
    const name = prefix.replace(/^(?:那么|如果|[那是选查])/u, '')
    if (name && !/这个|哪个|哪一个|各个|所有|全部|^(?:[本该各全几多跨哪一两]|其他|别的|什么|两个)$/.test(name))
      names.push(`${name}校区`)
  }
  return [...new Set(names)]
}

export function allCampuses(scope) {
  return /^(?:全校|所有校区|各校区|全部校区)(?:通用|适用|学生|师生)?$/u.test(scope)
}
