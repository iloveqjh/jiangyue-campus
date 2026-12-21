/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createMaterialPlacePhotoRead } from '../src/components/material-place-photo-read.ts'

test('invalid or expired details cannot load photos and clicking removes the stale gallery', async () => {
  let calls = 0
  const gallery = [['old']]
  const reader = createMaterialPlacePhotoRead(
    async () => {
      calls++
      return ['photo']
    },
    urls => gallery.push(urls),
  )
  assert.deepEqual(await reader.readCurrent('expired', () => false), [])
  assert.deepEqual(await reader.readCurrent('expired', () => false, true), [])
  assert.equal(calls, 0)
  assert.deepEqual(gallery, [['old'], []])
})

test('late photo reads cannot repaint after leaving a detail or switching material', async () => {
  const pending = new Map()
  const paints = []
  const reader = createMaterialPlacePhotoRead(
    ({ materialId }) => new Promise(resolve => pending.set(materialId, resolve)),
    urls => paints.push(urls),
  )
  const left = reader.readCurrent('leaving', () => true)
  reader.clear()
  const next = reader.readCurrent('current', () => true)
  pending.get('current')(['new'])
  assert.deepEqual(await next, ['new'])
  pending.get('leaving')(['old'])
  assert.deepEqual(await left, [])
  assert.deepEqual(paints, [[], ['new']])
})

test('photo zoom fetches again, and withdrawn or permission-denied photos disappear', async () => {
  let response = async () => ['approved']
  const paints = []
  const reader = createMaterialPlacePhotoRead(
    () => response(),
    urls => paints.push(urls),
  )
  await reader.readCurrent('place', () => true)
  assert.deepEqual(await reader.readCurrent('place', () => true, true), ['approved'])
  assert.deepEqual(paints, [['approved']])
  response = async () => []
  assert.deepEqual(await reader.readCurrent('place', () => true, true), [])
  response = async () => {
    throw Object.assign(new Error('access withdrawn'), { code: 'FORBIDDEN' })
  }
  assert.deepEqual(await reader.readCurrent('place', () => true, true), [])
  assert.deepEqual(paints, [['approved'], [], []])
})
