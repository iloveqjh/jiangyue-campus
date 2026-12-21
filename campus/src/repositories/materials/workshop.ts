import type { CampusMaterial, MaterialDetail, MaterialFeedback, MaterialInput } from '../../types/materials'
import type { NearbyPlace } from '../../types/nearby'
import type { CampusService } from '../../types/services'
import type { StudentAffair } from '../../types/student-affairs'
import type { MaterialsRepository } from './contract'
import type { WorkshopActor } from './workshop-actor'
import { materialTitle } from '../../utils/nearby'
import { campusMaterialDay, materialAvailability, materialEffectiveDates } from './availability'
import { getWorkshopActor } from './workshop-actor'

export type { WorkshopActor } from './workshop-actor'
export { getWorkshopActor, setWorkshopActor } from './workshop-actor'
interface WorkshopFeedback extends MaterialFeedback {
  // Feedback saved before local identities existed has no known submitter.
  submittedBy?: WorkshopActor
}
type WorkshopMaterial = CampusMaterial & { previousPublic?: CampusMaterial }
interface WorkshopData {
  version: 1
  materials: WorkshopMaterial[]
  feedback: WorkshopFeedback[]
  receipts: { request: string, payload: string, id: string, actor?: WorkshopActor }[]
}

const key = 'nanyue:materials-workshop:v1'
const prefix = 'demo_material_'

function requireMaintainer() {
  const actor = getWorkshopActor()
  if (actor !== 'maintainer')
    throw new Error('请先切换为演示维护者。')
  return actor
}

export function isWorkshopMaterial(id: string) {
  return id.startsWith(prefix)
}

function seed(now: number): WorkshopData {
  const day = (offset: number) => campusMaterialDay(now + offset * 86400000)
  const common = { state: 'published' as const, revision: 1, createdAt: now, updatedAt: now, applicableTo: '仅本机演示' }
  return { version: 1, receipts: [], feedback: [], materials: [
    { ...common, id: 'demo_material_competition', kind: 'affair', content: {
      id: 'demo_material_competition',
      title: '演示 · 校园设计赛报名',
      publisher: '校园设计赛演示组',
      originalText: '校园设计赛模拟通知\n本次为产品演示。演示参与者准备一页作品说明，并在模拟报名窗口内完成材料核对。具体日期以本条通知的开始、截止栏为准。',
      aliases: ['演示比赛', '设计赛'],
      category: 'competition',
      summary: '阅读模拟通知，加入近期，查看变更后的截止日期。',
      startAt: day(-1),
      deadline: day(7),
      verificationStatus: 'demo',
      verifiedAt: day(0),
      applicableTo: '演示学生',
      source: '虚构通知 · 校园设计赛演示组',
      materials: ['一页作品说明'],
      process: ['查看示例要求', '准备作品说明'],
      versionLabel: '首次发布',
    } },
    { ...common, id: 'demo_material_bookshop', kind: 'nearby', content: {
      id: 'demo_material_bookshop',
      name: '演示 · 校园书屋',
      category: 'weekend',
      categoryLabel: '书店',
      reviewPilot: 'local-demo',
      summary: '虚构的新店，用于体验店铺资料更新与纠错。',
      aliases: ['校园书屋', '书店'],
      suitableFor: '阅读和自习',
      reason: '演示店铺资料维护',
      departurePoint: '',
      locationVerified: false,
      evidence: 'public-source',
      source: '本机演示店铺档案',
      verifiedAt: day(0),
    } },
  ] }
}

function edition({ previousPublic: _, ...material }: WorkshopMaterial): CampusMaterial {
  return material
}

function versionOnDay(row: WorkshopMaterial | undefined, today: string): CampusMaterial | undefined {
  if (row?.state !== 'published')
    return undefined
  return row.effectiveFrom && row.effectiveFrom > today ? row.previousPublic : edition(row)
}

function publicAt(row: WorkshopMaterial | undefined, today: string): MaterialDetail {
  if (!row)
    return { state: 'not-found' }
  if (row.state === 'withdrawn')
    return { state: 'withdrawn' }
  const material = versionOnDay(row, today)
  if (!material)
    return { state: 'not-yet-effective' }
  const state = materialAvailability(material, today)
  return state === 'published' ? { state, material } : { state }
}

