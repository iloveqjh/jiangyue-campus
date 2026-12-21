/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/register-ts-imports.mjs'

const { ALL_WEEKS, CLASS_PROFILES, defaultSettings, getTemplateCourses, TOTAL_WEEKS } = await import('../src/data/timetable.ts')
const { coursesForDate, currentWeek, dateStamp, emptySnapshot, homeCourseView, localDate, nextCourse, parseSnapshot, parseTimetableState, scheduleForDate, sectionRange, validFields } = await import('../src/utils/timetable.ts')
const { useTimetableStore, TIMETABLE_ARCHIVE_STORAGE_KEY, TIMETABLE_STORAGE_KEY } = await import('../src/stores/timetable.ts')

const settings = defaultSettings()
const makeupDates = [
  ['2026-09-20', '2026-09-25', 2, 5, 1, 7],
  ['2026-10-10', '2026-10-02', 3, 5, 4, 6],
  ['2026-10-17', '2026-09-28', 3, 1, 5, 6],
  ['2026-10-24', '2026-09-29', 3, 2, 6, 6],
  ['2026-10-31', '2026-09-30', 3, 3, 7, 6],
]

function course(id, weekday, weeks, startSection = 1, endSection = startSection) {
  return { id: `personal:${id}`, source: 'personal', name: id, room: '测试教室', weekday, weeks, startSection, endSection }
}

function at(key, hour = 0, minute = 0) {
  const date = localDate(key)
  date.setHours(hour, minute)
  return date
}

function assertDate(actual, key) {
  assert.equal(dateStamp(actual), dateStamp(localDate(key)))
}

function withStore(snapshot, run, archive) {
  const originalUni = globalThis.uni
  const writes = []
  const stored = new Map([
    [TIMETABLE_STORAGE_KEY, structuredClone(snapshot)],
    [TIMETABLE_ARCHIVE_STORAGE_KEY, structuredClone(archive)],
  ])
  globalThis.uni = {
    getStorageSync(key) {
      assert.ok(stored.has(key))
      return structuredClone(stored.get(key))
    },
    setStorageSync(key, value) {
      assert.ok(stored.has(key))
      writes.push(structuredClone(value))
      stored.set(key, structuredClone(value))
    },
  }
  setActivePinia(createPinia())
  try {
    const store = useTimetableStore()
    store.load()
    run(store, writes)
  }
  finally {
    setActivePinia(undefined)
    if (originalUni === undefined)
      delete globalThis.uni
    else
      globalThis.uni = originalUni
  }
}

function legacySnapshot() {
  const profile = CLASS_PROFILES.find(item => item.classId === 'artificial-intelligence')
  const template = getTemplateCourses(profile)[0]
  assert.ok(template)
  const personalCourses = [course('历史第20周', 1, [19, 20])]
  const overrides = [{ courseId: template.id, hidden: false, changes: { name: '保留的模板修改', weeks: [20] } }]
  const oldSettings = { semesterStartDate: '2026-09-14', totalWeeks: 20, setupCompleted: true }
  const saved = { classProfile: profile, personalCourses, overrides, settings: oldSettings }
  return { version: 1, ...saved, backup: { createdAt: '2026-09-21T00:00:00.000Z', ...structuredClone(saved) } }
}

const spring = { semesterStartDate: '2027-03-01', totalWeeks: 22 }

test('new semesters isolate the template, personal items, adjustments, backup and next-course calculation', () => {
  const original = legacySnapshot()
  original.personalCourses.push(course('合成旧学期事项', 1, [1], 11))
  original.localAdjustments = [{
    courseId: 'personal:合成旧学期事项',
    originalDate: '2026-09-14',
    change: { kind: 'move', date: '2026-09-15', startSection: 12, endSection: 12, room: '合成调课地点' },
  }]
  let reopenedState
  let oldId
  withStore(original, (store, writes) => {
    oldId = store.activeSemesterId
    assert.ok(store.mergedCourses.some(item => item.source === 'class-template'))
    store.createSemester(spring)
    assert.equal(writes.length, 1)
    assert.equal(writes[0].version, 2)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), original)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), writes[0])
    assert.equal(store.activeSemesterId, spring.semesterStartDate)
    assert.deepEqual(store.semesterArchives, [{ id: oldId, semesterStartDate: oldId, totalWeeks: TOTAL_WEEKS }])
    assert.equal(store.isBundledSemester, false)
    assert.equal(store.settings.setupCompleted, true)
    assert.deepEqual(store.mergedCourses, [])
    assert.equal(store.backup, undefined)
    assert.equal(store.getNextCourse(at('2026-09-15', 20, 15)).occurrence, undefined)
    store.addCourse(course('新学期个人课程', 1, [1, 22]))
    store.saveBackup()
    store.addCourse(course('新学期未保留的临时课程', 2, [2]))
    store.restoreBackup()
    assert.equal(store.getNextCourse(at(spring.semesterStartDate, 7)).occurrence.course.name, '新学期个人课程')
    assert.equal(store.personalCourses.length, 1)
    store.switchSemester(oldId)
    assert.equal(store.isBundledSemester, true)
    assert.ok(store.mergedCourses.some(item => item.source === 'class-template'))
    assert.equal(store.coursesOnDate(at('2026-09-15')).find(item => item.localOccurrence).room, '合成调课地点')
    assert.ok(store.getNextCourse(at('2026-09-15', 20, 15)).occurrence)
    assert.equal(store.backup.createdAt, original.backup.createdAt)
    store.switchSemester(spring.semesterStartDate)
    reopenedState = writes.at(-1)
    assert.equal(parseSnapshot(reopenedState).settings.totalWeeks, 22)
    setActivePinia(createPinia())
    const fresh = useTimetableStore()
    fresh.save()
    assert.deepEqual(writes.at(-1), reopenedState)
  })
  withStore(original, (store) => {
    assert.equal(store.activeSemesterId, spring.semesterStartDate)
    assert.equal(store.personalCourses[0].name, '新学期个人课程')
    store.switchSemester(oldId)
    assert.equal(store.coursesOnDate(at('2026-09-15')).find(item => item.localOccurrence).room, '合成调课地点')
    assert.deepEqual(store.personalCourses.find(item => item.name === '历史第20周').weeks, [19, 20])
    assert.equal(scheduleForDate(at('2026-09-20'), store.settings).kind, 'makeup')
  }, reopenedState)
})

