/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readSparkDays, saveSparkDay, shanghaiDay, SparkReadError, sparkStats, sparkWeek } from '../src/utils/spark-days.ts'

function openStorage(disk) {
  return {
    getStorageInfoSync: () => ({ keys: [...disk.keys()] }),
    getStorageSync: key => structuredClone(disk.get(key)),
    setStorageSync: (key, value) => disk.set(key, structuredClone(value)),
  }
}

test('本机火花重开后仍可读取，同日不再写入，上海零点后可延续', () => {
  const disk = new Map()
  const now = Date.parse('2026-11-24T15:59:59.999Z')
  const day = shanghaiDay(now)
  saveSparkDay(openStorage(disk), day)
  const reopened = openStorage(disk)
  assert.deepEqual(readSparkDays(reopened), [day])
  assert.deepEqual(saveSparkDay({ ...reopened, setStorageSync: () => assert.fail('同日重复写入') }, day), [day])
  const tomorrow = shanghaiDay(now + 1)
  assert.equal(tomorrow, day + 1)
  saveSparkDay(reopened, tomorrow)
  assert.equal(sparkStats(readSparkDays(openStorage(disk)), tomorrow).current, 2)
})

test('保存失败不提前点亮，原记录可重试，损坏的数据不会被覆盖', () => {
  const disk = new Map()
  const store = openStorage(disk)
  saveSparkDay(store, 10)
  const failed = {
    ...store,
    setStorageSync() {
      throw new Error('磁盘已满')
    },
  }
  assert.throws(() => saveSparkDay(failed, 11), /磁盘已满/)
  assert.deepEqual(readSparkDays(store), [10])
  assert.deepEqual(saveSparkDay(store, 11), [10, 11])
  const [key] = disk.keys()
  disk.set(key, '')
  assert.throws(() => saveSparkDay(store, 12), SparkReadError)
  assert.equal(disk.get(key), '')
})

test('设备时间回拨时，周历和累计统计一同暂隐未来记录，恢复日期后重新显示', () => {
  const today = shanghaiDay(Date.parse('2026-11-25T04:00:00Z'))
  const days = [today - 1, today, today + 1]
  const marked = date => sparkWeek(date, days).filter(slot => slot.marked).map(slot => slot.day)
  assert.deepEqual(marked(today), [today - 1, today])
  assert.equal(sparkStats(days, today).total, marked(today).length)
  assert.deepEqual(marked(today + 1), days)
  assert.equal(sparkStats(days, today + 1).total, marked(today + 1).length)
})
