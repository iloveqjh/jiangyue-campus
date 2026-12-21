// Fits the on-device classifier from original synthetic text. No network or third-party packages.
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { buildIntentIndex, intentRanker } from '../cloudfunctions/communityApi/lib/product-intent-vector.mjs'

const corpusUrl = new URL('./data/product-intent-synthetic.json', import.meta.url)
const outputUrl = new URL('../cloudfunctions/communityApi/lib/product-intent-model.json', import.meta.url)
const raw = await readFile(corpusUrl)
const corpus = JSON.parse(raw)
const guide = JSON.parse(await readFile(new URL('../cloudfunctions/communityApi/lib/campus-product-guide.json', import.meta.url)))
// Handbook articles can ship before independent training and calibration examples exist.
const labels = guide.topics.filter(topic => Object.hasOwn(corpus.train, topic.id)).map(topic => topic.id)
const split = rows => Object.entries(rows).flatMap(([id, texts]) => texts.map(text => ({ id, text })))
const train = split(corpus.train)
const development = split(corpus.development)
const seen = new Set()
for (const rows of [corpus.train, corpus.development]) {
  if (Object.keys(rows).length !== labels.length + 1 || ![...labels, 'outside'].every(id => rows[id]?.length))
    throw new Error('Each split needs the same trained handbook topics and outside cases.')
  for (const { text } of split(rows)) {
    if (seen.has(text))
      throw new Error(`Duplicate question: ${text}`)
    seen.add(text)
  }
}
// Keep the handbook order as a stable tie-breaker and leave calibration text out of the package.
const model = {
  schema: 2,
  corpusSha256: createHash('sha256').update(raw).digest('hex'),
  training: Object.fromEntries([...labels, 'outside'].map(id => [id, corpus.train[id]])),
}
const index = buildIntentIndex(model.training)
const rank = intentRanker(model, index)
const ranked = development.map(({ id, text }) => ({ expected: id, ...rank(text) }))
let threshold
// Maximize supported coverage under zero incorrect accepted predictions on this development set.
// Ties favor better separation and then the higher absolute score.
for (let s = 15; s <= 80; s++) {
  for (let m = 3; m <= 45; m++) {
    const score = s / 100
    const margin = m / 100
    const accepted = ranked.filter(item => item.id !== 'outside' && item.score >= score && item.margin >= margin)
    if (!accepted.length || accepted.some(item => item.id !== item.expected))
      continue
    if (!threshold || accepted.length > threshold.correct || (accepted.length === threshold.correct
      && (margin > threshold.margin || (margin === threshold.margin && score > threshold.score)))) {
      threshold = { score, margin, correct: accepted.length }
    }
  }
}
if (!threshold)
  throw new Error('No usable thresholds on development data.')
model.minimumScore = threshold.score
model.minimumMargin = threshold.margin
const serialized = `${JSON.stringify(model, null, 2)}\n`
if (process.argv.includes('--check')) {
  if (serialized !== await readFile(outputUrl, 'utf8'))
    throw new Error('Re-run training to update the signed-in model parameters.')
}
else {
  await writeFile(outputUrl, serialized)
}
const developmentOutside = corpus.development.outside.length
console.log(JSON.stringify({
  source: corpus.origin,
  train: train.length,
  development: development.length,
  developmentPositive: development.length - developmentOutside,
  developmentOutside,
  correctAccepted: threshold.correct,
  wrongAccepted: 0,
  abstained: development.length - threshold.correct,
  minimumScore: threshold.score,
  minimumMargin: threshold.margin,
  features: index.vocabulary.size,
  jsonFileBytes: Buffer.byteLength(serialized),
  compactParameterBytes: Buffer.byteLength(JSON.stringify(model)),
}, null, 2))
