/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import './helpers/register-ts-imports.mjs'

const { TIMETABLE_ARCHIVE_STORAGE_KEY, TIMETABLE_STORAGE_KEY, useTimetableStore } = await import('../src/stores/timetable.ts')
const { clearAssistantOccurrenceDraft, peekAssistantOccurrenceDraft, prepareAssistantOccurrenceNotice } = await import('../src/utils/assistant-occurrence-notice.ts')
const { emptySnapshot, localDate } = await import('../src/utils/timetable.ts')
const now = Date.parse('2026-11-25T03:00:00Z')
const originalDate = '2026-11-25'
const targetDate = '2026-11-27'
const original = '《合成同名课》原定2026年11月25日第3节'
const notice = `${original}，调至2026年11月27日第5节，教室F505。`

function lesson(id, fields = {}) {
  return { id: `personal:${id}`, source: 'personal', name: '合成同名课', weekday: 3, weeks: [11], startSection: 3, endSection: 3, room: '旧楼303', ...fields }
}

async function withStore(courses, run) {
  const previousUni = globalThis.uni
  const raw = emptySnapshot()
  raw.personalCourses = courses
  let stored = structuredClone(raw)
  const writes = []
  globalThis.uni = {
    getStorageSync(key) {
      if (key === TIMETABLE_ARCHIVE_STORAGE_KEY)
        return ''
      assert.equal(key, TIMETABLE_STORAGE_KEY)
      return structuredClone(stored)
    },
    setStorageSync(key, value) {
      assert.equal(key, TIMETABLE_STORAGE_KEY)
      stored = structuredClone(value)
      writes.push(stored)
    },
  }
  setActivePinia(createPinia())
  try {
    const store = useTimetableStore()
    store.load()
    await run(store, writes)
  }
  finally {
    setActivePinia(undefined)
    if (previousUni === undefined)
      delete globalThis.uni
    else
      globalThis.uni = previousUni
  }
}

async function ready(text, store, clock = now) {
  const result = await prepareAssistantOccurrenceNotice(text, store, clock)
  assert.equal(result.status, 'ready', result.reason)
  return result.draft
}

test('明确日期和节次只建立本机内存草稿，重复原文复用同一版本', async () => {
  const selected = lesson('confirmed')
  await withStore([selected, lesson('同名另一节', { startSection: 8, endSection: 8 })], async (store, writes) => {
    const draft = await ready(notice, store)
    assert.match(draft.id, /^[0-9a-f]{32}$/)
    assert.deepEqual({
      courseId: draft.courseId,
      originalDate: draft.originalDate,
      oldSections: [draft.originalStartSection, draft.originalEndSection],
      change: draft.change,
      sourceText: draft.sourceText,
    }, {
      courseId: selected.id,
      originalDate,
      oldSections: [3, 3],
      change: { kind: 'move', date: targetDate, startSection: 5, endSection: 5, room: 'F505' },
      sourceText: notice,
    })
    assert.equal(peekAssistantOccurrenceDraft(draft.id, now).sourceText, notice)
    draft.change.room = '调用方修改副本'
    assert.equal(peekAssistantOccurrenceDraft(draft.id, now).change.room, 'F505')
    const duplicate = await ready(notice, store, now + 100)
    assert.equal(duplicate.id, draft.id)
    assert.equal(duplicate.version, draft.version)
    assert.equal(store.coursesOnDate(localDate(targetDate)).length, 0)
    assert.equal(writes.length, 0)
    assert.equal(clearAssistantOccurrenceDraft(draft.id, draft.version, now + 100), true)
  })
})

test('完整补充复用同事项 ID，旧原文和旧清除令牌不能覆盖新版本', async () => {
  await withStore([lesson('same-task')], async (store, writes) => {
    const first = await ready(notice, store)
    const update = `${original}，改到2026-11-27第6节，教室改为G606。`
    const latest = await ready(update, store, now + 1000)
    assert.equal(latest.id, first.id)
    assert.equal(latest.version, first.version + 1)
    assert.equal(latest.change.room, 'G606')
    assert.equal(latest.change.startSection, 6)
    const replay = await prepareAssistantOccurrenceNotice(notice, store, now + 2000)
    assert.equal(replay.status, 'review')
    assert.match(replay.reason, /更新/)
    assert.equal(clearAssistantOccurrenceDraft(first.id, first.version, now + 2000), false)
    assert.equal(peekAssistantOccurrenceDraft(latest.id, now + 2000).sourceText, update)
    assert.equal(peekAssistantOccurrenceDraft(latest.id, now + 1000 + 15 * 60 * 1000), undefined)
    assert.equal(writes.length, 0)
  })
})