test('archived academic data keeps its original calendar and reads a template profile absent from the current package', () => {
  let archived
  withStore(legacySnapshot(), (store, writes) => {
    store.createSemester(spring)
    archived = writes[0]
  })
  const term = archived.semesters.find(item => item.bundled)
  const key = term.snapshot.classProfile.classId
  term.snapshot.classProfile.classId = 'archive-only-program'
  term.snapshot.backup.classProfile.classId = 'archive-only-program'
  term.templates.find(item => item.classId === key).classId = 'archive-only-program'
  const frozen = term.templates.find(item => item.classId === 'archive-only-program')
  frozen.courses[0].name = '合成历史模板课程保留'
  term.snapshot.overrides = []
  term.snapshot.settings.academicCalendar.makeup.push({ actualDate: '2026-10-11', sourceDate: '2026-10-09' })
  withStore(archived, (store) => {
    store.switchSemester(term.id)
    assert.equal(store.classProfile.classId, 'archive-only-program')
    assert.ok(store.mergedCourses.some(item => item.name === '合成历史模板课程保留'))
    assert.equal(scheduleForDate(at('2026-10-11'), store.settings).kind, 'makeup')
    store.restoreBackup()
    assert.equal(scheduleForDate(at('2026-10-11'), store.settings).kind, 'makeup')
  })
})

test('invalid, duplicate, conflicting or uncommitted semester changes preserve the active semester and complete stored archive', () => {
  withStore(legacySnapshot(), (store, writes) => {
    const originalId = store.activeSemesterId
    assert.throws(() => store.createSemester({ ...spring, semesterStartDate: '2027-03-02' }), /周一/)
    assert.throws(() => store.createSemester({ ...spring, semesterStartDate: '2027-02-30' }), /周一/)
    assert.throws(() => store.createSemester({ ...spring, totalWeeks: 53 }), /教学周/)
    assert.throws(() => store.createSemester({ ...spring, semesterStartDate: originalId }), /已有学期/)
    assert.equal(writes.length, 0)
    store.createSemester(spring)
    const intact = structuredClone(writes[0])
    const realWrite = uni.setStorageSync
    uni.setStorageSync = () => {
      throw new Error('quota')
    }
    assert.throws(() => store.switchSemester(originalId), /保存失败/)
    assert.equal(store.activeSemesterId, spring.semesterStartDate)
    assert.equal(writes.length, 1)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), intact)
    uni.setStorageSync = realWrite
    const externallyEdited = structuredClone(intact)
    externallyEdited.activeSemesterId = originalId
    uni.setStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY, externallyEdited)
    assert.throws(() => store.createSemester({ semesterStartDate: '2027-09-06', totalWeeks: 18 }), /其他窗口/)
    assert.equal(store.activeSemesterId, spring.semesterStartDate)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), externallyEdited)
  })
})

test('a partially invalid semester archive or other-term backup cannot fall back to a partial write', () => {
  let archived
  withStore(legacySnapshot(), (store, writes) => {
    store.createSemester(spring)
    archived = writes[0]
  })
  const bundle = archived.semesters.find(item => item.bundled)
  bundle.snapshot.backup.settings.semesterStartDate = spring.semesterStartDate
  assert.equal(parseTimetableState(archived), null)
  withStore(archived, (store, writes) => {
    assert.ok(store.storageIssue)
    assert.throws(() => store.createSemester({ semesterStartDate: '2027-09-06', totalWeeks: 18 }), /暂停写入/)
    assert.equal(writes.length, 0)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), archived)
  })
})

test('an unfinished legacy law setup can be archived, reopened and completed with its frozen group', () => {
  let archived
  const snapshot = emptySnapshot()
  snapshot.classProfile = CLASS_PROFILES.find(item => item.classId === 'law')
  withStore(snapshot, (store, writes) => {
    store.createSemester(spring)
    archived = writes[0]
  })
  withStore(archived, (store) => {
    store.switchSemester(snapshot.settings.semesterStartDate)
    assert.equal(store.settings.setupCompleted, false)
    assert.deepEqual(store.mergedCourses, [])
    store.setProfile({ ...snapshot.classProfile, className: '分组01' })
    assert.equal(store.settings.setupCompleted, true)
    assert.ok(store.mergedCourses.some(item => item.source === 'class-template'))
  })
})

