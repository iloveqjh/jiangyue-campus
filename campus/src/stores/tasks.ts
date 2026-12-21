import type { CommunityPost, MyTaskRole, TaskAction, TaskDetail, TaskMutationInput } from '../types/community'
import type { QueryPageState } from '../utils/pagination'
import { defineStore } from 'pinia'
import { reactive, ref, watch } from 'vue'
import { getCommunityRepository } from '../repositories/community'
import { clientRequestId } from '../repositories/community/contract'
import { PendingRequest } from '../repositories/community/pending-request'
import { ReadSupersededError } from '../utils/confirmed-read'
import { createQueryPageState, isPageRequestCurrent, uniqueById } from '../utils/pagination'
import { useCommunityStore } from './community'

interface TaskState {
  detail?: TaskDetail
  loading: boolean
  submitting: boolean
  error: string
  revision: number
}
type ActionFields = Pick<TaskMutationInput, 'applicationId' | 'note' | 'kind' | 'value' | 'expectedPostRevision'>

export const useTasksStore = defineStore('tasks', () => {
  const repository = getCommunityRepository()
  const community = useCommunityStore()
  const details = reactive<Record<string, TaskState>>({})
  const mine = reactive<Record<MyTaskRole, QueryPageState<CommunityPost>>>({
    published: createQueryPageState<CommunityPost>(),
    applied: createQueryPageState<CommunityPost>(),
    accepted: createQueryPageState<CommunityPost>(),
  })
  const submitting = ref(false)
  const pending = new PendingRequest(clientRequestId)
  let privateEpoch = 0
  const identity = () => `${community.backendMode}:${community.backendEnvironment}:${community.currentUser.id}:${community.accountRevision}:${community.accountState}`
  const message = (error: unknown) => {
    community.handleAccountError(error)
    return error instanceof Error ? error.message : '任务操作失败，请稍后重试。'
  }

  function getDetail(postId: string) {
    return details[postId] ??= { loading: false, submitting: false, error: '', revision: 0 }
  }
  function getMine(role: MyTaskRole) {
    return mine[role]
  }
  function clearTaskState(postId?: string) {
    for (const [id, state] of Object.entries(details)) {
      if (postId !== undefined && postId !== id)
        continue
      state.revision++
      state.detail = undefined
      state.loading = false
    }
  }
  function clearPrivate(postId?: string) {
    privateEpoch++
    clearTaskState(postId)
  }
  watch(identity, () => {
    clearTaskState()
    pending.abandon()
    for (const state of Object.values(mine)) {
      state.revision++
      state.items = []
      state.nextCursor = undefined
      state.hasMore = true
      state.loading = false
      state.loadingMore = false
    }
  }, { flush: 'sync' })

  async function loadTask(postId: string): Promise<TaskDetail> {
    const epoch = privateEpoch
    await community.initialize()
    if (epoch !== privateEpoch)
      throw new ReadSupersededError()
    const state = getDetail(postId)
    const revision = ++state.revision
    const user = identity()
    state.detail = undefined
    state.loading = true
    state.error = ''
    try {
      const detail = await repository.getTask(postId)
      if (revision === state.revision && user === identity())
        state.detail = detail
      return detail
    }
    catch (error) {
      if (revision === state.revision) {
        state.detail = undefined
        state.error = message(error)
      }
      throw error
    }
    finally {
      if (revision === state.revision)
        state.loading = false
    }
  }
  async function act(postId: string, action: TaskAction, fields: ActionFields = {}, isCurrent?: () => boolean): Promise<TaskDetail> {
    const assertCurrent = () => {
      if (isCurrent && !isCurrent())
        throw new Error('任务状态已变化，请重新读取并确认。')
    }
    assertCurrent()
    if (community.ownDataBusy)
      throw new Error('正在处理你的社区数据，请稍后操作。')
    if (submitting.value)
      throw new Error('操作正在进行中，请稍候。')
    await community.initialize()
    // Initialization can yield to a page/identity/task change. The original
    // decision must not silently borrow a newly loaded task's revision.
    assertCurrent()
    if (community.ownDataBusy)
      throw new Error('正在处理你的社区数据，请稍后操作。')
    if (submitting.value)
      throw new Error('操作正在进行中，请稍候。')
    const state = getDetail(postId)
    if (!state.detail)
      throw new Error('请先重新读取任务状态。')
    const input: TaskMutationInput = { ...fields, postId, action, expectedRevision: state.detail.revision }
    const key = JSON.stringify({ user: identity(), ...input })
    const requestId = pending.requestId(key)
    const revision = ++state.revision
    const user = identity()
    submitting.value = true
    state.submitting = true
    state.error = ''
    try {
      const result = await repository.mutateTask(input, requestId)
      pending.succeeded(key, requestId)
      if (revision === state.revision && user === identity())
        state.detail = result
      if (user !== identity())
        return result
      // Public progress comes from the server; contacts never enter post caches.
      try {
        await community.loadPost(postId)
      }
      catch { /* The task result remains authoritative; the post can be retried. */ }
      if (user !== identity())
        return result
      for (const query of Object.values(mine)) {
        query.revision++
        query.loading = false
        query.loadingMore = false
        const post = community.getPost(postId)
        if (post)
          query.items = query.items.map(item => item.id === postId ? post : item)
      }
      return result
    }
    catch (error) {
      if (revision === state.revision) {
        // A response can fail after a contact was revoked or a partner changed.
        state.detail = undefined
        state.error = message(error)
      }
      throw error
    }
    finally {
      submitting.value = false
      state.submitting = false
    }
  }
  async function loadMine(role: MyTaskRole) {
    await community.initialize()
    const state = getMine(role)
    const revision = ++state.revision
    state.loading = true
    state.loadingMore = false
    state.items = []
    state.nextCursor = undefined
    state.error = ''
    state.loadMoreError = ''
    try {
      const result = await repository.listMyTasks(role)
      if (isPageRequestCurrent(state, revision)) {
        state.items = uniqueById([], result.items)
        state.nextCursor = result.cursor
        state.hasMore = result.hasMore
      }
    }
    catch (error) {
      if (isPageRequestCurrent(state, revision))
        state.error = message(error)
      throw error
    }
    finally {
      if (isPageRequestCurrent(state, revision))
        state.loading = false
    }
  }
  async function loadMoreMine(role: MyTaskRole) {
    const state = getMine(role)
    if (state.loading || state.loadingMore || !state.hasMore)
      return
    const revision = state.revision
    const cursor = state.nextCursor
    state.loadingMore = true
    state.loadMoreError = ''
    try {
      const result = await repository.listMyTasks(role, cursor)
      if (isPageRequestCurrent(state, revision, cursor)) {
        state.items = uniqueById(state.items, result.items)
        state.nextCursor = result.cursor
        state.hasMore = result.hasMore
      }
    }
    catch (error) {
      if (isPageRequestCurrent(state, revision))
        state.loadMoreError = message(error)
      throw error
    }
    finally {
      if (isPageRequestCurrent(state, revision))
        state.loadingMore = false
    }
  }
  return { getDetail, getMine, loadTask, act, loadMine, loadMoreMine, clearPrivate, submitting }
})
