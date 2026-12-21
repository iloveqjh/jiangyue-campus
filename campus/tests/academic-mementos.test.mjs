/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { getWornTitleForPreview, readSparkDays, saveSparkDay, saveWornSpark, SparkReadError, sparkStats, sparkTitleState } from '../src/utils/spark-days.ts'

const recordKey = 'nanyue:academic:local-demo:spark:v1'
const wornKey = 'nanyue:academic:local-demo:spark-worn:v1'

function localStorage(disk) {
  return {
    getStorageInfoSync: () => ({ keys: [...disk.keys()] }),
    getStorageSync: key => structuredClone(disk.get(key)),
    setStorageSync: (key, value) => disk.set(key, structuredClone(value)),
  }
}

function consecutive(start, count) {
  return Array.from({ length: count }, (_, i) => start + i)
}

test('30 个不同的连续北京日首次达标；多签、间隔、未来和之后再次达标均不提前或覆盖首次日期', () => {
  const history = [...consecutive(1, 29), 29, ...consecutive(31, 30), ...consecutive(62, 30)].reverse()
  assert.equal(sparkStats(history, 30).firstThirtyDay, undefined)
  assert.equal(sparkStats(history, 31).current, 1)
  assert.equal(sparkStats(history, 59).firstThirtyDay, undefined)
  assert.equal(sparkStats(history, 60).firstThirtyDay, 60)
  assert.equal(sparkStats(history, 94).current, 0)
  assert.equal(sparkStats(history, 94).firstThirtyDay, 60)
})

test('届别待核实、非首届、首届未达标和已获得分别处理；后核实可使用既有签到记录', () => {
  assert.equal(sparkTitleState('unknown', 30), 'unverified')
  assert.equal(sparkTitleState('other', 30), 'ineligible')
  assert.equal(sparkTitleState('first', undefined), 'in-progress')
  assert.equal(sparkTitleState('first', 30), 'earned')
  const disk = new Map([[recordKey, consecutive(1, 30)]])
  const store = localStorage(disk)
  for (const cohort of ['unknown', 'other'])
    assert.throws(() => saveWornSpark(store, true, 30, cohort), /尚未获得/)
  assert.throws(() => saveWornSpark(store, true, 29, 'first'), /尚未获得/)
  assert.equal(getWornTitleForPreview(store, 30, 'first'), false)
  saveWornSpark(store, true, 30, 'first')
  assert.equal(getWornTitleForPreview(localStorage(disk), 50, 'first'), true)
  assert.equal(getWornTitleForPreview(store, 29, 'first'), false)
  for (const cohort of ['other', 'unknown'])
    assert.equal(getWornTitleForPreview({ getStorageInfoSync: () => assert.fail('未确认首届时读取了佩戴记录') }, 50, cohort), false)
  saveWornSpark(store, false, 50, 'first')
  assert.equal(getWornTitleForPreview(localStorage(disk), 50, 'first'), false)
  assert.deepEqual(readSparkDays(store), consecutive(1, 30))
})

test('历史佩戴 ID 均视作未佩戴，保留原签到，只有用户主动佩戴才更新偏好', () => {
  const days = consecutive(1, 35)
  for (const old of ['first', 'three', 'week', 'return', 'founding', 'early', 'none']) {
    const disk = new Map([[recordKey, days], [wornKey, old]])
    const store = localStorage(disk)
    assert.equal(getWornTitleForPreview(store, 35, 'first'), false)
    assert.equal(disk.get(wornKey), old)
    saveWornSpark(store, true, 35, 'first')
    assert.equal(getWornTitleForPreview(store, 35, 'first'), true)
    assert.deepEqual(disk.get(recordKey), days)
  }
})

test('佩戴偏好损坏或写入失败时保留原记录，仍可独立签到', () => {
  const disk = new Map([[recordKey, consecutive(1, 30)]])
  const store = localStorage(disk)
  saveWornSpark(store, true, 30, 'first')
  const failedWrite = {
    ...store,
    setStorageSync() {
      throw new Error('本机存储已满')
    },
  }
  assert.throws(() => saveWornSpark(failedWrite, false, 30, 'first'), /已满/)
  assert.equal(getWornTitleForPreview(store, 30, 'first'), true)
  disk.set(wornKey, 'unexpected')
  assert.throws(() => saveWornSpark(store, true, 31, 'first'), SparkReadError)
  assert.equal(disk.get(wornKey), 'unexpected')
  saveSparkDay(store, 31)
  assert.deepEqual(readSparkDays(store), consecutive(1, 31))
})
