import type { MaterialsRepository } from '../../repositories/materials/contract'
import type { MaterialInput } from '../../types/materials'
import type { CampusService, OpeningRule } from '../../types/services'
import { allMaterialPages } from '../../repositories/materials/load-all'

// One rule per line: weekdays (1=Monday), space, same-day HH:mm-HH:mm intervals.
export function parseOpeningRules(input: string): OpeningRule[] | undefined {
  if (!input.trim())
    return undefined
  return input.trim().split('\n').map((line) => {
    const match = line.trim().match(/^([1-7](?:,[1-7])*)\s+(\S.*)$/)
    if (!match)
      throw new Error('开放时间格式：星期数字 空格 起止时段；每行一条。')
    const weekdays = match[1]!.split(',').map(Number) as OpeningRule['weekdays']
    if (new Set(weekdays).size !== weekdays.length)
      throw new Error('同一行的星期不能重复。')
    const periods = match[2]!.split(',').map((item) => {
      const parts = item.trim().match(/^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/)
      if (!parts || parts[1]! >= parts[2]!)
        throw new Error('开放时段需使用同日 HH:mm-HH:mm，结束晚于开始。')
      return { start: parts[1]!, end: parts[2]! }
    })
    return { weekdays, periods }
  })
}
export function formatOpeningRules(rules?: OpeningRule[]): string {
  return (rules || []).map(rule => `${rule.weekdays.join(',')} ${rule.periods.map(period => `${period.start}-${period.end}`).join(',')}`).join('\n')
}

// Text schedules preserve approximate times and missing weekday rules. They must
// not accidentally leave an older exact schedule available for status inference.
export function serviceOpeningFields(openingText: string, preciseRules: string): Pick<CampusService, 'openingText' | 'openingHours'> {
  if (openingText.trim() && preciseRules.trim())
    throw new Error('文字时间与精确每周时段只能保留一种，请先清空另一项。')
  return {
    openingText: openingText.trim() || undefined,
    openingHours: parseOpeningRules(preciseRules),
  }
}

export interface InitialServiceEntry { initialKey: string, input: MaterialInput }
export interface InitialServiceResult { initialKey: string, title: string, status: 'published' | 'existing' | 'failed', message: string }

// Explicit admin action only. Deterministic identity includes withdrawn records;
// running this again never republishes or overwrites a maintained entry.
export async function importInitialServices(
  repository: Pick<MaterialsRepository, 'mode' | 'listManaged' | 'save'>,
  initial: InitialServiceEntry[],
  onProgress?: (results: InitialServiceResult[]) => void,
  isCurrent?: () => boolean,
): Promise<InitialServiceResult[]> {
  if (repository.mode !== 'cloud')
    throw new Error('首批资料仅可由云端管理员手动录入，本地预览不会发布资料。')
  const managed = async () => new Set((await allMaterialPages(cursor => repository.listManaged(cursor), isCurrent)).map(item => item.id))
  const existing = await managed()
  const results: InitialServiceResult[] = []
  for (const entry of initial) {
    if (isCurrent && !isCurrent())
      break
    const title = entry.input.kind === 'service' ? (entry.input.content as CampusService).name : '校园资料'
    const id = `material_initial_${entry.initialKey}`
    let result: InitialServiceResult
    if (entry.input.kind !== 'service' || entry.input.materialId || entry.input.expectedRevision !== undefined) {
      result = { initialKey: entry.initialKey, title, status: 'failed', message: '首批录入只接受新的校园服务，不接受更新原资料。' }
    }
    else if (existing.has(id)) {
      result = { initialKey: entry.initialKey, title, status: 'existing', message: '已存在，保留当前内容及发布／撤下状态。' }
    }
    else {
      try {
        const saved = await repository.save({ ...entry.input, initialKey: entry.initialKey }, `initial-service-v1-${entry.initialKey}`)
        if (saved.id !== id || saved.kind !== 'service')
          throw new Error('录入结果与预期资料不一致，请重新读取目录确认。')
        existing.add(id)
        result = { initialKey: entry.initialKey, title, status: saved.state === 'published' ? 'published' : 'existing', message: saved.state === 'published' ? '已发布。' : '已存在且当前已撤下，未重新发布。' }
      }
      catch (cause) {
        if (isCurrent && !isCurrent())
          break
        // A response can be lost after commit, or another admin can import first.
        // Re-read before declaring failure; never retry by overwriting a row.
        let present = false
        try {
          present = (await managed()).has(id)
        }
        catch {
          // Failed verification does not turn an uncertain write into success.
        }
        if (present) {
          existing.add(id)
          result = { initialKey: entry.initialKey, title, status: 'existing', message: '重新读取已确认资料存在，保留当前版本。' }
        }
        else {
          result = { initialKey: entry.initialKey, title, status: 'failed', message: cause instanceof Error ? cause.message : '录入未确认，请稍后重试。' }
        }
      }
    }
    if (isCurrent && !isCurrent())
      break
    results.push(result)
    onProgress?.([...results])
  }
  return results
}
