import assert from 'node:assert/strict'
import test from 'node:test'
import { LatestRequest } from '../src/utils/latest-request.ts'

test('only the newest request revision can commit state', () => {
  const requests = new LatestRequest()
  const older = requests.begin()
  const newer = requests.begin()

  assert.equal(requests.isCurrent(older), false)
  assert.equal(requests.isCurrent(newer), true)
})
