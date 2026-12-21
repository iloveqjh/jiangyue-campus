/* eslint-disable test/no-import-node-test -- Uses the project's Node test runner. */
import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { wotStyles } from '../scripts/wot-styles.ts'

const transform = wotStyles().transform
const components = fileURLToPath(new URL('../node_modules/@wot-ui/ui/components/', import.meta.url))

test('JY-09 Wot styles keep component markup and nested Sass dependencies in the watch list', async () => {
  for (const name of ['wd-icon', 'wd-overlay', 'wd-popup', 'wd-transition']) {
    const folder = join(components, name)
    const id = join(folder, `${name}.vue`)
    const source = await readFile(id, 'utf8')
    const watched = new Set()
    const result = await transform.call({ addWatchFile: path => watched.add(path) }, source, id)
    assert.equal(typeof result, 'string', name)
    assert.equal(result.split('<style>')[0], source.split('<style lang="scss">')[0], name)
    assert.match(result, new RegExp(`\\.${name}\\b`))
    assert.doesNotMatch(result, /@charset|@use\s+['"]\.\/index\.scss/)
    const paths = await Promise.all([...watched].map(path => realpath(path)))
    assert.ok(paths.includes(await realpath(join(folder, 'index.scss'))))
    assert.ok(paths.length > 1, name)
  }
})

test('JY-09 ignores app styles, subrequests, and component styles with extra rules', async () => {
  const source = '<style lang="scss">@use "./index.scss";</style>'
  const id = join(components, 'example.vue')
  assert.equal(await transform(source, '/src/pages/example.vue'), undefined)
  assert.equal(await transform(source, `${id}?vue&type=style`), undefined)
  assert.equal(await transform(source.replace(';</style>', '; .local { color: red }</style>'), id), undefined)
})