test('缺日期或节次、多个备选、过去的补充及非法日期节次只提示核对', async () => {
  await withStore([lesson('incomplete')], async (store, writes) => {
    const awaiting = [
      '《合成同名课》原定周三第3节，调至2026年11月27日第5节。',
      `${original}，调至周五第5节。`,
      `${original}，调至2026年11月27日，教室F505。`,
      `${original}，调至2026年11月27日第5节或周四。`,
      `${original}，调至2026年11月27日第5节，教室 F505、F506 或者等通知。`,
      `${original}，调至2026年11月27日第13节。`,
      `${original}，调至2027年2月30日第5节。`,
      `${original}，调至2027年2月20日第5节。`,
      `${original}，调至2026年10月2日第5节。`,
      `${original}，调至2026年11月27日第5节。另《合成同名课》周四停课。`,
      `${original}，调至2026年11月27日第5节、第6节。`,
      `${original}，体育课停课。`,
    ]
    for (const input of awaiting) {
      const result = await prepareAssistantOccurrenceNotice(input, store, now)
      assert.equal(result.status, 'review', input)
    }
    assert.equal((await prepareAssistantOccurrenceNotice('迎新晚会今天举行。', store, now)).status, 'unrelated')
    assert.equal(writes.length, 0)
  })
})

test('停课可预填，明确否定、照常和恢复的文本不会预填停课', async () => {
  await withStore([lesson('cancel')], async (store, writes) => {
    const variants = ['不会停课', '无需停课', '不再停课', '不得停课', '照常上课', '恢复上课', '停课通知取消，课程正常上课']
    for (const value of variants) {
      const result = await prepareAssistantOccurrenceNotice(`${original}${value}。`, store, now)
      assert.equal(result.status, 'review', value)
    }
    const cancel = '停课通知：课程名称：合成同名课2026-11-25第3节停课。'
    const draft = await ready(cancel, store)
    assert.deepEqual(draft.change, { kind: 'cancel' })
    assert.equal(writes.length, 0)
    store.setLocalOccurrenceAdjustment(draft.courseId, draft.originalDate, draft.change)
    assert.equal(store.coursesOnDate(localDate(originalDate)).length, 0)
    assert.equal(clearAssistantOccurrenceDraft(draft.id, draft.version, now), true)
    const applied = await prepareAssistantOccurrenceNotice(cancel, store, now + 1000)
    assert.equal(applied.status, 'review')
    assert.match(applied.reason, /已保存/)
    assert.equal(writes.length, 1)
  })
})

test('同名同日同节无法识别，目标占用也不会打开确认草稿', async () => {
  await withStore([lesson('duplicate-a'), lesson('duplicate-b')], async (store, writes) => {
    const ambiguous = await prepareAssistantOccurrenceNotice(notice, store, now)
    assert.equal(ambiguous.status, 'review')
    assert.match(ambiguous.reason, /同名同节次/)
    assert.equal(writes.length, 0)
  })
  await withStore([lesson('blocked'), lesson('现有周五课', { weekday: 5, startSection: 5, endSection: 6, name: '测试冲突课' })], async (store, writes) => {
    const conflict = await prepareAssistantOccurrenceNotice(notice, store, now)
    assert.equal(conflict.status, 'review')
    assert.match(conflict.reason, /冲突/)
    assert.equal(writes.length, 0)
  })
})

test('校历补课按学生实际日期定位，缺新教室沿用本机现行安排', async () => {
  await withStore([lesson('made-up', { name: '补课合成样本', weekday: 1, weeks: [3] })], async (store, writes) => {
    const original = '《补课合成样本》原定2026年10月17日第3节'
    const changed = await ready(`${original}，调至2026年10月19日第5节，教室B401。`, store)
    assert.equal(changed.originalDate, '2026-10-17')
    store.setLocalOccurrenceAdjustment(changed.courseId, changed.originalDate, changed.change)
    clearAssistantOccurrenceDraft(changed.id, changed.version, now)
    const draft = await ready(`${original}，调至2026年10月19日第6节。`, store)
    assert.equal(draft.change.room, 'B401')
    assert.equal(writes.length, 1)
    assert.equal(clearAssistantOccurrenceDraft(draft.id, draft.version, now), true)
    const sourceDate = await prepareAssistantOccurrenceNotice('《补课合成样本》2026-09-28第3节停课。', store, now)
    assert.equal(sourceDate.status, 'review')
  })
})

test('微信安全随机数异步回调颠倒时，较早通知不能覆盖同课次最新草稿', async () => {
  const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  const previousWx = globalThis.wx
  const callbacks = []
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined })
  globalThis.wx = { getRandomValues: options => callbacks.push(options) }
  try {
    await withStore([lesson('async')], async (store, writes) => {
      const olderRequest = prepareAssistantOccurrenceNotice(notice, store, now)
      const nextText = `${original}，改至2026-11-27第6节，教室G606。`
      const newerRequest = prepareAssistantOccurrenceNotice(nextText, store, now + 1)
      assert.equal(callbacks.length, 2)
      callbacks[1].success({ randomValues: new Uint8Array(16).fill(3).buffer })
      const newer = await newerRequest
      callbacks[0].success({ randomValues: new Uint8Array(16).fill(7).buffer })
      const older = await olderRequest
      assert.equal(newer.status, 'ready')
      assert.equal(older.status, 'review')
      assert.equal(peekAssistantOccurrenceDraft(newer.draft.id, now + 2).sourceText, nextText)
      assert.deepEqual(writes, [])
      assert.equal(clearAssistantOccurrenceDraft(newer.draft.id, newer.draft.version, now + 2), true)
    })
  }
  finally {
    if (previousCrypto)
      Object.defineProperty(globalThis, 'crypto', previousCrypto)
    else
      delete globalThis.crypto
    if (previousWx === undefined)
      delete globalThis.wx
    else
      globalThis.wx = previousWx
  }
})