test('archive upgrade preserves the V1 rollback checkpoint and prevents stale V1 writes', () => {
  const legacy = legacySnapshot()
  withStore(legacy, (store, writes) => {
    const stale = useTimetableStore(createPinia())
    stale.load()
    const write = uni.setStorageSync
    uni.setStorageSync = () => {
      throw new Error('quota')
    }
    assert.throws(() => store.createSemester(spring), /保存失败/)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), legacy)
    assert.equal(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), undefined)
    uni.setStorageSync = write

    const editedLegacy = { ...legacy, personalCourses: [...legacy.personalCourses, course('旧包期间编辑', 3, [2])] }
    uni.setStorageSync(TIMETABLE_STORAGE_KEY, editedLegacy)
    assert.throws(() => store.createSemester(spring), /其他窗口/)
    assert.equal(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), undefined)
    store.retryLoad()
    assert.ok(store.personalCourses.some(item => item.name === '旧包期间编辑'))

    const preUpgrade = useTimetableStore(createPinia())
    preUpgrade.load()
    store.createSemester(spring)
    store.addCourse(course('新学期归档课', 1, [1]))
    const archive = writes.at(-1)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), editedLegacy)
    assert.throws(() => preUpgrade.skipSetup(), /其他窗口/)
    assert.throws(() => preUpgrade.rebuildStorage(), /其他窗口/)

    // The historical client has only the original key, including when it resets.
    uni.setStorageSync(TIMETABLE_STORAGE_KEY, emptySnapshot())
    assert.deepEqual(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), archive)
    const reopened = useTimetableStore(createPinia())
    reopened.load()
    assert.equal(reopened.activeSemesterId, spring.semesterStartDate)
    assert.equal(reopened.personalCourses[0].name, '新学期归档课')
    reopened.switchSemester(editedLegacy.settings.semesterStartDate)
    assert.ok(reopened.personalCourses.some(item => item.name === '旧包期间编辑'))
  })
})

test('an archive previously stored under the V1 key migrates only on a successful explicit write', () => {
  let oldArchive
  withStore(legacySnapshot(), (store, writes) => {
    store.createSemester(spring)
    oldArchive = writes[0]
  })
  withStore(oldArchive, (store, writes) => {
    assert.equal(store.activeSemesterId, spring.semesterStartDate)
    assert.equal(writes.length, 0)
    store.addCourse(course('从试用归档继续编辑', 1, [1]))
    assert.equal(writes.length, 1)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), oldArchive)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), writes[0])
    assert.equal(parseSnapshot(writes[0]).personalCourses[0].name, '从试用归档继续编辑')
  })
})

test('an invalid independent archive blocks fallback and explicit rebuild keeps the V2 format', () => {
  const legacy = legacySnapshot()
  const broken = { version: 99 }
  withStore(legacy, (store, writes) => {
    assert.match(store.storageIssue, /版本不兼容/)
    assert.deepEqual(store.personalCourses, [])
    assert.throws(() => store.skipSetup(), /暂停写入/)
    assert.equal(writes.length, 0)
    assert.deepEqual(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY), broken)
    store.rebuildStorage()
    assert.equal(store.storageIssue, '')
    assert.deepEqual(uni.getStorageSync(TIMETABLE_STORAGE_KEY), legacy)
    assert.equal(uni.getStorageSync(TIMETABLE_ARCHIVE_STORAGE_KEY).version, 2)
    assert.deepEqual(store.personalCourses, [])
    const reopened = useTimetableStore(createPinia())
    reopened.load()
    assert.deepEqual(reopened.personalCourses, [])
  }, broken)
})

test('single local moves are idempotent and drive the weekly grid, dated details and the home card', () => {
  const raw = emptySnapshot()
  const originalDate = '2026-11-11'
  const targetDate = '2026-11-13'
  const target = { ...course('合成同名课', 3, [8, 9, 10], 3), teacher: '' }
  const other = { ...course('另一门', 3, [9], 7), name: target.name, teacher: '' }
  raw.personalCourses = [target, other]
  raw.settings.setupCompleted = true
  withStore(raw, (store, writes) => {
    const projected = date => store.coursesOnDate(localDate(date))
    const original = store.getNextCourse(at(originalDate, 9))
    assert.equal(original.occurrence.course.id, target.id)

    const change = { kind: 'move', date: targetDate, startSection: 5, endSection: 5, room: ' B203 ' }
    store.setLocalOccurrenceAdjustment(target.id, originalDate, change)
    store.setLocalOccurrenceAdjustment(target.id, originalDate, change)
    assert.equal(writes.length, 1)
    assert.equal(writes[0].localAdjustments.length, 1)
    assert.deepEqual(projected(originalDate).map(course => course.id), [other.id])
    assert.deepEqual(projected('2026-11-04'), [target])
    assert.deepEqual(projected('2026-11-18'), [target])
    const [moved] = projected(targetDate)
    assert.equal(moved.room, 'B203')
    assert.equal(moved.startSection, 5)
    assert.deepEqual(moved.localOccurrence, { courseId: target.id, originalDate })
    assert.notEqual(moved.id, target.id)
    store.selectWeek(9)
    assert.deepEqual(store.scheduledDays[4].courses, [moved])
    const next = store.getNextCourse(at(targetDate, 12))
    assert.equal(next.occurrence.course.id, moved.id)
    assert.equal(homeCourseView(next, at(targetDate, 12)).room, 'B203')
    assert.deepEqual(store.getLocalAdjustmentsForDate(localDate(originalDate)), store.getLocalAdjustmentsForDate(localDate(targetDate)))

    store.undoLocalOccurrenceAdjustment(target.id, originalDate)
    assert.equal(writes.length, 2)
    assert.deepEqual(projected(originalDate), [target, other])
    assert.deepEqual(projected(targetDate), [])
  })
})

