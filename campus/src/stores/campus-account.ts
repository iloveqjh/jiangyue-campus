import type { AcademicPublication, AcademicRecords, AcademicRecordsState } from '../types/academic'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { ACADEMIC_TERM } from '../data/academic-schedule'
import { cloudTransport, communityBackend, communityEnvId } from '../repositories/community/runtime'

export type AccountForm = 'login' | 'activate' | 'change' | 'reset' | 'candidateReset'
type SessionKind = 'student' | 'legacy'
type TimetableState = 'loading' | 'pending' | 'ready' | 'denied' | 'error'
interface Identity { maskedStudentNumber: string, expiresAt: number, bindingId?: string }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readAcademicRecords(data: Record<string, unknown>): AcademicRecords {
  const { termId, exams, grades } = data
  if (termId !== ACADEMIC_TERM.id || !Array.isArray(exams) || !Array.isArray(grades)
    || !exams.every(item => record(item) && typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
      && ['id', 'course', 'start', 'end', 'room', 'seat', 'method', 'note'].every(key => typeof item[key] === 'string'))
    || !grades.every(item => record(item) && ['code', 'name', 'kind', 'published'].every(key => typeof item[key] === 'string')
      && (item.score === null || (typeof item.score === 'number' && Number.isFinite(item.score))))) {
    throw new Error('学业记录格式有误，请稍后重试。')
  }
  return { termId, exams, grades }
}

class AccountError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

function passwordIssue(password: string) {
  const length = Array.from(password).length
  // eslint-disable-next-line no-control-regex
  if (length < 8 || length > 72 || /[\u0000-\u001F\u007F-\u009F]/u.test(password))
    return '江粤校园密码需为 8–72 个字符，且不能包含控制字符。'
  return ''
}

function readIdentity(data: Record<string, unknown>, kind: SessionKind): Identity {
  if (typeof data.maskedStudentNumber !== 'string' || !data.maskedStudentNumber
    || typeof data.expiresAt !== 'number' || !Number.isFinite(data.expiresAt)
    || (kind === 'student' && (typeof data.bindingId !== 'string' || !data.bindingId))) {
    throw new Error('无法核实账号登录状态，请重试。')
  }
  return { maskedStudentNumber: data.maskedStudentNumber, expiresAt: data.expiresAt, bindingId: kind === 'student' ? data.bindingId as string : undefined }
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : '服务暂时无法连接，请重试。'
}

function sessionRejected(error: unknown) {
  return error instanceof AccountError && ['UNAUTHORIZED', 'BINDING_REQUIRED', 'ACCESS_DENIED'].includes(error.code)
}

