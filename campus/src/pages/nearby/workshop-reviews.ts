// Synthetic local evaluation only. A network adapter must obtain its actor from a verified session.
export const reviewActors = { a: '演示同学甲', b: '演示同学乙', c: '演示同学丙' } as const
export type ReviewAuthor = keyof typeof reviewActors
export type ReviewActor = ReviewAuthor | 'guest' | 'moderator'
export interface ShopReview {
  shop: string
  author: ReviewAuthor
  score: number
  content: string
  created: number
  revision: number
  state: 'public' | 'withdrawn' | 'hidden'
}
export interface ReviewReport {
  shop: string
  author: ReviewAuthor
  reporter: ReviewAuthor
  reviewRevision: number
  reason: string
  state: 'open' | 'dismissed' | 'hidden'
}
interface Database { reviews: ShopReview[], reports: ReviewReport[] }
export interface ReviewView {
  reviews: ShopReview[]
  average?: string
  own?: ShopReview
  reports: ReviewReport[]
  reported: ReviewAuthor[]
}
export interface ShopReviewRepository {
  view: () => Promise<ReviewView>
  save: (score: number, content: string, revision: number) => Promise<void>
  withdraw: (revision: number) => Promise<void>
  report: (author: ReviewAuthor, revision: number, reason: string) => Promise<void>
  resolve: (report: ReviewReport, decision: 'dismissed' | 'hidden') => Promise<void>
}
type Storage = Pick<Uni, 'getStorageSync' | 'setStorageSync'>
const key = 'jiangyue:shop-reviews:workshop:v1'
function asAuthor(actor: ReviewActor): ReviewAuthor {
  if (actor !== 'a' && actor !== 'b' && actor !== 'c')
    throw new Error('请选择一位演示同学。')
  return actor
}
function sameReport(a: ReviewReport, b: ReviewReport) {
  return a.shop === b.shop && a.author === b.author && a.reporter === b.reporter && a.reviewRevision === b.reviewRevision
}
export function createWorkshopReviews(storage: Storage, shop: string, actor: ReviewActor): ShopReviewRepository {
  function read(): Database {
    const value: unknown = storage.getStorageSync(key)
    if (value === '' || value == null)
      return { reviews: [], reports: [] }
    if (typeof value === 'object' && 'reviews' in value && Array.isArray(value.reviews) && 'reports' in value && Array.isArray(value.reports))
      return value as Database
    throw new Error('本机点评无法读取，已保留原数据。')
  }
  function write(change: (db: Database) => void) {
    const db = read()
    change(db)
    storage.setStorageSync(key, db)
  }
  function lookup(db: Database, author: ReviewAuthor, revision: number) {
    const review = db.reviews.find(row => row.shop === shop && row.author === author)
    if ((review?.revision ?? 0) !== revision)
      throw new Error('评价已更新，请重新查看。')
    return review
  }
  return {
    async view() {
      const db = read()
      const rows = db.reviews.filter(row => row.shop === shop)
      const reviews = rows.filter(row => row.state === 'public').sort((a, b) => b.created - a.created)
      const own = rows.find(row => row.author === actor)
      const average = reviews.length >= 3 ? (reviews.reduce((sum, row) => sum + row.score, 0) / reviews.length).toFixed(1) : undefined
      const reports = db.reports.filter(row => row.shop === shop && row.state === 'open')
      const reported = db.reports.filter(row => row.shop === shop && row.reporter === actor && reviews.some(review => review.author === row.author && review.revision === row.reviewRevision)).map(row => row.author)
      return { reviews, own, average, reports: actor === 'moderator' ? reports : [], reported }
    },
    async save(score, content, revision) {
      const author = asAuthor(actor)
      const text = content.trim()
      if (!Number.isInteger(score) || score < 1 || score > 5 || !text || text.length > 300)
        throw new Error('请选择 1–5 分，并填写 1–300 字的体验。')
      write((db) => {
        const old = lookup(db, author, revision)
        if (old?.state === 'hidden')
          throw new Error('本条评价经演示维护者隐藏，可先撤回。')
        const review: ShopReview = { shop, author, score, content: text, created: old?.state === 'public' ? old.created : Date.now(), revision: revision + 1, state: 'public' }
        if (old)
          Object.assign(old, review)
        else
          db.reviews.push(review)
      })
    },
    async withdraw(revision) {
      const author = asAuthor(actor)
      write((db) => {
        const own = lookup(db, author, revision)
        if (!own || own.state === 'withdrawn')
          throw new Error('没有可撤回的评价。')
        own.state = 'withdrawn'
        own.content = ''
        own.score = 0
        own.revision++
      })
    },
    async report(author, revision, reason) {
      const reporter = asAuthor(actor)
      const text = reason.trim()
      if (author === reporter || !text || text.length > 160)
        throw new Error('请选择其他同学的评价并填写举报理由。')
      write((db) => {
        const review = lookup(db, author, revision)
        if (review?.state !== 'public')
          throw new Error('这条评价已不可见。')
        const report: ReviewReport = { shop, author, reporter, reviewRevision: revision, reason: text, state: 'open' }
        if (!db.reports.some(row => sameReport(row, report)))
          db.reports.push(report)
      })
    },
    async resolve(report, decision) {
      if (actor !== 'moderator' || report.shop !== shop || !['dismissed', 'hidden'].includes(decision))
        throw new Error('请使用演示维护者身份处理。')
      write((db) => {
        const target = db.reports.find(row => sameReport(row, report))
        if (target?.state !== 'open')
          throw new Error('此举报已处理。')
        if (decision === 'hidden') {
          const review = lookup(db, target.author, target.reviewRevision)
          if (review?.state !== 'public')
            throw new Error('该版本已下架，可将举报结案。')
          review.state = 'hidden'
          review.revision++
          for (const matching of db.reports) {
            if (matching.shop === shop && matching.author === target.author && matching.reviewRevision === target.reviewRevision && matching.state === 'open')
              matching.state = decision
          }
        }
        target.state = decision
      })
    },
  }
}
