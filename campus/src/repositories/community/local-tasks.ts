import type { CommunityPost, CommunitySnapshot, CommunityUser, MyTaskRole, TaskApplication, TaskDetail, TaskMutationInput } from '../../types/community'
import type { CommunityNotification } from '../../types/messages'
import { sortPosts } from '../../utils/community'
import { CommunityApiError } from './contract'

interface LocalTaskContext {
  read: () => CommunitySnapshot
  save: (snapshot: CommunitySnapshot) => void
  user: () => CommunityUser
  generation: () => number
  post: (id: string) => CommunityPost | undefined
  moderate: (content: string) => Promise<void>
  notify: (notice: CommunityNotification) => void
}

export function createLocalTasks(context: LocalTaskContext) {
  const id = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const conflict = (): never => {
    throw new CommunityApiError('CONFLICT', '任务状态已变化，请重新读取后再操作。')
  }
  const deny = (): never => {
    throw new CommunityApiError('FORBIDDEN', '当前身份不能执行此操作。')
  }
  const invalid = (message: string): never => {
    throw new CommunityApiError('INVALID_INPUT', message)
  }
  function task(postId: string): { snapshot: CommunitySnapshot, post: CommunityPost, detail: TaskDetail } {
    const snapshot = context.read()
    const post = context.post(postId)
    if (!post || post.type !== 'task')
      throw new CommunityApiError('NOT_FOUND', '任务不存在或已不可见。')
    const detail = snapshot.tasks?.[postId] ?? { postId, status: post.status === 'completed' || post.status === 'cancelled' ? post.status : 'open', revision: 0, applications: [], contacts: [] }
    return { snapshot, post, detail }
  }
  function view(post: CommunityPost, detail: TaskDetail): TaskDetail {
    const userId = context.user().id
    const selected = detail.applications.find(a => a.id === detail.selectedApplicationId)
    const accepted = selected?.status === 'accepted' ? selected : undefined
    const contactAccess = !!accepted && ['in_progress', 'awaiting_completion', 'completed'].includes(detail.status)
      && [post.authorId, accepted.applicant.id].includes(userId)
    return JSON.parse(JSON.stringify({ ...detail, selectedApplicationId: post.authorId === userId || selected?.applicant.id === userId ? detail.selectedApplicationId : undefined, applications: post.authorId === userId ? detail.applications : detail.applications.filter(a => a.applicant.id === userId), contacts: contactAccess ? detail.contacts : [] })) as TaskDetail
  }
  function get(postId: string) {
    const { post, detail } = task(postId)
    return view(post, detail)
  }
  async function mutate(input: TaskMutationInput, requestId: string) {
    if (!/^[\w-]{1,128}$/.test(requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
      invalid('任务请求标识或版本无效。')
    const user = context.user()
    const generation = context.generation()
    const fingerprint = JSON.stringify(input)
    const requestKey = `task:${user.id}:${requestId}`
    let current = task(input.postId)
    const previous = current.snapshot.taskRequests?.[requestKey]
    if (previous) {
      if (previous.fingerprint !== fingerprint || previous.postId !== input.postId)
        conflict()
      return view(current.post, current.detail)
    }
    const note = input.note?.trim() ?? ''
    const value = input.value?.trim() ?? ''
    if (input.action === 'apply' && note.length > 200)
      invalid('申请说明不能超过 200 字。')
    if (input.action === 'share_contact') {
      if (!['wechat', 'phone'].includes(input.kind ?? '') || !value || value.length > 40 || /\s/.test(value))
        invalid('请选择联系方式，并填写 1～40 个连续字符，不要包含空格或换行。')
      if (input.kind === 'phone' && !/^\+?\d{6,20}$/.test(value))
        invalid('请检查手机号格式。')
    }
    if ((input.action === 'apply' && note) || input.action === 'share_contact')
      await context.moderate(input.action === 'apply' ? note : value)
    if (context.generation() !== generation)
      conflict()
    current = task(input.postId)
    const committed = current.snapshot.taskRequests?.[requestKey]
    if (committed) {
      if (committed.fingerprint !== fingerprint)
        conflict()
      return view(current.post, current.detail)
    }
    if (context.user().id !== user.id)
      conflict()
    const { snapshot, post } = current
    if (['select', 'accept'].includes(input.action) && (!Number.isSafeInteger(input.expectedPostRevision) || input.expectedPostRevision !== (post.editRevision ?? 0)))
      conflict()
    const detail = JSON.parse(JSON.stringify(current.detail)) as TaskDetail
    if (detail.revision !== input.expectedRevision || detail.revision >= Number.MAX_SAFE_INTEGER)
      conflict()
    const owner = post.authorId === user.id
    const mine = detail.applications.find(a => a.applicant.id === user.id)
    const selected = detail.applications.find(a => a.id === detail.selectedApplicationId)
    const now = new Date().toISOString()
    const update = (a: TaskApplication, status: TaskApplication['status']) => {
      Object.assign(a, { status, updatedAt: now })
    }
    const requireOwner = () => {
      if (!owner)
        deny()
    }
    const requireSelected = () => {
      if (!selected || selected.applicant.id !== user.id)
        deny()
    }
    const release = (status: 'withdrawn' | 'declined') => {
      if (selected)
        update(selected, status)
      detail.selectedApplicationId = undefined
      detail.contacts = []
      detail.status = 'open'
    }
    switch (input.action) {
      case 'apply': {
        if (owner)
          deny()
        if (detail.status !== 'open' || (mine && ['pending', 'selected', 'accepted'].includes(mine.status)))
          conflict()
        if (!mine && detail.applications.length >= 50)
          invalid('这项任务的申请人数已满。')
        if (mine) {
          Object.assign(mine, { note, status: 'pending', updatedAt: now })
        }
        else {
          const { role: _role, ...applicant } = user
          detail.applications.push({ id: id('application'), postId: post.id, applicant, note, status: 'pending', createdAt: now, updatedAt: now })
        }
        break
      }
      case 'withdraw':
        if (!mine || mine.status !== 'pending')
          conflict()
        update(mine!, 'withdrawn')
        break
      case 'select': {
        requireOwner()
        if (detail.status !== 'open')
          conflict()
        const applicant = detail.applications.find(a => a.id === input.applicationId && a.status === 'pending')
        if (!applicant)
          conflict()
        update(applicant!, 'selected')
        detail.selectedApplicationId = applicant!.id
        detail.contacts = []
        detail.status = 'confirming'
        break
      }
      case 'accept':
        requireSelected()
        if (detail.status !== 'confirming' || selected?.status !== 'selected')
          conflict()
        update(selected!, 'accepted')
        detail.status = 'in_progress'
        break
      case 'decline':
        requireSelected()
        if (detail.status !== 'confirming')
          conflict()
        release('declined')
        break
      case 'release':
        if (!owner)
          requireSelected()
        if (!['confirming', 'in_progress', 'awaiting_completion'].includes(detail.status))
          conflict()
        release(owner ? 'declined' : 'withdrawn')
        break
      case 'cancel':
        requireOwner()
        if (detail.status === 'completed' || detail.status === 'cancelled')
          conflict()
        detail.status = 'cancelled'
        detail.contacts = []
        detail.selectedApplicationId = undefined
        detail.applications.forEach((a) => {
          if (['pending', 'selected'].includes(a.status))
            update(a, 'declined')
        })
        break
      case 'reopen':
        requireOwner()
        if (!['completed', 'cancelled'].includes(detail.status))
          conflict()
        detail.status = 'open'
        detail.selectedApplicationId = undefined
        detail.contacts = []
        detail.applications.forEach(a => update(a, 'withdrawn'))
        break
      case 'request_completion':
        requireSelected()
        if (detail.status !== 'in_progress' || selected?.status !== 'accepted')
          conflict()
        detail.status = 'awaiting_completion'
        break
      case 'complete':
        requireOwner()
        if (detail.status !== 'awaiting_completion')
          conflict()
        detail.status = 'completed'
        break
      case 'share_contact':
      case 'revoke_contact':
        if (!owner)
          requireSelected()
        if (!selected || selected.status !== 'accepted' || !(input.action === 'share_contact' ? ['in_progress', 'awaiting_completion'] : ['in_progress', 'awaiting_completion', 'completed']).includes(detail.status))
          conflict()
        detail.contacts = detail.contacts.filter(c => c.ownerUserId !== user.id)
        if (input.action === 'share_contact')
          detail.contacts.push({ id: id('contact'), ownerUserId: user.id, kind: input.kind!, value, createdAt: now })
        break
      default:
        invalid('不支持的任务操作。')
    }
    detail.revision++
    context.save({ ...snapshot, tasks: { ...snapshot.tasks, [post.id]: detail }, taskRequests: { ...snapshot.taskRequests, [requestKey]: { postId: post.id, fingerprint } }, posts: snapshot.posts.map(p => p.id === post.id ? { ...p, status: detail.status, updatedAt: now } : p) })
    const recipients = new Set([post.authorId, selected?.applicant.id, detail.applications.find(a => a.id === detail.selectedApplicationId)?.applicant.id])
    if (input.action === 'cancel' || input.action === 'reopen')
      detail.applications.filter(a => ['pending', 'selected', 'accepted'].includes(a.status)).forEach(a => recipients.add(a.applicant.id))
    for (const recipientUserId of recipients) {
      if (!recipientUserId || recipientUserId === user.id)
        continue
      try {
        context.notify({ id: `${requestKey}:${recipientUserId}`, recipientUserId, actorUserId: user.id, type: 'task', postId: post.id, content: '任务状态有更新，请查看详情', createdAt: now })
      }
      catch { /* The task is committed even if the separate message storage is full. */ }
    }
    return view(post, detail)
  }
  function list(role: MyTaskRole, cursor?: string) {
    if (!['published', 'applied', 'accepted'].includes(role))
      invalid('任务分类无效。')
    const snapshot = context.read()
    const userId = context.user().id
    const items = sortPosts(snapshot.posts.filter((post) => {
      if (post.type !== 'task')
        return false
      if (role === 'published')
        return post.authorId === userId
      const detail = snapshot.tasks?.[post.id]
      return !!detail?.applications.some(a => a.applicant.id === userId && (role === 'applied' || (a.id === detail.selectedApplicationId && a.status === 'accepted')))
    }))
    const offset = Number(cursor ?? 0)
    if (!Number.isSafeInteger(offset) || offset < 0)
      invalid('分页位置无效。')
    const hasMore = offset + 20 < items.length
    return { items: items.slice(offset, offset + 20), hasMore, ...(hasMore ? { cursor: String(offset + 20) } : {}) }
  }
  return { get, mutate, list }
}