test('adding or editing a weekly course respects a one-off move onto a makeup day', () => {
  const raw = emptySnapshot()
  const moved = course('单次调课', 3, [5], 1)
  const other = course('原有课', 1, [3], 7)
  raw.personalCourses = [moved, other]
  withStore(raw, (store, writes) => {
    // Saturday follows the Monday timetable of week 3.
    store.setLocalOccurrenceAdjustment(moved.id, '2026-10-14', { kind: 'move', date: '2026-10-17', startSection: 5, endSection: 6 })
    const overlap = course('补课', 1, [3], 4, 5)
    assert.throws(() => store.addCourse(overlap), /2026-10-17.*单次调课.*冲突/)
    assert.throws(() => store.updateCourse(other.id, overlap), /冲突/)
    assert.equal(writes.length, 1)
    store.addCourse(course('另一周', 1, [4], 5))
    store.addCourse(course('相邻节次', 1, [3], 4))
    store.undoLocalOccurrenceAdjustment(moved.id, '2026-10-14')
    store.updateCourse(other.id, { ...overlap, startSection: 5 })
    assert.deepEqual(store.coursesOnDate(localDate('2026-10-17')).map(it => it.startSection).sort(), [4, 5])
  })
})

test('moving a template makeup keeps its source-week metadata and uses the actual clicked date', () => {
  const raw = emptySnapshot()
  raw.classProfile = CLASS_PROFILES.find(item => item.classId === 'mechatronic-engineering')
  const targetId = 'mechatronic-calculus-mon-03'
  const makeup = '2026-10-17'
  const destination = '2026-10-18'
  withStore(raw, (store) => {
    const original = store.getLocalOccurrence(targetId, makeup).course
    const earlier = store.coursesOnDate(localDate('2026-10-12')).find(course => course.id === targetId)
    assert.equal(store.getLocalOccurrence(targetId, '2026-09-28'), undefined)
    store.setLocalOccurrenceAdjustment(targetId, makeup, { kind: 'move', date: destination, startSection: 12, endSection: 12 })
    assert.equal(store.coursesOnDate(localDate(makeup)).some(course => course.id === targetId), false)
    const moved = store.coursesOnDate(localDate(destination)).find(course => course.localOccurrence?.courseId === targetId)
    assert.equal(moved.localOccurrence.originalDate, makeup)
    assert.equal(moved.templateCourseId, original.templateCourseId ?? original.id)
    for (const field of ['name', 'teacher', 'topic', 'credits', 'room'])
      assert.equal(moved[field], original[field])
    assert.deepEqual(store.coursesOnDate(localDate('2026-10-12')).find(course => course.id === targetId), earlier)
    store.undoLocalOccurrenceAdjustment(targetId, makeup)
    assert.deepEqual(store.coursesOnDate(localDate(makeup)).find(course => course.id === targetId), original)
  })
})

