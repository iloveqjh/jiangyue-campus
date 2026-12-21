export interface AssistantCourseDraft {
  name?: string
  weekday?: number
  startPeriod?: number
  endPeriod?: number
  weeks?: number[]
  location?: string
}

export type AssistantTaskPlan = { mode: 'calendar', date: string } | { mode: 'course', draft: AssistantCourseDraft }
interface CourseReceipt {
  mode: 'course'
  courseId: string
  name: string
  weekday: number
  startPeriod: number
  endPeriod: number
  weeks: number[]
}

export type AssistantTaskReceipt = { mode: 'calendar', date: string } | CourseReceipt

interface Handoff {
  id: string
  plan: AssistantTaskPlan
  expires: number
  receipt?: AssistantTaskReceipt
}

let current: Handoff | undefined
let count = 0

export function beginAssistantTask(plan: AssistantTaskPlan): string {
  const id = `${Date.now().toString(36)}-${++count}`
  current = { id, plan, expires: Date.now() + 15 * 60_000 }
  return id
}

function valid(id: unknown) {
  if (current && Date.now() >= current.expires)
    current = undefined
  return current && current.id === id ? current : undefined
}

export function readAssistantCourseDraft(id: unknown): AssistantCourseDraft | undefined {
  const pending = valid(id)
  if (pending?.receipt || pending?.plan.mode !== 'course')
    return
  const { draft } = pending.plan
  return { ...draft, ...(draft.weeks && { weeks: [...draft.weeks] }) }
}

export function finishAssistantTask(id: unknown, receipt: AssistantTaskReceipt) {
  const pending = valid(id)
  if (pending?.receipt || pending?.plan.mode !== receipt.mode)
    return
  if (pending.plan.mode === 'calendar' && receipt.mode === 'calendar' && pending.plan.date !== receipt.date)
    return
  pending.receipt = receipt
}

export function takeAssistantTaskReceipt(id: unknown): AssistantTaskReceipt | undefined {
  const pending = valid(id)
  if (!pending)
    return
  current = undefined
  return pending.receipt
}

export function cancelAssistantTask(id: unknown) {
  if (valid(id))
    current = undefined
}
