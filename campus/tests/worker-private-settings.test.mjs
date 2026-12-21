/* eslint test/no-import-node-test: off -- This fixture uses the repository's node --test runner. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../scripts/prepare-worker-settings.mjs', import.meta.url))

function fixture(t, ignore = '/output/worker-private/\n') {
  const temporary = mkdtempSync(path.join(tmpdir(), 'nanyue-worker-settings-'))
  const root = path.join(temporary, 'repository')
  mkdirSync(path.join(root, 'scripts'), { recursive: true })
  copyFileSync(source, path.join(root, 'scripts/prepare-worker-settings.mjs'))
  writeFileSync(path.join(root, '.gitignore'), ignore)
  const git = (...args) => {
    const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, 'isolated Git fixture command must succeed')
    return result.stdout
  }
  git('init', '-q')
  t.after(() => {
    const absolute = realpathSync(temporary)
    const parent = realpathSync(tmpdir())
    assert.equal(path.dirname(absolute), parent)
    assert.ok(path.basename(absolute).startsWith('nanyue-worker-settings-'))
    rmSync(absolute, { recursive: true, force: true })
  })
  const run = target => spawnSync(process.execPath, [path.join(root, 'scripts/prepare-worker-settings.mjs'), 'synthetic-env', 'synthetic-worker', 'synthetic-timer', target], { cwd: root, encoding: 'utf8' })
  return { root, temporary, run, git }
}

test('private settings CLI writes only a new ignored file and never prints test credentials', (t) => {
  const f = fixture(t)
  const target = 'output/worker-private/settings.json'
  const result = f.run(target)
  assert.equal(result.status, 0)
  const settings = JSON.parse(readFileSync(path.join(f.root, target), 'utf8'))
  assert.equal(settings.environmentVariables.COMMUNITY_WORKER_ENABLED, '0')
  assert.equal(settings.trigger.enabled, false)
  assert.equal(result.stdout.includes(settings.environmentVariables.COMMUNITY_WORKER_SECRET), false)
  assert.equal(f.git('status', '--porcelain', '--', target), '')
  assert.notEqual(f.run(target).status, 0)
})

test('private settings CLI refuses a directory junction instead of writing outside the ignored root', (t) => {
  const f = fixture(t)
  const elsewhere = path.join(f.temporary, 'other-project')
  mkdirSync(elsewhere)
  mkdirSync(path.join(f.root, 'output'), { recursive: true })
  symlinkSync(elsewhere, path.join(f.root, 'output/worker-private'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = f.run('output/worker-private/settings.json')
  assert.notEqual(result.status, 0)
  assert.equal(existsSync(path.join(elsewhere, 'settings.json')), false)
})

test('private settings CLI refuses nested links and a linked output ancestor', (t) => {
  for (const level of ['output', 'nested']) {
    const f = fixture(t)
    const elsewhere = path.join(f.temporary, 'other-project')
    mkdirSync(elsewhere)
    const link = level === 'output' ? path.join(f.root, 'output') : path.join(f.root, 'output/worker-private/nested')
    mkdirSync(path.dirname(link), { recursive: true })
    symlinkSync(elsewhere, link, process.platform === 'win32' ? 'junction' : 'dir')
    const target = level === 'output' ? 'output/worker-private/settings.json' : 'output/worker-private/nested/settings.json'
    assert.notEqual(f.run(target).status, 0)
    assert.equal(existsSync(path.join(elsewhere, level === 'output' ? 'worker-private/settings.json' : 'settings.json')), false)
  }
})

test('private settings CLI refuses missing ignore policy and a tracked but locally deleted target', (t) => {
  const noIgnore = fixture(t, '')
  assert.notEqual(noIgnore.run('output/worker-private/settings.json').status, 0)
  const tracked = fixture(t)
  const target = 'output/worker-private/settings.json'
  mkdirSync(path.dirname(path.join(tracked.root, target)), { recursive: true })
  writeFileSync(path.join(tracked.root, target), 'synthetic-placeholder')
  tracked.git('add', '-f', '--', target)
  unlinkSync(path.join(tracked.root, target))
  assert.notEqual(tracked.run(target).status, 0)
  assert.equal(existsSync(path.join(tracked.root, target)), false)
})