export const useCampusAccount = defineStore('campus-account', () => {
  const local = communityBackend === 'local'
  const studentPilot = local && import.meta.env?.VITE_LOCAL_STUDENT_PILOT === 'true'
  const side = local ? import.meta.env?.VITE_LOCAL_ROSTER_PILOT : undefined
  const rosterPilot: 'a' | 'b' | null = side === 'a' || side === 'b' ? side : null
  const configurationIssue = studentPilot && rosterPilot ? '本机同时启用了个人试点和名单试点，请联系试点管理员。' : ''
  const syntheticAcademicsEnabled = !!rosterPilot && !configurationIssue && import.meta.env?.VITE_LOCAL_SYNTHETIC_ACADEMICS === 'true'
  const pilotPort = rosterPilot ? { a: 41920, b: 41921 }[rosterPilot] : studentPilot ? 41792 : undefined
  const demoAccountsEnabled = local && !pilotPort
  const acceptedTimetablePilot = import.meta.env?.VITE_CAMPUS_TIMETABLE_LOGIN_GUIDE === 'true'
  const timetableLoginAvailable = local ? !!pilotPort && !configurationIssue : acceptedTimetablePilot
  const studentWechatLifecycle = timetableLoginAvailable && acceptedTimetablePilot
  const candidateRecoveryEnabled = studentWechatLifecycle && import.meta.env?.VITE_CAMPUS_CANDIDATE_RECOVERY === 'true'
  const scope = rosterPilot ? `local-roster-pilot-${rosterPilot}` : studentPilot ? 'local-student-pilot' : `${communityBackend}:${communityEnvId}`
  const storageKey = `jiangyue:campus-account:session:v1:${scope}`
  const identity = ref<Identity | null>(null)
  const kind = ref<SessionKind | null>(null)
  const checking = ref(false)
  const submitting = ref(false)
  const statusIssue = ref<string>(configurationIssue)
  const timetableState = ref<TimetableState>('loading')
  const timetableIssue = ref('')
  const publication = ref<AcademicPublication>()
  const previousPublication = ref<AcademicPublication>()
  const academicRecords = ref<AcademicRecords>()
  const academicRecordsState = ref<AcademicRecordsState>('loading')
  const academicRecordsIssue = ref('')
  const generation = ref(0)
  const schoolSession = computed(() => kind.value === 'student')
  let token = ''
  let restored = false
  let revision = 0
  let recordsRevision = 0
  let expiryTimer: ReturnType<typeof setTimeout> | undefined

  async function request(action: string, input: Record<string, string>) {
    if (configurationIssue)
      throw new Error(configurationIssue)
    let response: unknown
    if (local) {
      const legacy = action === 'getCampusAccountSession' || action === 'logoutCampusAccount'
      const port = pilotPort ?? (legacy ? 41789 : 41790)
      try {
        const res = await uni.request({
          url: `http://127.0.0.1:${port}/campus-account`,
          method: 'POST',
          data: { action, input },
          timeout: 8000,
        })
        response = res.data
      }
      catch {
        throw new Error('未能连接本机账号服务，请确认开发机已启动账号服务后重试。')
      }
    }
    else {
      response = await cloudTransport(action, input)
    }
    if (record(response) && response.ok === false && record(response.error) && typeof response.error.message === 'string')
      throw new AccountError(String(response.error.code), response.error.message)
    if (!record(response) || response.ok !== true || !record(response.data))
      throw new Error('账号服务返回异常，请稍后重试。')
    return response.data
  }

  function clearPrivate(state: TimetableState = 'loading') {
    publication.value = undefined
    previousPublication.value = undefined
    timetableState.value = state
    timetableIssue.value = ''
  }

  function clearAcademicRecords(state: AcademicRecordsState = 'loading', issue = '') {
    recordsRevision++
    academicRecords.value = undefined
    academicRecordsState.value = state
    academicRecordsIssue.value = issue
  }

  function clearSession() {
    revision++
    generation.value++
    clearTimeout(expiryTimer)
    token = ''
    identity.value = null
    kind.value = null
    checking.value = false
    statusIssue.value = ''
    clearPrivate()
    clearAcademicRecords()
    try {
      uni.removeStorageSync(storageKey)
    }
    catch { /* the old credential is also checked by the server on next entry */ }
  }

  function setIdentity(data: Record<string, unknown>, source: SessionKind) {
    const next = readIdentity(data, source)
    if (next.expiresAt <= Date.now()) {
      clearSession()
      throw new Error('登录已过期，请重新登录。')
    }
    if (source !== kind.value || next.bindingId !== identity.value?.bindingId) {
      generation.value++
      clearPrivate()
      clearAcademicRecords()
    }
    identity.value = next
    kind.value = source
    clearTimeout(expiryTimer)
    expiryTimer = setTimeout(clearSession, Math.min(next.expiresAt - Date.now(), 2147483647))
    if (typeof expiryTimer === 'object')
      expiryTimer.unref?.()
  }

  async function refreshAcademicRecords({ keepCurrent = false } = {}) {
    if (!syntheticAcademicsEnabled || !schoolSession.value || !identity.value?.bindingId || !token || submitting.value)
      return
    if (!keepCurrent)
      clearAcademicRecords()
    const expected = keepCurrent ? ++recordsRevision : recordsRevision
    try {
      const data = await request('getMyAcademicRecords', { sessionToken: token, termId: ACADEMIC_TERM.id })
      if (expected !== recordsRevision)
        return
      academicRecords.value = readAcademicRecords(data)
      academicRecordsState.value = 'ready'
    }
    catch (error) {
      if (expected !== recordsRevision)
        return
      if (error instanceof AccountError && error.code === 'BINDING_REQUIRED') {
        clearSession()
        return
      }
      academicRecords.value = undefined
      academicRecordsState.value = error instanceof AccountError && error.code === 'ACCESS_DENIED' ? 'denied' : 'error'
      academicRecordsIssue.value = errorText(error)
    }
  }

  async function readTimetable(expected: number) {
    try {
      const data = await request('getMyTimetable', { sessionToken: token, termId: ACADEMIC_TERM.id })
      if (expected !== revision)
        return
      if (data.state === 'pending') {
        clearPrivate('pending')
        return
      }
      if (data.state !== 'ready' || data.termId !== ACADEMIC_TERM.id || !Number.isSafeInteger(data.revision)
        || typeof data.publishedAt !== 'string' || !Array.isArray(data.items)
        || !data.items.every(item => record(item) && typeof item.courseCode === 'string' && typeof item.courseName === 'string'
          && (item.credits === undefined || (typeof item.credits === 'number' && Number.isFinite(item.credits) && item.credits >= 0))
          && Number.isInteger(item.weekday) && Array.isArray(item.sections) && item.sections.length && item.sections.every(Number.isInteger)
          && Array.isArray(item.weeks) && item.weeks.length && item.weeks.every(Number.isInteger) && (item.room === null || typeof item.room === 'string'))) {
        throw new Error('课表数据格式有误，请稍后重试。')
      }
      const result = data as unknown as AcademicPublication
      if (publication.value && result.revision < publication.value.revision)
        throw new Error('课表版本异常，请重新读取。')
      if (publication.value && result.revision > publication.value.revision)
        previousPublication.value = publication.value
      publication.value = result
      timetableState.value = 'ready'
      timetableIssue.value = ''
    }
    catch (error) {
      if (expected !== revision)
        return
      if (error instanceof AccountError && error.code === 'BINDING_REQUIRED') {
        clearSession()
        return
      }
      clearPrivate(error instanceof AccountError && error.code === 'ACCESS_DENIED' ? 'denied' : 'error')
      timetableIssue.value = errorText(error)
    }
  }

  async function refresh() {
    if (submitting.value || configurationIssue)
      return
    const expected = ++revision
    checking.value = true
    statusIssue.value = ''
    try {
      if (!restored) {
        const saved: unknown = uni.getStorageSync(storageKey)
        if (record(saved) && saved.kind === 'student' && typeof saved.token === 'string' && saved.token) {
          token = saved.token
          kind.value = 'student'
        }
        else if (!pilotPort && typeof saved === 'string' && saved) {
          token = saved
          kind.value = 'legacy'
        }
        restored = true
      }
      if (!token || !kind.value)
        return
      const source = kind.value
      const data = source === 'student'
        ? await request('getStudentAccountSession', { sessionToken: token })
        : await request('getCampusAccountSession', { token })
      if (expected !== revision)
        return
      if (data.authenticated === false) {
        clearSession()
        return
      }
      if (data.authenticated !== true)
        throw new Error('无法核实账号登录状态，请重试。')
      setIdentity(data, source)
      if (source === 'student')
        await readTimetable(expected)
    }
    catch (error) {
      if (expected === revision) {
        if (schoolSession.value && sessionRejected(error)) {
          clearSession()
          return
        }
        identity.value = null
        clearPrivate('error')
        clearAcademicRecords()
        statusIssue.value = errorText(error)
      }
    }
    finally {
      if (expected === revision)
        checking.value = false
    }
  }

  async function recheckStudentSession(isCurrent: () => boolean) {
    if (!schoolSession.value || !identity.value || !token || checking.value || submitting.value || !isCurrent())
      return
    const expected = revision
    try {
      const data = await request('getStudentAccountSession', { sessionToken: token })
      if (expected !== revision || !isCurrent())
        return
      if (data.authenticated === false) {
        clearSession()
        return
      }
      if (data.authenticated !== true)
        throw new Error('无法核实账号登录状态，请重试。')
      const verified = readIdentity(data, 'student')
      if (verified.bindingId !== identity.value?.bindingId || verified.expiresAt <= Date.now())
        clearSession()
    }
    catch (error) {
      if (expected !== revision || !isCurrent())
        return
      if (sessionRejected(error)) {
        clearSession()
        return
      }
      const issue = errorText(error)
      clearPrivate('error')
      clearAcademicRecords('error', issue)
      timetableIssue.value = issue
    }
  }

  async function startSession(send: () => Promise<Record<string, unknown>>) {
    if (submitting.value)
      throw new Error('账号正在处理，请稍候。')
    const expected = ++revision
    checking.value = false
    submitting.value = true
    try {
      const data = await send()
      if (expected !== revision)
        throw new Error('账号状态已变化，请重试。')
      if (typeof data.token !== 'string' || !data.token)
        throw new Error('账号服务未返回有效会话，请重新登录。')
      clearPrivate()
      clearAcademicRecords()
      generation.value++
      setIdentity(data, 'student')
      token = data.token
      restored = true
      statusIssue.value = ''
      try {
        uni.setStorageSync(storageKey, { kind: 'student', token })
      }
      catch {
        statusIssue.value = '已登录，本机未能保存会话，下次打开需重新登录。'
      }
      await readTimetable(expected)
      if (!identity.value)
        throw new Error('登录状态已失效，请重新登录。')
    }
    finally {
      submitting.value = false
    }
  }

  async function signIn(mode: AccountForm, values: { studentNumber: string, password: string, name?: string, proof?: string }) {
    const { password, proof = '' } = values
    const studentNumber = values.studentNumber.trim()
    const name = values.name?.trim() ?? ''
    if (mode !== 'change' && !/^[a-z0-9]{4,32}$/i.test(studentNumber))
      throw new Error('学号需为 4–32 位字母或数字。')
    if ((mode === 'activate' || mode === 'candidateReset') && !name)
      throw new Error('请填写学籍登记的姓名。')
    const issue = passwordIssue(password)
    if (issue)
      throw new Error(issue)
    if (mode === 'activate' && studentWechatLifecycle) {
      const birthDate = proof.trim()
      if (!/^\d{8}$/.test(birthDate))
        throw new Error('请按年月日填写 8 位出生日期。')
      return startSession(() => request('activateStudentAccount', { name, studentNumber, initialPassword: birthDate, newPassword: password }))
    }
    if (mode === 'candidateReset') {
      if (!candidateRecoveryEnabled)
        throw new Error('考生号找回暂未开放。')
      const candidateNumber = proof.trim()
      if (!/^\d{6,32}$/.test(candidateNumber))
        throw new Error('请完整填写高考考生号。')
      return startSession(() => request('resetStudentPassword', { method: 'candidateNumber', name, studentNumber, candidateNumber, newPassword: password }))
    }
    if (mode === 'change')
      return startSession(() => request('changeStudentPassword', { sessionToken: token, currentPassword: proof, newPassword: password }))
    if (mode === 'reset')
      return startSession(() => request('resetStudentPassword', { studentNumber, resetCredential: proof.trim(), newPassword: password }))
    return startSession(() => request('loginStudentAccount', { studentNumber, password, ...(mode === 'activate' && name && { name }) }))
  }

  async function signInWithWechat() {
    if (!studentWechatLifecycle || (schoolSession.value && identity.value))
      throw new Error('当前无法使用微信快捷登录。')
    return startSession(() => request('restoreStudentWechatSession', {}))
  }

  async function signOut(unbind?: { bindingId: string, generation: number }) {
    if (submitting.value || !token)
      return
    if (unbind && (unbind.bindingId !== identity.value?.bindingId || unbind.generation !== generation.value))
      throw new Error('账号状态已变化，请重新确认。')
    revision++
    generation.value++
    checking.value = false
    submitting.value = true
    clearPrivate()
    clearAcademicRecords()
    try {
      if (unbind) {
        const data = await request('unbindMe', { sessionToken: token, bindingId: unbind.bindingId })
        if (data.state !== 'unbound')
          throw new Error('未能确认解绑，请重试。')
      }
      else {
        const data = kind.value === 'student'
          ? await request('logoutStudentAccount', { sessionToken: token })
          : await request('logoutCampusAccount', { token })
        if (data.loggedOut !== true)
          throw new Error('未能确认退出，请重试。')
      }
      clearSession()
    }
    catch (error) {
      clearPrivate('error')
      timetableIssue.value = errorText(error)
      throw error
    }
    finally {
      submitting.value = false
    }
  }
  return { identity, schoolSession, demoAccountsEnabled, timetableLoginAvailable, studentWechatLifecycle, candidateRecoveryEnabled, rosterPilot, syntheticAcademicsEnabled, generation, checking, submitting, statusIssue, timetableState, timetableIssue, publication, previousPublication, academicRecords, academicRecordsState, academicRecordsIssue, refreshAcademicRecords, refresh, recheckStudentSession, signIn, signInWithWechat, signOut }
})
