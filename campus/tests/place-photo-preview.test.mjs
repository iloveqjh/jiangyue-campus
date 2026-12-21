/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { createPlacePhotoWorkshopStore, isPlacePhotoThumbnail, materialPlacePhotoLimit, placePhotoPreviewPaths, placePhotoThumbnailBytes, updatePlacePhotoPreview } from '../src/pages/materials/place-photo-preview.ts'

test('local material photo preview never accepts arbitrary image URLs', () => {
  assert.deepEqual(placePhotoPreviewPaths([
    'wxfile://one',
    'https://tmp/two',
    'https://public.example/picture',
    'blob:https://campus.example/three',
    'data:image/png;base64,apayload',
  ], true), ['wxfile://one', 'https://tmp/two'])
  assert.deepEqual(placePhotoPreviewPaths([
    'blob:https://campus.example/one',
    'https://tmp/two',
    'javascript:alert()',
    'https://public.example/picture',
    'wxfile://three',
  ], false), ['blob:https://campus.example/one'])
})

const id = 'proposal_1765123000123_abcd1234'
const testJpeg = 'data:image/jpeg;base64,/9j/AP/Z'

test('workshop thumbnails enforce an inline JPEG and exact decoded-byte limit', () => {
  assert.equal(isPlacePhotoThumbnail(testJpeg), true)
  assert.equal(isPlacePhotoThumbnail('https://example.org/photo.jpg'), false)
  assert.equal(isPlacePhotoThumbnail(testJpeg.replace('image/jpeg', 'image/png')), false)
  assert.equal(isPlacePhotoThumbnail('data:image/jpeg;base64, /9j/AP/Z'), false)
  function sized(bytes) {
    const image = Buffer.alloc(bytes)
    image.set([0xFF, 0xD8, 0xFF])
    return `data:image/jpeg;base64,${image.toString('base64')}`
  }
  assert.equal(isPlacePhotoThumbnail(sized(placePhotoThumbnailBytes)), true)
  assert.equal(isPlacePhotoThumbnail(sized(placePhotoThumbnailBytes + 1)), false)
})

test('workshop activates only on-device and binds pending photos to their real author', () => {
  let actor = 'student-a'
  let owner = 'student-a'
  let records
  let opens = 0
  const port = {
    actor: () => actor,
    owner: () => owner,
    read: () => {
      opens++
      return records
    },
    write: value => records = value,
  }
  const closed = createPlacePhotoWorkshopStore({ ...port, enabled: false })
  assert.throws(() => closed.save(id, 'student-a', [testJpeg]))
  assert.deepEqual(closed.read(id), [])
  closed.remove(id)
  assert.equal(opens, 0)
  const store = createPlacePhotoWorkshopStore({ ...port, enabled: true })
  actor = 'student-b'
  assert.throws(() => store.save(id, 'student-b', [testJpeg]))
  actor = 'student-a'
  assert.throws(() => store.save(id, 'student-b', [testJpeg]))
  store.save(id, 'student-a', [testJpeg])
  assert.deepEqual(store.read(id), [testJpeg])
  actor = 'student-b'
  assert.deepEqual(store.read(id), [])
  store.remove(id)
  actor = 'maintainer'
  assert.deepEqual(store.read(id), [testJpeg])
  assert.throws(() => store.save(id, 'maintainer', [testJpeg]))
  owner = undefined
  assert.deepEqual(store.read(id), [])
  store.remove(id)
  store.remove(id)
  assert.deepEqual(records, [])
})

test('a workshop photo expires in 24 hours and retained records have a device budget', () => {
  let time = 1765123000123
  let records
  const store = createPlacePhotoWorkshopStore({
    enabled: true,
    actor: () => 'student-a',
    owner: () => 'student-a',
    read: () => records,
    write: value => records = value,
    now: () => time,
  })
  store.save(id, 'student-a', [testJpeg])
  const large = Buffer.alloc(placePhotoThumbnailBytes)
  large.set([0xFF, 0xD8, 0xFF])
  const photo = `data:image/jpeg;base64,${large.toString('base64')}`
  store.save('proposal_1765123000123_second', 'student-a', [photo, photo, photo])
  store.save('proposal_1765123000123_third', 'student-a', [photo, photo, photo])
  assert.throws(() => store.save('proposal_1765123000123_fourth', 'student-a', [photo, photo, photo]))
  assert.deepEqual(store.read(id), [testJpeg])
  time += 24 * 60 * 60 * 1000
  assert.deepEqual(store.read(id), [])
  assert.deepEqual(records, [])
})

test('local material photo preview merges additions without duplicate previews and stays at three', () => {
  assert.deepEqual(updatePlacePhotoPreview(['wxfile://one', 'wxfile://two'], [
    'wxfile://two',
    'https://public.example/picture',
    'wxfile://three',
    'wxfile://four',
  ], true), ['wxfile://one', 'wxfile://two', 'wxfile://three'])
  assert.deepEqual(updatePlacePhotoPreview([], 'wxfile://one', true), ['wxfile://one'])
})

test('the trial chooser can fill nine ordered slots, remove one, and add a replacement without duplicates', () => {
  const full = Array.from({ length: 9 }, (_, i) => `wxfile://photo-${i}`)
  const initial = full.slice(0, 5)
  const added = [
    initial[4],
    'https://untrusted.example/photo',
    ...full.slice(5),
    'wxfile://overflow',
  ]
  assert.equal(materialPlacePhotoLimit, 9)
  assert.deepEqual(placePhotoPreviewPaths(full, true, materialPlacePhotoLimit), full)
  assert.deepEqual(updatePlacePhotoPreview(initial, added, true, materialPlacePhotoLimit), full)
  const remaining = full.filter(path => path !== full[3])
  assert.deepEqual(updatePlacePhotoPreview(remaining, ['wxfile://overflow', full[0]], true, materialPlacePhotoLimit), [...remaining, 'wxfile://overflow'])
  assert.equal(placePhotoPreviewPaths(full, true).length, 3)
  assert.deepEqual(placePhotoPreviewPaths(full, true, 0), [])
})