test('canceled and moved lessons survive reopening and back up together, with valid rollback and conflict checks', () => {
  const raw = emptySnapshot()
  const originalDate = '2026-11-11'
  const targetDate = '2026-11-13'
  const target = { ...course('暂停一节', 3, [9], 3), teacher: '' }
  const backupLesson = course('另一节课', 5, [9], 5)
  raw.personalCourses = [target, backupLesson]
  raw.settings.setupCompleted = true
  raw.backup = { createdAt: '2026-11-09T10:00:00.000Z', classProfile: null, personalCourses: raw.personalCourses, overrides: [], settings: raw.settings }
  withStore(raw, (store, writes) => {
    const move = (date, startSection = 5) => ({ kind: 'move', date, startSection, endSection: startSection })
    assert.throws(() => store.setLocalOccurrenceAdjustment(target.id, originalDate, move(targetDate)), /时段.*冲突/)
    assert.throws(() => store.setLocalOccurrenceAdjustment(target.id, originalDate, move('2026-02-30')), /日期/)
    assert.throws(() => store.setLocalOccurrenceAdjustment(target.id, originalDate, move(targetDate, 13)), /节次/)
    assert.throws(() => store.setLocalOccurrenceAdjustment(target.id, originalDate, move('2026-10-05')), /放假/)
    assert.equal(writes.length, 0)

    store.setLocalOccurrenceAdjustment(target.id, originalDate, { kind: 'cancel' })
    assert.equal(store.getNextCourse(at(originalDate, 9)).occurrence.course.id, backupLesson.id)
    assert.equal(store.getLocalAdjustmentsForDate(localDate(originalDate))[0].adjustment.change.kind, 'cancel')
    store.restoreBackup()
    assert.deepEqual(store.coursesOnDate(localDate(originalDate)), [target])
    assert.equal(store.getLocalAdjustmentsForDate(localDate(originalDate)).length, 0)
    store.setLocalOccurrenceAdjustment(target.id, originalDate, { kind: 'cancel' })
    store.setLocalOccurrenceAdjustment(backupLesson.id, targetDate, move(originalDate, 3))
    const before = writes.length
    assert.throws(() => store.undoLocalOccurrenceAdjustment(target.id, originalDate), /原时段.*冲突/)
    assert.equal(writes.length, before)
    store.saveBackup()

    setActivePinia(createPinia())
    const reopened = useTimetableStore()
    reopened.load()
    assert.equal(reopened.getLocalOccurrence(target.id, originalDate).adjustment.change.kind, 'cancel')
    assert.equal(reopened.getNextCourse(at(originalDate, 9)).occurrence.course.localOccurrence.courseId, backupLesson.id)
    reopened.undoLocalOccurrenceAdjustment(backupLesson.id, targetDate)
    reopened.undoLocalOccurrenceAdjustment(target.id, originalDate)
    assert.deepEqual(reopened.coursesOnDate(localDate(originalDate)), [target])
    reopened.restoreBackup()
    assert.equal(reopened.getLocalOccurrence(target.id, originalDate).adjustment.change.kind, 'cancel')
    assert.equal(reopened.getLocalOccurrence(backupLesson.id, targetDate).adjustment.change.kind, 'move')
  })
})

test('moved instances of the same course have distinct dated IDs and keep the original instance identity on a same-day move', () => {
  const raw = emptySnapshot()
  const lesson = course('同一门不同次', 3, [8, 9, 10], 3)
  const first = '2026-11-04'
  const second = '2026-11-11'
  const third = '2026-11-18'
  raw.personalCourses = [lesson]
  withStore(raw, (store) => {
    for (const [originalDate, section] of [[first, 5], [second, 6]]) {
      store.setLocalOccurrenceAdjustment(lesson.id, originalDate, { kind: 'move', date: third, startSection: section, endSection: section })
    }
    const three = store.coursesOnDate(localDate(third))
    assert.equal(new Set(three.map(course => course.id)).size, 3)
    assert.deepEqual(three.map(course => course.localOccurrence?.originalDate), [undefined, first, second])
    store.setLocalOccurrenceAdjustment(lesson.id, third, { kind: 'move', date: third, startSection: 7, endSection: 7 })
    const sameDay = store.coursesOnDate(localDate(third))
    assert.deepEqual(sameDay.map(course => course.localOccurrence.originalDate), [first, second, third])
    assert.equal(sameDay[2].startSection, 7)
  })
})

test('a repeated single change verifies storage before reporting success to a stale window', () => {
  const raw = emptySnapshot()
  const lesson = { ...course('并行窗口合成课', 3, [9], 3), teacher: '' }
  const date = '2026-11-11'
  raw.personalCourses = [lesson]
  withStore(raw, (first, writes) => {
    const change = { kind: 'cancel' }
    first.setLocalOccurrenceAdjustment(lesson.id, date, change)
    first.setLocalOccurrenceAdjustment(lesson.id, date, change)
    assert.equal(writes.length, 1)
    setActivePinia(createPinia())
    const other = useTimetableStore()
    other.load()
    other.undoLocalOccurrenceAdjustment(lesson.id, date)
    assert.throws(() => first.setLocalOccurrenceAdjustment(lesson.id, date, change), /其他窗口更新/)
    assert.deepEqual(other.coursesOnDate(localDate(date)), [lesson])
    assert.equal(writes.length, 2)
  })
})

test('teaching term and selectable weeks end at week 19', () => {
  assert.equal(TOTAL_WEEKS, 19)
  assert.deepEqual(ALL_WEEKS, Array.from({ length: 19 }, (_, index) => index + 1))
  assert.equal(currentWeek(localDate('2027-01-24'), settings), 19)
  assert.equal(scheduleForDate(localDate('2027-01-24'), settings).week, null)
  assert.equal(scheduleForDate(localDate('2027-01-24'), settings).kind, 'exam')
  assert.equal(scheduleForDate(localDate('2027-01-25'), settings).kind, 'outside-term')
  assert.equal(scheduleForDate(localDate('2027-01-25'), settings).week, null)
  assert.equal(scheduleForDate(localDate('2026-09-13'), settings).kind, 'outside-term')
  assert.equal(currentWeek(localDate('2027-01-25'), settings), 19)
  assert.deepEqual(coursesForDate([course('旧第20周', 1, [20])], localDate('2027-01-25'), settings), [])
})

