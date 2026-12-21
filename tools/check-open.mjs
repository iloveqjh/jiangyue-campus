// A source-only check for either a Git clone or a GitHub ZIP. No credentials or network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(join(root, file), 'utf8')
const json = file => JSON.parse(read(file))
const project = json('project.json')
const snapshot = project.verification_snapshot
const pages = json('campus/src/pages.json')
const manifest = json('campus/src/manifest.json')
const pkg = json('campus/package.json')
const cases = json('tools/acceptance.json')
const all = [...pages.pages, ...pages.subPackages.flatMap(group => group.pages)]
const env = read('campus/.env.example')
assert.equal(manifest.appid, '')
assert.equal(manifest['mp-weixin'].appid, '')
assert.equal(pkg.version, project.version)
assert.equal(manifest.versionName, project.version)
assert.equal(json('campus/src/data/activity-availability-public.json'), null)
assert.match(env, /^VITE_COMMUNITY_BACKEND=local$/m)
assert.match(env, /^VITE_CLOUDBASE_ENV_ID=$/m)
assert.match(env, /^VITE_CAMPUS_ASSISTANT_MODEL=0$/m)
assert.doesNotMatch(read('campus/src/data/campus-services.ts'), /\bphone:\s*['"]\d/)
assert.doesNotMatch(read('campus/src/data/timetable.ts'), /timetable-real-/)
assert.equal(snapshot.routes, all.length)
assert.equal(snapshot.tabs, pages.tabBar.list.length)
assert.equal(snapshot.groups, cases.length)
assert.equal(snapshot.h5_checks, all.length * snapshot.h5_themes.length * snapshot.h5_profiles.length * snapshot.h5_viewport_widths.length)
const coordinates = JSON.parse(read('AI_CONTEXT.md').match(/```json\s+([\s\S]*?)```/)[1])
assert.equal(coordinates.full_application_included, true)
assert.equal(coordinates.product_lead, project.product_lead)
assert.equal(coordinates.public_license, project.license)
assert.equal(coordinates.routes, project.entry_points.routes)
assert.equal(coordinates.known_issues, project.entry_points.issues)
assert.equal(coordinates.issue_index, project.entry_points.issue_index)
assert.ok(read('README.md').includes('](AI_CONTEXT.md)'))
assert.equal(json('campus/scripts/data/assistant-demo.json').sources.length, 5)

const docs = readdirSync(root).filter(name => name.endsWith('.md'))
for (const folder of ['docs', 'tools/academic', 'campus/cloudfunctions/communityApi/lib/media', 'campus/cloudfunctions/communityApi/lib/subscriptions']) {
  for (const name of readdirSync(join(root, folder))) if (name.endsWith('.md')) docs.push(folder + '/' + name)
}
let linkCount = 0
function target(file, href) {
  if (/^(?:https?:|mailto:)/i.test(href)) return
  const [name, id] = href.split('#')
  const path = name ? posix.join(posix.dirname(file), decodeURIComponent(name)) : file
  assert.ok(path && !path.startsWith('..') && !posix.isAbsolute(path), file + ' references an external directory')
  const full = join(root, path)
  assert.ok(existsSync(full), file + ' → missing ' + href)
  if (id) {
    assert.ok(statSync(full).isFile(), 'Expected a file ' + path)
    assert.ok(read(path).includes('id="' + id + '"'), file + ' → missing anchor ' + href)
  }
  linkCount++
}
for (const file of docs) {
  const text = read(file).replace(/```[\s\S]*?```/g, '')
  for (const link of text.matchAll(/\]\(([^)\s]+)\)|<img\b[^>]*?\bsrc="([^"]+)"/g)) target(file, link[1] || link[2])
}
for (const item of Object.values(project.entry_points)) target('project.json', item)
for (const item of read('docs/ACCEPTANCE.html').matchAll(/href="([^"]+)"/g)) target('docs/ACCEPTANCE.html', item[1])
for (const item of read('llms.txt').matchAll(/\/(?:main)\/([^\s)]+)/g)) target('llms.txt', item[1])
const report = read('docs/REVIEW.md')
const ids = [...report.matchAll(/^\| (JY-\d+) (?:·|\|)/gm)].map(m => m[1])
assert.ok(ids.length > 0 && new Set(ids).size === ids.length)
const issues = json(project.entry_points.issue_index)
assert.deepEqual(issues.map(t => t.id), ids)
const review = project.review_snapshot
assert.equal(issues.filter(t => t.open).length, review.open_or_awaiting_evidence)
assert.equal(issues.filter(t => !t.open).length, review.resolved)
const replay = review.local_answer_diagnostic
assert.equal(replay.observations, replay.matched_controls + replay.needs_review)
for (const id of replay.issue_ids) assert.ok(ids.includes(id), 'Unknown replay issue ' + id)
for (const file of docs) {
  for (const match of read(file).matchAll(/\bJY-\d+\b/g)) assert.ok(ids.includes(match[0]), file + ' → missing issue ' + match[0])
}
execFileSync(process.execPath, ['tools/project-map.mjs', '--check'], { cwd: root, stdio: 'inherit' })
console.log('Verified', docs.length, 'documents,', linkCount, 'local references,', ids.length, 'review records and public defaults.')
