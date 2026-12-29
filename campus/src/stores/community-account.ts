import type { CommunityRepository, OwnDataDeletionStatus } from '../repositories/community/contract'
import type { CommunityProfile, CommunityUser } from '../types/community'
import { ref } from 'vue'
import { COMMUNITY_USERS } from '../data/community'
import { apiError } from '../repositories/community/runtime'
import { ReadSupersededError } from '../utils/confirmed-read'

interface AccountEffects {
  resetAccountCaches: () => void
  syncInteractionState: () => void
  forgetPost: (id: string) => void
  beginPublicRefresh: () => void
}

// Each Pinia instance owns one session. The account revision changes before
// invalidating wall caches so pending reads can never confirm a new identity.
export function createCommunityAccount(repository: CommunityRepository, effects: AccountEffects) {
  const { resetAccountCaches, syncInteractionState, forgetPost, beginPublicRefresh } = effects
  const currentUser = ref<CommunityUser>(COMMUNITY_USERS[0])
  const loaded = ref(false)
  const accountState = ref<'unknown' | OwnDataDeletionStatus['status']>('unknown')
  const accountRevision = ref(0)
  const ownDataStatus = ref<OwnDataDeletionStatus>()
  const ownDataBusy = ref(false)
  const ownDataError = ref('')
  const pendingContentDeletes = ref<{ kind: 'post' | 'comment', id: string }[]>([])
  const submitting = ref(false)
  const storageIssue = ref('')
  let statusRead: { revision: number, promise: Promise<OwnDataDeletionStatus | undefined> } | undefined
  let initializePromise: Promise<void> | undefined

  function handleAccountError(error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && ['ACCOUNT_REQUIRED', 'ACCOUNT_DELETING'].includes(String(error.code))) {
      clearAccountSession(error.code === 'ACCOUNT_DELETING' ? 'deleting' : 'absent')
      return true
    }
    return false
  }
  function message(error: unknown) {
    handleAccountError(error)
    return error instanceof Error ? error.message : '操作失败，请稍后重试。'
  }
  function clearAccountSession(state: 'absent' | 'deleting') {
    accountRevision.value++
    accountState.value = state
    loaded.value = false
    initializePromise = undefined
    currentUser.value = { id: '', nickname: '', profileSource: 'self_reported', role: 'user' }
    pendingContentDeletes.value = []
    resetAccountCaches()
  }
  function assertAccountAvailable() {
    if (accountState.value === 'absent' || accountState.value === 'deleting')
      throw apiError(accountState.value === 'deleting' ? 'ACCOUNT_DELETING' : 'ACCOUNT_REQUIRED')
  }
  function acceptOwnDataStatus(status: OwnDataDeletionStatus) {
    ownDataStatus.value = status
    if (status.status === 'absent') {
      clearAccountSession('absent')
      repository.clearOwnLocalCaches()
      storageIssue.value = ''
    }
    else if (status.status === 'deleting') {
      clearAccountSession('deleting')
    }
    else {
      accountState.value = 'active'
      storageIssue.value = ''
    }
    return status
  }
  async function refreshOwnDataStatus() {
    const revision = accountRevision.value
    if (statusRead?.revision === revision)
      return statusRead.promise
    if (ownDataBusy.value && !statusRead)
      return
    ownDataBusy.value = true
    ownDataError.value = ''
    const promise = Promise.resolve()
      .then(() => repository.getOwnDataDeletionStatus())
      .then(status => revision === accountRevision.value ? acceptOwnDataStatus(status) : undefined)
      .catch((error: unknown) => {
        if (revision === accountRevision.value)
          ownDataError.value = message(error)
        throw error
      })
      .finally(() => {
        if (statusRead?.promise === promise) {
          statusRead = undefined
          ownDataBusy.value = false
        }
      })
    statusRead = { revision, promise }
    return promise
  }
  async function continueOwnDataDeletion(start = false, shouldContinue: () => boolean = () => true) {
    if (ownDataBusy.value || submitting.value)
      return
    ownDataBusy.value = true
    ownDataError.value = ''
    try {
      if (start)
        clearAccountSession('deleting')
      let status = acceptOwnDataStatus(start ? await repository.startOwnDataDeletion() : await repository.getOwnDataDeletionStatus())
      while (status.status === 'deleting' && shouldContinue())
        status = acceptOwnDataStatus(await repository.processOwnDataDeletion())
    }
    catch (error) {
      ownDataError.value = message(error)
      throw error
    }
    finally { ownDataBusy.value = false }
  }
  async function activateAccount() {
    if (ownDataBusy.value)
      return
    ownDataBusy.value = true
    ownDataError.value = ''
    try {
      const status = await repository.getOwnDataDeletionStatus()
      if (status.status === 'deleting')
        throw apiError('ACCOUNT_DELETING')
      if (status.status === 'absent')
        repository.clearOwnLocalCaches()
      const next = await repository.activateAccount()
      accountRevision.value++
      currentUser.value = next
      accountState.value = 'active'
      ownDataStatus.value = { status: 'active', hasMore: false }
      storageIssue.value = ''
      loaded.value = true
      syncInteractionState()
    }
    catch (error) {
      ownDataError.value = message(error)
      throw error
    }
    finally { ownDataBusy.value = false }
  }
  function refreshPendingDeletions() {
    const pending = repository.pendingContentDeletions()
    pendingContentDeletes.value = pending.map(({ kind, id }) => ({ kind, id }))
    return pending
  }
  async function loadPendingContentDeletions() {
    const revision = accountRevision.value
    try {
      await initialize()
      if (revision === accountRevision.value)
        refreshPendingDeletions()
    }
    catch (error) {
      if (revision !== accountRevision.value)
        return
      ownDataError.value = message(error)
      throw error
    }
  }
  async function continueContentDeletions(shouldContinue: () => boolean = () => true) {
    if (ownDataBusy.value || submitting.value)
      return
    ownDataBusy.value = true
    ownDataError.value = ''
    const revision = accountRevision.value
    try {
      await initialize()
      if (revision !== accountRevision.value)
        return
      // Only continue the attempts present when the user chose to resume.
      for (const item of refreshPendingDeletions()) {
        if (!repository.continueContentDeletion)
          throw apiError('FORBIDDEN')
        while (revision === accountRevision.value && shouldContinue()) {
          try {
            const completed = await repository.continueContentDeletion(item)
            if (revision !== accountRevision.value)
              return
            if (!completed)
              ownDataError.value = '有内容未能确认删除，请回到原处重新确认。'
            else if (item.kind === 'post')
              forgetPost(item.id)
            else
              beginPublicRefresh()
            refreshPendingDeletions()
            break
          }
          catch (error) {
            if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'DELETION_IN_PROGRESS')
              throw error
          }
        }
      }
    }
    catch (error) {
      if (revision !== accountRevision.value)
        return
      ownDataError.value = message(error)
      throw error
    }
    finally { ownDataBusy.value = false }
  }

  async function initialize() {
    assertAccountAvailable()
    if (loaded.value)
      return
    if (initializePromise)
      return initializePromise
    storageIssue.value = ''
    const revision = accountRevision.value
    initializePromise = (async () => {
      try {
        const next = await repository.initialize()
        if (revision !== accountRevision.value)
          throw apiError('ACCOUNT_REQUIRED')
        currentUser.value = next
        accountState.value = 'active'
        syncInteractionState()
        loaded.value = true
      }
      catch (error) {
        if (revision === accountRevision.value)
          storageIssue.value = message(error)
        throw error
      }
      finally {
        if (revision === accountRevision.value)
          initializePromise = undefined
      }
    })()
    return initializePromise
  }

  function acceptCurrentUser(next: CommunityUser) {
    if (currentUser.value.id !== next.id) {
      clearAccountSession('absent')
      accountState.value = 'active'
      loaded.value = true
      syncInteractionState()
    }
    currentUser.value = next
  }
  async function refreshCurrentUser() {
    if (!loaded.value)
      return initialize()
    assertAccountAvailable()
    const revision = accountRevision.value
    const previous = currentUser.value
    try {
      const next = await repository.initialize()
      if (revision === accountRevision.value && previous === currentUser.value)
        acceptCurrentUser(next)
    }
    catch (error) {
      if (revision !== accountRevision.value || previous !== currentUser.value)
        return
      handleAccountError(error)
      throw error
    }
  }
  async function updateCurrentUser(profile: CommunityProfile) {
    assertAccountAvailable()
    const revision = accountRevision.value
    const next = await repository.updateProfile(profile)
    if (revision !== accountRevision.value)
      throw apiError('ACCOUNT_REQUIRED')
    acceptCurrentUser(next)
  }
  async function mutate<T>(operation: () => Promise<T>, accept?: (value: T) => T) {
    assertAccountAvailable()
    if (ownDataBusy.value)
      throw new Error('正在处理你的社区数据，请稍后操作。')
    if (submitting.value)
      throw new Error('操作正在进行中。')
    submitting.value = true
    const revision = accountRevision.value
    try {
      const result = await operation()
      // Commit only after checking the account, before releasing the mutation lock.
      if (revision === accountRevision.value)
        return accept ? accept(result) : result
    }
    catch (error) {
      if (revision === accountRevision.value)
        throw error
    }
    finally {
      submitting.value = false
    }
    // An old denial must not cause callers to log out a new account.
    throw new ReadSupersededError()
  }

  return {
    account: {
      currentUser,
      loaded,
      accountState,
      accountRevision,
      submitting,
      storageIssue,
      initialize,
      refreshCurrentUser,
      updateCurrentUser,
      handleAccountError,
      ownDataStatus,
      ownDataBusy,
      ownDataError,
      refreshOwnDataStatus,
      continueOwnDataDeletion,
      activateAccount,
      pendingContentDeletes,
      loadPendingContentDeletions,
      continueContentDeletions,
    },
    message,
    mutate,
  }
}