test('all thirteen holiday dates suppress ordinary and personal courses, with inclusive boundaries', () => {
  const courses = Array.from({ length: 7 }, (_, index) => course(`星期${index + 1}`, index + 1, ALL_WEEKS))
  for (let offset = 0; offset < 13; offset++) {
    const date = localDate('2026-09-25')
    date.setDate(date.getDate() + offset)
    assert.equal(scheduleForDate(date, settings).kind, 'no-class')
    assert.deepEqual(coursesForDate(courses, date, settings), [])
  }
  assert.equal(coursesForDate(courses, localDate('2026-09-24'), settings).length, 1)
  const resumed = coursesForDate(courses, localDate('2026-10-08'), settings)
  assert.deepEqual(resumed.map(item => item.weekday), [4])
  assert.equal(scheduleForDate(localDate('2026-10-08'), settings).week, 4)
})

for (const [actualDate, sourceDate, sourceWeek, sourceWeekday, actualWeek, actualWeekday] of makeupDates) {
  test(`${actualDate} uses ${sourceDate} source week and weekday, with an actual-date occurrence`, () => {
    const sourceCourse = course('源日期课程', sourceWeekday, [sourceWeek])
    const courses = [
      sourceCourse,
      course('错误实际周课程', sourceWeekday, [actualWeek]),
      course('原本周末课程', actualWeekday, [actualWeek]),
    ]
    const before = structuredClone(courses)
    const schedule = scheduleForDate(at(actualDate, 16, 30), settings)
    assert.equal(schedule.kind, 'makeup')
    assert.equal(schedule.week, sourceWeek)
    assert.equal(schedule.weekday, sourceWeekday)
    assertDate(schedule.actualDate, actualDate)
    assert.equal(schedule.actualDate.getHours(), 0)
    assertDate(schedule.scheduleDate, sourceDate)
    // Source dates are holiday dates, but makeup reads their original schedule directly.
    assert.equal(scheduleForDate(localDate(sourceDate), settings).kind, 'no-class')
    assert.deepEqual(coursesForDate(courses, localDate(actualDate), settings), [sourceCourse])
    assert.deepEqual(courses, before)
    const state = nextCourse(courses, settings, at(actualDate, 7, 30))
    assert.equal(state.status, 'upcoming')
    assert.equal(state.occurrence.course.id, sourceCourse.id)
    assertDate(state.occurrence.date, actualDate)
    assertDate(state.occurrence.start, actualDate)
    assertDate(state.occurrence.end, actualDate)
    assert.equal(state.minutes, 30)
  })
}

test('ordinary weekday selection and New Year event do not invent extra no-class rules', () => {
  const thursday = course('星期四第4周', 4, [4])
  assert.deepEqual(coursesForDate([thursday, course('别的周', 4, [3])], localDate('2026-10-15'), settings), [])
  assert.deepEqual(coursesForDate([thursday], localDate('2026-10-08'), settings), [thursday])
  const ordinary = course('普通第5周星期四', 4, [5])
  assert.deepEqual(coursesForDate([thursday, ordinary], localDate('2026-10-15'), settings), [ordinary])
  const newYear = course('元旦普通周五课程', 5, [16])
  assert.equal(scheduleForDate(localDate('2027-01-01'), settings).kind, 'normal')
  assert.deepEqual(coursesForDate([newYear], localDate('2027-01-01'), settings), [newYear])
  assert.equal(nextCourse([newYear], settings, at('2027-01-01', 8, 10)).status, 'ongoing')
})

test('nextCourse skips holiday occurrences and resumes on the real return date', () => {
  const monday = course('假期星期一', 1, [4])
  const thursday = course('返校星期四', 4, [4])
  const state = nextCourse([monday, thursday], settings, at('2026-10-05', 8, 10))
  assert.equal(state.status, 'finished')
  assert.equal(state.occurrence.course.id, thursday.id)
  assertDate(state.occurrence.date, '2026-10-08')
  assert.equal(homeCourseView(state, localDate('2026-10-05')).subtitle, '下一节 · 10/8 08:00 · 返校星期四')
})

test('nextCourse and homeCourseView search future makeup by actual date', () => {
  const monday = course('源第3周周一', 1, [3])
  const state = nextCourse([monday], settings, at('2026-10-15', 20))
  assert.equal(state.status, 'finished')
  assertDate(state.occurrence.date, '2026-10-17')
  assert.equal(homeCourseView(state, localDate('2026-10-15')).subtitle, '下一节 · 10/17 08:00 · 源第3周周一')
  assert.equal(homeCourseView(state, localDate('2026-10-16')).subtitle, '下一节 · 明天 08:00 · 源第3周周一')
})

