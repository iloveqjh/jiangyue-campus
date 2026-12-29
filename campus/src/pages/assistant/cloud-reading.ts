import type { CloudTransport } from '../../repositories/community/runtime'
import type { CampusMaterial } from '../../types/materials'
import type { SearchResult } from '../../types/search'
import { campusChoice } from '../../../cloudfunctions/communityApi/lib/campus-area.mjs'
import { privateCampusQuestion } from './agent'
import { asksLiveArrival } from './evidence'

export interface ReadingRequest { question: string, materialId: string, revision: number }

export function readingRequest(question: string, sources: SearchResult[], directory: CampusMaterial[]): ReadingRequest | undefined {
  if (sources.length !== 1 || !['campus-service', 'nearby-place'].includes(sources[0]!.type) || privateCampusQuestion(question))
    return
  // Keep schedules, specifications and relative-day answers on the structured rules.
  const normalized = question.normalize('NFKC')
  if (asksLiveArrival(normalized))
    return
  if (campusChoice(normalized))
    return
  if (/时间|几点|营业|开门|关门|开放|周末|双休日|星期|礼拜|周[一二三四五六日天]|今天|明天|本学期|截止|报名|末班|首班|开通|a[0-6](?!\d)|彩印|彩色|黑白|双面/i.test(normalized))
    return
  const item = directory.find(row => row.id === sources[0]!.sourceId && row.state === 'published')
  if (item && (item.kind === 'service' || item.kind === 'nearby') && Number.isSafeInteger(item.revision) && item.revision > 0)
    return { question, materialId: item.id, revision: item.revision }
}

export async function readWithModel(transport: CloudTransport, request: ReadingRequest): Promise<string | undefined> {
  if (privateCampusQuestion(request.question))
    return
  const result = await transport('answerCampusQuestion', request) as {
    ok?: boolean
    data?: { mode?: string, text?: string, materialId?: string, revision?: number }
  } | null
  const data = result?.data
  if (result?.ok && data?.mode === 'model' && data.materialId === request.materialId
    && data.revision === request.revision && typeof data.text === 'string' && data.text.trim()) {
    return data.text.trim()
  }
}