// Only a local demonstration build installs this adapter. Source snapshots remain read-only.
export function createWorkshopRepository(base: MaterialsRepository, clock = Date.now): MaterialsRepository {
  if (base.mode !== 'local')
    throw new Error('资料演示仅支持本机环境。')
  function read(): WorkshopData {
    const data = uni.getStorageSync(key)
    if (data === '' || data == null) {
      const initial = seed(clock())
      uni.setStorageSync(key, initial)
      return initial
    }
    if (data.version !== 1 || !Array.isArray(data.materials) || !Array.isArray(data.receipts) || !Array.isArray(data.feedback))
      throw new Error('本机演示资料读取失败，已保留原内容。')
    return data
  }
  function find<T extends { id: string }>(rows: T[], id: string) {
    const row = rows.find(row => row.id === id)
    if (!row)
      throw new Error('没有找到这条演示记录。')
    return row
  }
  function write<T extends WorkshopMaterial | WorkshopFeedback>(request: string, operation: 'save' | 'withdraw' | 'feedback' | 'resolve', input: unknown, rows: (data: WorkshopData) => T[], change: (data: WorkshopData, actor: WorkshopActor) => T): T {
    const actor = operation === 'feedback' ? getWorkshopActor() : requireMaintainer()
    const data = read()
    const payload = JSON.stringify([operation, input])
    const receipt = data.receipts.find(row => row.request === request && (row.actor === actor || (row.actor === undefined && operation !== 'feedback')))
    if (receipt) {
      if (payload !== receipt.payload)
        throw Object.assign(new Error('请求内容有变更，请核对最新资料。'), { code: 'CONFLICT' })
      return find(rows(data), receipt.id)
    }
    const result = change(data, actor)
    const records = rows(data)
    const index = records.findIndex(row => row.id === result.id)
    if (index >= 0)
      records[index] = result
    else records.unshift(result)
    data.receipts.push({ request, payload, id: result.id, actor })
    uni.setStorageSync(key, data)
    return result
  }
  function requireRevision(expected: number | undefined, current: number | undefined) {
    if (expected !== current)
      throw new Error('资料已更新，请重新读取后操作。')
  }
  const records = (data: WorkshopData) => data.materials
  const replies = (data: WorkshopData) => data.feedback
  const label = (s: string) => `演示 · ${s.replace(/^演示\s*·\s*/, '').trim()}`
  return {
    ...base,
    workshop: true,
    async listPublished(cursor, kind) {
      const basePage = await base.listPublished(cursor, kind)
      if (basePage.hasMore)
        return basePage
      const today = campusMaterialDay(clock())
      const published = read().materials.flatMap((row) => {
        const item = publicAt(row, today)
        return item.state === 'published' && (!kind || item.material.kind === kind) ? [item.material] : []
      })
      return { items: [...basePage.items, ...published], hasMore: false }
    },
    async get(id) {
      if (!isWorkshopMaterial(id))
        return base.get(id)
      return publicAt(read().materials.find(row => row.id === id), campusMaterialDay(clock()))
    },
    async listManaged() {
      requireMaintainer()
      return { items: read().materials.map(edition), hasMore: false }
    },
    async getCreatedByRequestId(request) {
      const actor = requireMaintainer()
      const data = read()
      const receipt = data.receipts.find(row => row.request === request && (!row.actor || row.actor === actor))
      return edition(find(data.materials, receipt?.id || ''))
    },
    async save(input: MaterialInput, request) {
      const saved = write(request, 'save', input, records, (data): WorkshopMaterial => {
        const old = input.materialId ? find(data.materials, input.materialId) : undefined
        requireRevision(input.expectedRevision, old?.revision)
        if (old && old.kind !== input.kind)
          throw new Error('修改原资料时请保留原类型。')
        const id = old?.id || prefix + request
        const now = clock()
        const today = campusMaterialDay(now)
        const dates = materialEffectiveDates(input.effectiveFrom, input.effectiveThrough)
        if (old && (old.effectiveFrom || old.effectiveThrough) && input.effectiveFrom === undefined && input.effectiveThrough === undefined)
          throw new Error('请读取最新资料并确认生效日期后再保存。')
        const previousPublic = dates.effectiveFrom && dates.effectiveFrom > today ? versionOnDay(old, today) : undefined
        const common = { id, state: 'published' as const, revision: (old?.revision || 0) + 1, applicableTo: input.applicableTo?.trim() || '仅本机演示', updatedAt: now, createdAt: old?.createdAt ?? now, ...dates, ...(previousPublic && { previousPublic }) }
        if (input.kind === 'affair') {
          const c = input.content as StudentAffair
          return { ...common, kind: 'affair', content: { ...c, id, title: label(c.title), verificationStatus: 'demo' } }
        }
        if (input.kind === 'service') {
          const c = input.content as CampusService
          return { ...common, kind: 'service', content: { ...c, id, name: label(c.name), summary: c.summary || '' } }
        }
        const c = input.content as NearbyPlace
        return { ...common, kind: 'nearby', content: { ...c, id, name: label(c.name), summary: c.summary || '', suitableFor: c.suitableFor || '', reason: c.reason || '', departurePoint: c.departurePoint || '' } }
      })
      return edition(saved)
    },
    async withdraw(id, revision, request) {
      return edition(write(request, 'withdraw', [id, revision], records, (data) => {
        const row = find(data.materials, id)
        requireRevision(revision, row.revision)
        return { ...edition(row), state: 'withdrawn', revision: revision + 1, updatedAt: clock() }
      }))
    },
    async submitFeedback(materialId, content, request) {
      return write(request, 'feedback', [materialId, content], replies, (data, actor) => {
        const now = clock()
        const item = publicAt(find(data.materials, materialId), campusMaterialDay(now))
        if (item.state !== 'published' || !content.trim())
          throw new Error('请在已发布的演示资料下填写纠错。')
        return { id: `demo_reply:${actor}:${request}`, submittedBy: actor, materialId, materialTitle: materialTitle(item.material), content, status: 'open', revision: 1, createdAt: now }
      })
    },
    async listFeedback(managed) {
      const actor = managed ? requireMaintainer() : getWorkshopActor()
      const items = read().feedback.filter(row => managed || row.submittedBy === actor)
      return { items, hasMore: false }
    },
    async resolveFeedback(id, result, revision, request) {
      return write(request, 'resolve', [id, result, revision], replies, (data) => {
        const row = find(data.feedback, id)
        requireRevision(revision, row.revision)
        if (!result.trim() || row.status !== 'open')
          throw new Error('请核对待处理的演示反馈。')
        return { ...row, result, status: 'resolved', resolvedAt: clock(), revision: revision + 1 }
      })
    },
  }
}
