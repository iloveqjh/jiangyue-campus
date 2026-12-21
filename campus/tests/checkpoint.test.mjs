/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { checkpoint } from '../scripts/checkpoint.mjs'

const branch = 'contrib/checkpoint'
const remote = 'https://github.com/iloveqjh/jiangyue-campus.git'

function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'jy-git-test-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const bare = path.join(base, 'remote.git')
  const root = path.join(base, 'clone')
  const execute = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(base, 'no-global') },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const git = (...args) => execute(root, ...args)
  // Only emulate get-url. All Git transfers actually run, exclusively between local temp repositories.
  const run = (...args) => args[0] === 'remote' && args[1] === 'get-url' ? remote : git(...args)
  const local = () => git('rev-parse', 'HEAD').trim()
  const stored = () => execute(bare, 'rev-parse', `refs/heads/${branch}`).trim()
  const stage = (name, text) => {
    writeFileSync(path.join(root, name), text)
    git('add', '--', name)
  }
  execute(base, 'init', '--bare', '-b', branch, bare)
  execute(base, 'init', '-b', branch, root)
  git('config', 'user.name', 'Campus Test')
  git('config', 'user.email', 'offline@example.invalid')
  git('remote', 'add', 'origin', bare)
  stage('test.txt', 'baseline\n')
  git('commit', '-m', 'initial')
  git('push', '-u', 'origin', branch)
  return { git, run, local, stored, stage }
}

test('单次归档必须精确匹配暂存路径，保留未暂存工作，回读远端提交并能用 git revert 撤销', (t) => {
  const { git, run, local, stored, stage } = fixture(t)
  const initial = local()
  stage('新 文件.md', 'new file\n')
  stage('test.txt', 'pending\n')
  assert.throws(() => checkpoint(['wrong', '新 文件.md'], run), /暂存清单/)
  assert.equal(local(), initial)
  git('restore', '--staged', 'test.txt')
  assert.deepEqual(checkpoint(['--check', '新 文件.md'], run), { staged: ['新 文件.md'], published: false })
  assert.equal(stored(), initial)
  const result = checkpoint(['add tracked document', '新 文件.md'], run)
  assert.notEqual(local(), initial)
  assert.equal(result.head, stored())
  assert.equal(local(), stored())
  assert.equal(git('diff', '--name-only').trim(), 'test.txt')
  git('revert', '--no-commit', local())
  checkpoint(['restore document', '新 文件.md'], run)
  assert.equal(local(), stored())
  assert.equal(git('diff', '--name-only', initial, local()), '')
})

test('传输中断保留本机提交，补传同一提交，已同步重试不产生额外版本', (t) => {
  const { run, local, stored, stage } = fixture(t)
  const initial = local()
  stage('test.txt', 'committed\n')
  assert.throws(() => checkpoint(['one', 'test.txt'], (...args) => {
    if (args[0] === 'push')
      throw new Error('offline')
    return run(...args)
  }), /尚未核实/)
  const saved = local()
  assert.notEqual(saved, initial)
  assert.equal(stored(), initial)
  assert.throws(() => checkpoint(['--sync', initial], run), /当前 HEAD/)
  for (let i = 0; i < 2; i++) {
    assert.equal(checkpoint(['--sync', saved], run).head, saved)
    assert.equal(stored(), saved)
    assert.equal(local(), saved)
  }
})

test('错误分支、非指定远端、名单和密钥都不提交，不显示疑似密钥', (t) => {
  const { git, run, local, stored, stage } = fixture(t)
  const initial = local()
  const sample = `sk-${'x'.repeat(32)}`
  stage('roster.json', '[]\n')
  assert.throws(() => checkpoint(['test', 'roster.json'], run), /私有数据/)
  git('restore', '--staged', 'roster.json')
  stage('test.txt', `${sample}\n`)
  assert.throws(() => checkpoint(['test', 'test.txt'], run), error => error.message.includes('疑似') && !error.message.includes(sample))
  assert.throws(() => checkpoint(['test', 'test.txt'], git), /origin/)
  git('switch', '-c', 'main')
  assert.throws(() => checkpoint(['test', 'test.txt'], run), /集成分支/)
  assert.equal(stored(), initial)
  assert.equal(local(), initial)
})

test('远端分叉不覆盖，回读失败不误报成功', (t) => {
  const { local, run, stored, stage } = fixture(t)
  const initial = local()
  stage('test.txt', 'v2\n')
  let pushes = 0
  let diverged = true
  const simulate = (...args) => {
    if (args[0] === 'ls-remote')
      return diverged ? 'a'.repeat(40) : initial
    if (args[0] === 'push')
      pushes++
    return run(...args)
  }
  assert.throws(() => checkpoint(['test', 'test.txt'], simulate), /尚未核实/)
  assert.equal(pushes, 0)
  assert.equal(stored(), initial)
  diverged = false
  assert.throws(() => checkpoint(['--sync', local()], simulate), /尚未核实/)
  assert.equal(pushes, 1)
  assert.equal(checkpoint(['--sync', local()], run).head, stored())
})
