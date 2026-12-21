import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const uniRequire = createRequire(require.resolve('@dcloudio/vite-plugin-uni'))
const expressRequire = createRequire(uniRequire.resolve('express'))
const cliRequire = createRequire(require.resolve('@dcloudio/uni-cli-shared'))

async function removeFixture(directory, prefix) {
  const target = resolve(directory)
  assert.equal(dirname(target), resolve(tmpdir()))
  assert.ok(basename(target).startsWith(prefix))
  await rm(target, { recursive: true, force: true })
}

test('uni development middleware keeps routes, forms and cookies compatible and rejects unsafe input', async () => {
  const express = uniRequire('express')
  assert.equal(expressRequire('./package.json').version, '4.22.3')
  const directory = await mkdtemp(join(tmpdir(), 'campus-express-regression-'))
  const publicDirectory = join(directory, 'public')
  await mkdir(publicDirectory)
  const app = express()
  app.use(express.urlencoded({ extended: true, parameterLimit: 8, limit: '1kb' }))
  app.get('/campus/:faculty-:year', (request, response) => response.json(request.params))
  app.post('/form', (request, response) => response.json(request.body))
  app.get('/cookie', (_request, response) => {
    response.cookie('campus', 'synthetic', { httpOnly: true, sameSite: 'strict' }).send('ok')
  })
  await writeFile(join(publicDirectory, 'public.txt'), 'synthetic campus resource')
  await writeFile(join(publicDirectory, '.env'), 'synthetic hidden resource')
  await writeFile(join(directory, 'private.txt'), 'synthetic private resource')
  app.use('/static', express.static(publicDirectory, { dotfiles: 'deny' }))
  app.use((error, _request, response, _next) => response.status(error.status || 500).json({ failed: true }))
  const server = app.listen(0, '127.0.0.1')
  try {
    await new Promise((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    const base = `http://127.0.0.1:${server.address().port}`
    const get = path => fetch(`${base}${path}`, { signal: AbortSignal.timeout(5000) })
    const post = body => fetch(`${base}/form`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(5000),
    })
    assert.deepEqual(await (await get('/campus/software-2026')).json(), { faculty: 'software', year: '2026' })
    assert.deepEqual(await (await post('course[name]=Vue&days[0]=Monday')).json(), { course: { name: 'Vue' }, days: ['Monday'] })
    assert.equal((await post(Array.from({ length: 9 }, (_, index) => `field${index}=value`).join('&'))).status, 413)
    assert.equal((await post(`course${'[nested]'.repeat(40)}=value`)).status, 400)
    const hostile = await (await post('__proto__[sentinel]=unsafe&constructor[prototype][sentinel]=unsafe')).json()
    assert.equal(Object.hasOwn(hostile, '__proto__'), false)
    assert.equal(Object.prototype.sentinel, undefined)
    assert.match((await get('/cookie')).headers.get('set-cookie'), /campus=synthetic; Path=\/; HttpOnly; SameSite=Strict/)
    assert.equal(await (await get('/static/public.txt')).text(), 'synthetic campus resource')
    assert.ok([403, 404].includes((await get('/static/.env')).status))
    const traversal = await get('/static/%2e%2e%2fprivate.txt')
    assert.ok([403, 404].includes(traversal.status))
    assert.doesNotMatch(await traversal.text(), /synthetic private resource/)
  }
  finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    await removeFixture(directory, 'campus-express-regression-')
  }
})

test('patched Babel keeps the uni TypeScript transform and semver compatibility checks working', () => {
  const babel = uniRequire('@babel/core')
  const babelRequire = createRequire(uniRequire.resolve('@babel/core'))
  assert.equal(babel.version, '7.29.7')
  const output = babel.transformSync('const campus: number = student?.campus ?? 0', {
    babelrc: false,
    configFile: false,
    filename: 'synthetic.ts',
    plugins: [uniRequire.resolve('@babel/plugin-transform-typescript')],
  })
  assert.match(output.code, /student\?\.campus \?\? 0/)
  assert.doesNotMatch(output.code, /: number/)
  const semver = babelRequire('semver')
  assert.equal(babelRequire('semver/package.json').version, '7.8.5')
  assert.equal(semver.satisfies('3.4.21', '^3.2.0'), true)
  assert.equal(semver.satisfies('3.4.21-beta.1', '^3.2.0'), false)
  assert.equal(semver.satisfies('3.4.21-beta.1', '^3.2.0', { includePrerelease: true }), true)
  assert.equal(semver.coerce('Vue 3.4.21').version, '3.4.21')
  assert.equal(semver.lt('5.4.21', '6.4.4'), true)
})

