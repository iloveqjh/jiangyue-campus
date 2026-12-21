import assert from 'node:assert/strict'
// The repository's app tests intentionally run on Node's built-in test runner.
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'
import { resolveFavoritePosts } from '../src/repositories/community/favorites.ts'

function post(id) {
  return { id, type: 'dynamic', content: id, authorId: 'author', author: { id: 'author', nickname: '同学', role: 'user' }, createdAt: '2026-01-01T00:00:00.000Z', status: 'published', likedBy: [], favoritedBy: ['me'] }
}

test('favorites resolve directly by id beyond the first 20 feed records without duplicates', async () => {
  const records = new Map(Array.from({ length: 25 }, (_, index) => [`post-${index + 1}`, post(`post-${index + 1}`)]))
  const requested = []
  const result = await resolveFavoritePosts(['post-25', 'post-21', 'post-25'], async (id) => {
    requested.push(id)
    return records.get(id)
  })
  assert.deepEqual(requested, ['post-25', 'post-21'])
  assert.deepEqual(result.items.map(item => item.id), ['post-25', 'post-21'])
  assert.equal(result.unavailableCount, 0)
})

test('favorites omit unavailable targets and report them honestly', async () => {
  const result = await resolveFavoritePosts(['active', 'deleted', 'hidden'], async id => id === 'active' ? post(id) : undefined)
  assert.deepEqual(result.items.map(item => item.id), ['active'])
  assert.equal(result.unavailableCount, 2)
})

test('favorites fail as a whole on lookup errors instead of claiming an empty collection', async () => {
  await assert.rejects(resolveFavoritePosts(['network-error'], async () => {
    throw new Error('network unavailable')
  }), /network unavailable/)
})
