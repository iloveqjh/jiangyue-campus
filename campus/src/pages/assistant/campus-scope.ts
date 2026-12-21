import type { CampusMaterial } from '../../types/materials'
import { contextualQuestion } from './evidence'

export interface CampusContext {
  campus: string
  question: string
}

// applicableTo is the published scope. A campus mentioned inside a direction,
// title or notice body is not proof that the record applies there.
function campusNames(text: string, known?: string[]): string[] {
  const names: string[] = []
  for (const match of text.matchAll(/[\p{Script=Han}a-z\d]+?校区/giu)) {
    const afterCampus = text.slice(0, match.index).endsWith('校区')
    const raw = afterCampus ? match[0].replace(/^(?:以及|[与和])/, '') : match[0]
    const exact = known?.find(name => raw.endsWith(name) && (raw === name || /(?:[在去到从问选是那成]|学校)$/.test(raw.slice(0, -name.length))))
    if (exact) {
      names.push(exact)
      continue
    }
    const stem = raw.slice(0, -2)
    // Keep place names such as 从化 and 和田 intact when indexing publishers' metadata.
    const prefix = known
      ? stem.split(/位于|关于|适用于|所在|我指的是|我说的是|换到|换成|换作|改问|请问|想问|我问|还是|学校的?|学院的?|说的是|问的是|[在去到]/u).at(-1) || ''
      : stem.replace(/^(?:适用于?|学校|本校)+/u, '')
    const name = prefix.replace(/^(?:那么|如果|[那是选查])/u, '')
    if (name && !/这个|哪个|哪一个|各个|所有|全部|^(?:[本该各全几多跨哪一两]|其他|别的|什么|两个)$/.test(name))
      names.push(`${name}校区`)
  }
  return [...new Set(names)]
}

const onlyCampus = /^(?:如果|那么|是在|那边|那家|那个|我说错了|我问错了|我指的是|我说的是|指的是|换到|换成|改问|我是|我在|我问|学校|[去从那在是选的呢吧啊呀，,。？！?])*$/u

export function createCampusScopes(published: CampusMaterial[]) {
  const scopes = new Map(published.map(row => [row.id, campusNames(row.applicableTo)]))
  const names = [...new Set([...scopes.values()].flat())].sort((a, b) => b.length - a.length)
  return {
    lookup(question: string, previousQuestion = '', previous?: CampusContext) {
      const q = question.normalize('NFKC').replace(/\s+/g, '')
      const known = previous ? [...new Set([...names, previous.campus])] : names
      let requested = campusNames(q, known)
      if (!requested.length) {
        // Keep the earlier campus selectable even after its last record is
        // withdrawn. “恩平站” is a rail destination, not a campus correction.
        const shorthand = known.find((name) => {
          const short = name.slice(0, -2)
          const index = q.indexOf(short)
          if (short.length < 2 || index < 0)
            return false
          const tail = q.slice(index + short.length)
          return (previous && onlyCampus.test(q.replace(short, ''))) || /^(?:这边|那边|这里|那里|的)/.test(tail)
        })
        if (shorthand)
          requested = [shorthand]
      }
      if (!requested.length) {
        if (!previous || !(contextualQuestion(q) || /^(?:那|它|这边|该校区|这个校区|刚才|还要|还需)/.test(q)))
          return
        return { campus: previous.campus, question, topic: previous.question }
      }
      let subject = q
      for (const name of requested) {
        subject = subject.replace(q.includes(name) ? name : name.slice(0, -2), '')
      }
      const topic = onlyCampus.test(subject) ? previous?.question || previousQuestion : subject
      return { campus: requested.join('、'), question: topic, topic }
    },
    records(campus: string) {
      return published.filter(row => scopes.get(row.id)?.includes(campus)
        || (names.includes(campus) && /^(?:全校|所有校区|各校区|全部校区)(?:通用|适用|学生|师生)?$/.test(row.applicableTo)))
    },
  }
}
