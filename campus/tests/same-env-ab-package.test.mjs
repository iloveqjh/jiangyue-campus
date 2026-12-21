/* eslint-disable test/no-import-node-test -- Local isolated filesystem fixtures only. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { preparePrivateQaDirectory } from '../scripts/prepare-same-env-ab.mjs'

test('private QA output refuses ignored-directory escape, missing ignore and tracked targets before saving a token', (t) => {
  function fixture(ignore = '/output/\n') {
    const base = mkdtempSync(path.join(tmpdir(), 'nanyue-qa-private-'))
    const root = path.join(base, 'repo')
    mkdirSync(root)
    assert.equal(spawnSync('git', ['init', '-q', root]).status, 0)
    writeFileSync(path.join(root, '.gitignore'), ignore)
    t.after(() => {
      const target = realpathSync(base)
      assert.equal(path.dirname(target), realpathSync(tmpdir()))
      assert.ok(path.basename(target).startsWith('nanyue-qa-private-'))
      rmSync(target, { recursive: true, force: true })
    })
    return { base, root }
  }
  const good = fixture()
  assert.equal(preparePrivateQaDirectory(good.root), path.join(good.root, 'output/same-env-ab.local'))
  const missingIgnore = fixture('')
  assert.throws(() => preparePrivateQaDirectory(missingIgnore.root), /NOT_IGNORED/)
  assert.equal(existsSync(path.join(missingIgnore.root, 'output')), false)
  const linked = fixture()
  const other = path.join(linked.base, 'other')
  mkdirSync(other)
  symlinkSync(other, path.join(linked.root, 'output'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => preparePrivateQaDirectory(linked.root), /LINK_REFUSED/)
  assert.equal(existsSync(path.join(other, 'same-env-ab.local')), false)
  const tracked = fixture()
  const parent = preparePrivateQaDirectory(tracked.root)
  writeFileSync(path.join(parent, 'already-tracked'), 'synthetic-only')
  assert.equal(spawnSync('git', ['-C', tracked.root, 'add', '-f', '--', 'output/same-env-ab.local/already-tracked']).status, 0)
  assert.throws(() => preparePrivateQaDirectory(tracked.root), /NOT_IGNORED/)
})
