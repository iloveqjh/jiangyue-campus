/* eslint-disable test/no-import-node-test */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { externalStudentDirectory } from '../scripts/student-directory.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'campus-directory-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('独立克隆允许同一临时目录下的独立数据文件夹，拒绝仓库本身、子目录和上级目录', async (t) => {
  const base = await setup(t)
  const repo = join(base, 'clone', 'campus')
  const repoData = join(repo, 'output')
  const privateData = join(base, 'clone', 'campus-private')
  await mkdir(repoData, { recursive: true })
  await mkdir(privateData)
  assert.equal(await externalStudentDirectory(privateData, repo), await realpath(privateData))
  for (const dir of [repo, repoData, base])
    await assert.rejects(externalStudentDirectory(dir, repo), { code: 'EXTERNAL_DIRECTORY_REQUIRED' })
})

test('公开版保护整个仓库，不能将资料写进同级工具目录或指向它的链接', async (t) => {
  const base = await setup(t)
  const workspace = join(base, '工作区')
  const repo = join(workspace, 'campus')
  const sibling = join(workspace, 'tools')
  const alias = join(base, 'alias')
  await mkdir(repo, { recursive: true })
  await mkdir(sibling)
  await symlink(sibling, alias, 'junction')
  for (const dir of [workspace, repo, sibling, alias])
    await assert.rejects(externalStudentDirectory(dir, workspace), { code: 'EXTERNAL_DIRECTORY_REQUIRED' })
})