test('uni selectors and Markdown formulas keep their parser APIs and refuse unsafe formula links', () => {
  const parser = cliRequire('postcss-selector-parser')
  const selector = '.campus:is(.active, [data-name="图书馆"]) > view::before'
  const classes = []
  assert.equal(parser((root) => {
    root.walkClasses(node => classes.push(node.value))
  }).processSync(selector), selector)
  assert.deepEqual(classes, ['campus', 'active'])
  const helperRequire = createRequire(import.meta.resolve('@uni-helper/eslint-config'))
  const antfuRequire = createRequire(helperRequire.resolve('@antfu/eslint-config'))
  const markdownRequire = createRequire(antfuRequire.resolve('@eslint/markdown'))
  const mathRequire = createRequire(markdownRequire.resolve('micromark-extension-math'))
  const katex = mathRequire('katex')
  assert.equal(katex.version, '0.18.2')
  assert.match(katex.renderToString('\\frac{1}{2}', { trust: false }), /katex-mathml/)
  assert.doesNotMatch(katex.renderToString('\\href{javascript:alert(1)}{campus}', { trust: false, strict: 'ignore' }), /href="javascript:/)
})

test('the uni Jimp pipeline preserves JPEG dimensions and bounded decoding rejects malformed input', async () => {
  const Jimp = cliRequire('jimp')
  const jimpRequire = createRequire(cliRequire.resolve('jimp'))
  const typesRequire = createRequire(jimpRequire.resolve('@jimp/types'))
  const jpeg = createRequire(typesRequire.resolve('@jimp/jpeg'))('jpeg-js')
  const image = await new Promise((resolve, reject) => {
    // eslint-disable-next-line no-new
    new Jimp(8, 8, 0x203040FF, (error, value) => error ? reject(error) : resolve(value))
  })
  const encoded = await image.getBufferAsync(Jimp.MIME_JPEG)
  const decoded = await Jimp.read(encoded)
  assert.equal(decoded.bitmap.width, 8)
  assert.equal(decoded.bitmap.height, 8)
  assert.equal(decoded.bitmap.data.length, 8 * 8 * 4)
  assert.throws(() => jpeg.decode(encoded, { maxResolutionInMP: 0.00001 }), /maxResolutionInMP|resolution/i)
  assert.throws(() => jpeg.decode(Buffer.from([0xFF, 0xD8, 0xFF, 0xD9])))
})

test('uni ZIP tooling extracts ordinary files and rejects corrupt sizes and destination symlinks', async () => {
  const AdmZip = cliRequire('adm-zip')
  const archive = new AdmZip()
  archive.addFile('nested/course.txt', Buffer.from('synthetic campus material'))
  const bytes = archive.toBuffer()
  const parsed = new AdmZip(bytes)
  assert.equal(parsed.getEntry('nested/course.txt').getData().toString(), 'synthetic campus material')
  const corrupt = Buffer.from(bytes)
  const central = corrupt.indexOf(Buffer.from([0x50, 0x4B, 0x01, 0x02]))
  assert.ok(central >= 0)
  // Only a tiny fixture is decompressed; the forged size is one byte.
  corrupt.writeUInt32LE(1, central + 24)
  const badEntry = new AdmZip(corrupt).getEntry('nested/course.txt')
  assert.throws(() => badEntry.getData())
  await assert.rejects(new Promise((resolve, reject) => {
    badEntry.getDataAsync((data, error) => error ? reject(error) : resolve(data))
  }))
  const directory = await mkdtemp(join(tmpdir(), 'campus-zip-regression-'))
  try {
    const destination = join(directory, 'destination')
    const outside = join(directory, 'outside')
    await mkdir(destination)
    await mkdir(outside)
    parsed.extractAllTo(destination, true)
    assert.equal(await readFile(join(destination, 'nested/course.txt'), 'utf8'), 'synthetic campus material')
    await writeFile(join(outside, 'course.txt'), 'protected synthetic file')
    await symlink(outside, join(destination, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir')
    const hostile = new AdmZip()
    hostile.addFile('redirect/course.txt', Buffer.from('must not overwrite'))
    assert.throws(() => hostile.extractAllTo(destination, true))
    assert.equal(await readFile(join(outside, 'course.txt'), 'utf8'), 'protected synthetic file')
  }
  finally {
    // Both the junction and its destination belong to this temporary fixture.
    await removeFixture(directory, 'campus-zip-regression-')
  }
})