test('nextCourse keeps section boundaries and breaks on ordinary and makeup days', () => {
  for (const [date, weekday, week] of [['2026-10-08', 4, 4], ['2026-10-17', 1, 3]]) {
    const lesson = course('两节课', weekday, [week], 1, 2)
    const ongoing = nextCourse([lesson], settings, at(date, 8, 0))
    assert.equal(ongoing.status, 'ongoing')
    assert.equal(ongoing.minutes, 45)
    const breakTime = nextCourse([lesson], settings, at(date, 8, 45))
    assert.equal(breakTime.status, 'upcoming')
    assert.equal(breakTime.minutes, 5)
    assert.equal(breakTime.occurrence.start.getMinutes(), 50)
    assert.equal(nextCourse([lesson], settings, at(date, 8, 50)).status, 'ongoing')
    assert.equal(nextCourse([lesson], settings, at(date, 9, 35)).status, 'finished')

    const evening = course('三节晚课', weekday, [week], 10, 12)
    assert.deepEqual(sectionRange(evening), { start: '18:40', end: '21:05' })
    for (const [hour, minute, status, remaining, start] of [
      [18, 30, 'upcoming', 10, '18:40'],
      [18, 40, 'ongoing', 45, '18:40'],
      [19, 15, 'ongoing', 10, '18:40'],
      [19, 25, 'upcoming', 5, '19:30'],
      [19, 30, 'ongoing', 45, '19:30'],
      [20, 5, 'ongoing', 10, '19:30'],
      [20, 10, 'ongoing', 5, '19:30'],
      [20, 15, 'upcoming', 5, '20:20'],
      [20, 20, 'ongoing', 45, '20:20'],
      [20, 55, 'ongoing', 10, '20:20'],
    ]) {
      const now = at(date, hour, minute)
      const state = nextCourse([evening], settings, now)
      assert.equal(state.status, status, `${date} ${hour}:${minute}`)
      assert.equal(state.minutes, remaining)
      assert.equal(homeCourseView(state, now).time, start)
    }
    assert.equal(nextCourse([evening], settings, at(date, 21, 5)).status, 'finished')
  }
  assert.deepEqual(nextCourse([], settings, localDate('2026-10-08')), { status: 'empty' })
  assert.deepEqual(nextCourse([course('历史第20周', 1, [20])], settings, localDate('2027-01-25')), { status: 'finished' })
})

test('new course validation accepts week 19 and rejects historical week 20', () => {
  assert.equal(validFields(course('合法课程', 1, [19])), true)
  assert.equal(validFields(course('历史课程', 1, [20])), false)
  assert.equal(validFields(course('混合周次', 1, [19, 20])), false)
})

test('corrected mechatronic lessons finish after two sections in ordinary and makeup schedules', () => {
  const courses = getTemplateCourses({ classId: 'mechatronic-engineering' })
  const lessons = [
    ['mechatronic-calculus-mon-03', '2026-10-12', '09:55', '11:30', 11, 35],
    ['mechatronic-calculus-mon-03', '2026-10-17', '09:55', '11:30', 11, 35],
    ['mechatronic-drawing-tue-10', '2026-10-13', '18:40', '20:15', 20, 20],
    ['mechatronic-drawing-tue-10', '2026-10-24', '18:40', '20:15', 20, 20],
    ['mechatronic-english-thu-03', '2026-10-15', '09:55', '11:30', 11, 35],
    ['mechatronic-drawing-fri-03', '2026-10-16', '09:55', '11:30', 11, 35],
  ]
  for (const [id, date, start, end, hour, minute] of lessons) {
    const lesson = coursesForDate(courses, localDate(date), settings).find(item => item.id === id)
    assert.ok(lesson, `${id} should be scheduled on ${date}`)
    assert.deepEqual(sectionRange(lesson), { start, end })
    assert.equal(nextCourse([lesson], settings, at(date, hour, minute)).status, 'finished')
  }
  // Only the four confirmed lessons change; the two three-section lessons remain.
  for (const [id, date, hour, minute] of [
    ['mechatronic-ethics-law-tue-03', '2026-10-13', 11, 35],
    ['mechatronic-military-theory-wed-10', '2026-10-14', 20, 20],
  ]) {
    const lesson = courses.find(item => item.id === id)
    assert.ok(lesson)
    assert.equal(nextCourse([lesson], settings, at(date, hour, minute)).status, 'ongoing')
  }
})

test('saved mechatronic profiles pick up corrected free slots while preserving personal changes and backups', () => {
  const raw = emptySnapshot()
  raw.classProfile = CLASS_PROFILES.find(item => item.classId === 'mechatronic-engineering')
  raw.settings.setupCompleted = true
  raw.personalCourses = [course('已有个人课程', 7, [5], 8)]
  raw.overrides = [{ courseId: 'mechatronic-english-thu-03', changes: { room: '合成教室', endSection: 5 } }]
  raw.backup = { createdAt: '2026-10-15T00:00:00.000Z', ...structuredClone(raw) }
  withStore(raw, (store, writes) => {
    assert.equal(writes.length, 0)
    assert.equal(store.mergedCourses.find(item => item.id === 'mechatronic-calculus-mon-03').endSection, 4)
    assert.equal(store.mergedCourses.find(item => item.id === 'mechatronic-drawing-tue-10').endSection, 11)
    const customized = store.mergedCourses.find(item => item.id === 'mechatronic-english-thu-03')
    assert.equal(customized.room, '合成教室')
    assert.equal(customized.endSection, 5, 'deliberate personal overrides retain priority')
    const savedPersonal = JSON.parse(JSON.stringify(store.personalCourses))
    const savedOverrides = JSON.parse(JSON.stringify(store.overrides))
    const savedBackup = JSON.parse(JSON.stringify(store.backup))
    assert.throws(() => store.addCourse(course('仍有冲突', 1, [5], 4)), /冲突/)
    assert.throws(() => store.addCourse(course('个人调整仍占用', 4, [5], 5)), /冲突/)
    for (const [weekday, section] of [[1, 5], [2, 12], [5, 5]])
      store.addCourse(course(`已释放${weekday}-${section}`, weekday, [5], section))
    assert.equal(writes.length, 3)
    assert.deepEqual(store.personalCourses[0], savedPersonal[0])
    assert.equal(store.personalCourses.length, 4)
    assert.deepEqual(store.overrides, savedOverrides)
    assert.deepEqual(store.backup, savedBackup)
    assert.equal(store.backup.overrides[0].changes.endSection, 5)
    assert.equal(store.backup.createdAt, raw.backup.createdAt)
  })
})

