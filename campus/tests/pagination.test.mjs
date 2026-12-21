import assert from 'node:assert/strict'
import test from 'node:test'
import { createQueryPageState, isPageRequestCurrent, postQueryKey, uniqueById } from '../src/utils/pagination.ts'

test('post query identity separates default, category, context, and mine', () => {
  assert.equal(postQueryKey(), 'default')
  assert.equal(postQueryKey({ type: 'help' }), 'category:help')
  assert.equal(postQueryKey({ context: { type: 'course', id: 'course:math', title: 'Math' } }), 'context:course:course:math')
  assert.equal(postQueryKey({ mine: true }), 'mine')
})

test('page append preserves order, replaces duplicate records, and starts refreshable', () => {
  const state = createQueryPageState()
  assert.equal(state.hasMore, true)
  state.items = uniqueById([{ id: 'one', value: 1 }, { id: 'two', value: 2 }], [{ id: 'two', value: 20 }, { id: 'three', value: 3 }])
  assert.deepEqual(state.items, [{ id: 'one', value: 1 }, { id: 'two', value: 20 }, { id: 'three', value: 3 }])
})

test('refresh revision and cursor ownership reject stale load-more responses', () => {
  const categoryA = createQueryPageState()
  const categoryB = createQueryPageState()
  categoryA.revision = 1
  categoryA.nextCursor = 'a-page-2'
  categoryB.revision = 1
  categoryB.nextCursor = 'b-page-2'

  assert.equal(isPageRequestCurrent(categoryA, 1, 'a-page-2'), true)
  assert.equal(isPageRequestCurrent(categoryB, 1, 'a-page-2'), false)
  categoryA.revision++
  categoryA.nextCursor = undefined
  assert.equal(isPageRequestCurrent(categoryA, 1, 'a-page-2'), false)
})
