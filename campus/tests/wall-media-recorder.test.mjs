/* eslint-disable test/no-import-node-test -- The repository runs these checks with node --test. */
import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers/app-loader.mjs'

const { beginWallMediaVisit, createWallMediaRecorder } = await import('../src/services/media/wall-diagnostics.ts')

test('developer measurements use anonymous ordinals and name repeat visibility without assuming a cache hit', () => {
  let now = 100
  const records = []
  const rawScope = 'private-user https://example.invalid/private-path sensitive-post synthetic-image'
  const begin = createWallMediaRecorder(row => records.push(JSON.parse(JSON.stringify(row))), () => now)
  const wall = begin(rawScope, 'wall')
  now = 138
  wall.firstGridImage(2, 'decoded')
  wall.firstGridImage(1, 'decoded')
  const preview = wall.start('clear-preview', 2)
  now = 170
  preview.fileReady()
  now = 189
  preview.finish('ok', 'decoded')
  preview.finish('failed')
  const revisit = begin(rawScope, 'wall')
  revisit.firstGridImage(0, 'retained')
  const detail = begin(rawScope, 'detail')
  detail.start('original', 1).finish('cancelled')
  assert.deepEqual(records, [
    { sample: 1, run: 1, surface: 'wall', visit: 'first', image: 3, stage: 'first-grid-image', outcome: 'ok', ms: 38, render: 'decoded' },
    { sample: 1, run: 1, surface: 'wall', visit: 'first', image: 3, stage: 'clear-preview', outcome: 'ok', ms: 51, readyMs: 32, render: 'decoded' },
    { sample: 1, run: 2, surface: 'wall', visit: 'repeat', image: 1, stage: 'first-grid-image', outcome: 'ok', ms: 0, render: 'retained' },
    { sample: 1, run: 3, surface: 'detail', visit: 'first', image: 2, stage: 'original', outcome: 'cancelled', ms: 0 },
  ])
  for (const secret of rawScope.split(' '))
    assert.equal(JSON.stringify(records).includes(secret), false)
})

test('developer recording stays off without the build-time flag and a development runtime', () => {
  assert.equal(beginWallMediaVisit('synthetic-post', 'wall'), undefined)
})