test('legacy v1 snapshot migrates settings while preserving personal, override and backup week 20', () => {
  const raw = legacySnapshot()
  const original = structuredClone(raw)
  for (const input of [raw, JSON.stringify(raw)]) {
    const parsed = parseSnapshot(input)
    assert.ok(parsed)
    assert.equal(parsed.version, 1)
    assert.deepEqual(parsed.settings, { ...settings, setupCompleted: true })
    assert.deepEqual(parsed.personalCourses[0].weeks, [19, 20])
    assert.equal(parsed.personalCourses[0].id, raw.personalCourses[0].id)
    assert.deepEqual(parsed.overrides[0].changes.weeks, [20])
    assert.equal(parsed.overrides[0].changes.name, '保留的模板修改')
    assert.equal(parsed.backup.settings.totalWeeks, 19)
    assert.deepEqual(parsed.backup.personalCourses[0].weeks, [19, 20])
    assert.deepEqual(parsed.backup.overrides[0].changes.weeks, [20])
    assert.equal(parsed.backup.createdAt, raw.backup.createdAt)
  }
  assert.deepEqual(raw, original)
})

test('store parses every displayed real date and caps selectedWeek at 19', () => {
  const raw = emptySnapshot()
  raw.personalCourses = [course('假期周一', 1, [4]), course('补课源周一', 1, [3]), course('原周六', 6, [5])]
  withStore(raw, (store, writes) => {
    store.selectWeek(3)
    assert.ok(store.scheduledDays.every(day => day.courses.length === 0))
    store.selectWeek(5)
    const saturday = store.scheduledDays.find(day => day.date.getDay() === 6)
    assertDate(saturday.date, '2026-10-17')
    assert.equal(saturday.schedule.kind, 'makeup')
    assert.deepEqual(saturday.courses.map(item => item.name), ['补课源周一'])
    assert.equal(store.scheduledDays.find(day => day.date.getDay() === 1).courses.length, 0)
    store.selectWeek(20)
    assert.equal(store.selectedWeek, 19)
    assertDate(store.scheduledDays[6].date, '2027-01-24')
    assert.equal(writes.length, 0)
  })
})

test('store legacy load, unrelated course save and backup restore preserve historical user data', () => {
  const raw = legacySnapshot()
  withStore(raw, (store, writes) => {
    assert.equal(writes.length, 0, 'loading must not overwrite original storage')
    assert.equal(store.storageIssue, '')
    assert.equal(store.settings.totalWeeks, 19)
    assert.deepEqual(store.personalCourses[0].weeks, [19, 20])
    assert.throws(() => store.addCourse(course('新第20周', 7, [20])), /有效/)
    store.updateCourse(raw.personalCourses[0].id, { ...raw.personalCourses[0], name: '仅改名称仍含第20周' })
    assert.deepEqual(store.personalCourses[0].weeks, [19, 20])
    assert.equal(store.personalCourses[0].name, '仅改名称仍含第20周')
    assert.throws(() => store.updateCourse(raw.personalCourses[0].id, { ...raw.personalCourses[0], weeks: [20] }), /有效/)
    assert.equal(writes.length, 1)
    store.addCourse(course('无关合法课程', 7, [19], 12))
    assert.equal(writes.length, 2)
    const saved = writes[1]
    assert.deepEqual(saved.personalCourses.find(item => item.id === raw.personalCourses[0].id).weeks, [19, 20])
    assert.deepEqual(saved.overrides[0].changes.weeks, [20])
    assert.deepEqual(saved.backup.personalCourses[0].weeks, [19, 20])
    assert.deepEqual(saved.backup.overrides[0].changes.weeks, [20])
    store.restoreBackup()
    assert.equal(writes.length, 3)
    assert.equal(store.personalCourses.length, 1)
    assert.deepEqual(store.personalCourses[0].weeks, [19, 20])
    assert.deepEqual(store.overrides[0].changes.weeks, [20])
    assert.deepEqual(store.backup.personalCourses[0].weeks, [19, 20])
    assert.equal(store.settings.totalWeeks, 19)
    store.saveBackup()
    assert.equal(writes.length, 4)
    assert.deepEqual(store.backup.personalCourses[0].weeks, [19, 20])
    assert.deepEqual(store.backup.overrides[0].changes.weeks, [20])
  })
})
