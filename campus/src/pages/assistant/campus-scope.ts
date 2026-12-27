import type { CampusMaterial } from '../../types/materials'
import { allCampuses, campusChoice, campusNames } from '../../../cloudfunctions/communityApi/lib/campus-area.mjs'
import { contextualQuestion } from './evidence'

export interface CampusContext {
  campus: string
  question: string
}

const onlyCampus = /^(?:如果|那么|是在|那边|那家|那个|我说错了|我问错了|我指的是|我说的是|指的是|换到|换成|改问|我是|我在|我问|学校|[去从那在是选的呢吧啊呀，,。？！?])*$/u

export function localCampusChoice(q: string) {
  return campusChoice(q.replace(/\s+/g, '').replace(/^(?:我说(?:的是)?|换到|换成|改问)/, ''))
}

export function createCampusScopes(published: CampusMaterial[]) {
  const subjects = published.flatMap(row => [row.kind === 'affair' ? row.content.title : row.content.name, ...(row.content.aliases ?? [])])
  const scopes = new Map(published.map(row => [row.id, campusNames(row.applicableTo)]))
  const names = [...new Set([...scopes.values()].flat())].sort((a, b) => b.length - a.length)
  return {
    lookup(question: string, previousQuestion = '', previous?: CampusContext) {
      const q = question.normalize('NFKC').replace(/\s+/g, '')
      const known = previous ? [...new Set([...names, previous.campus])] : names
      const choice = localCampusChoice(q)
      let requested = choice ? [choice] : campusNames(q, known, subjects)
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
        const short = name.slice(0, -2)
        const label = short.length === 1 && q.includes(`${short}区`) ? `${short}区` : short
        subject = subject.replace(q.includes(name) ? name : label, '')
      }
      const topic = choice || onlyCampus.test(subject) ? previous?.question || previousQuestion : subject
      return { campus: requested.join('、'), question: topic, topic }
    },
    records(campus: string) {
      return published.filter(row => scopes.get(row.id)?.includes(campus)
        || (names.includes(campus) && allCampuses(row.applicableTo)))
    },
  }
}
