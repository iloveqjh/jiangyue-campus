// Shared by the training script and both runtimes. Feature distances use cosine similarity.
export function intentFeatures(text) {
  const features = new Map()
  const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
  for (const word of words) {
    const chars = Array.from(word)
    for (const width of [1, 2, 3]) {
      for (let i = 0; i + width <= chars.length; i++) {
        const gram = chars.slice(i, i + width).join('')
        features.set(gram, (features.get(gram) || 0) + 1)
      }
    }
  }
  return features
}

export function intentVector(features, vocabulary) {
  const vector = new Map()
  let norm = 0
  for (const [gram, count] of features) {
    const entry = vocabulary.get(gram)
    if (!entry)
      continue
    const weight = (1 + Math.log(count)) * entry.idf * (gram.length === 1 ? 0.45 : 1)
    vector.set(entry.id, weight)
    norm += weight * weight
  }
  if (norm) {
    const length = Math.sqrt(norm)
    for (const [id, weight] of vector) vector.set(id, weight / length)
  }
  return vector
}

function compact(vector, limit) {
  const axes = [...vector].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, limit)
  const length = Math.hypot(...axes.map(pair => pair[1])) || 1
  return axes.sort((a, b) => a[0] - b[0]).flatMap(([i, v]) => [i, Math.round(v / length * 10000)])
}

// Only bundled synthetic examples are indexed. Queries never enter the training data.
export function buildIntentIndex(training) {
  const frequency = new Map()
  const groups = Object.entries(training).map(([id, texts]) => [id, texts.map(intentFeatures)])
  let count = 0
  for (const [, examples] of groups) {
    count += examples.length
    for (const features of examples) {
      for (const gram of features.keys())
        frequency.set(gram, (frequency.get(gram) || 0) + 1)
    }
  }
  const terms = [...frequency].filter(([, n]) => n >= 2).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  const vocabulary = new Map(terms.map(([gram, n], id) => [gram, {
    id,
    idf: Math.round(100 * (1 + Math.log((1 + count) / (1 + n)))),
  }]))
  const classes = groups.map(([id, examples]) => {
    const center = new Map()
    const samples = examples.map((features) => {
      const vector = intentVector(features, vocabulary)
      for (const [axis, value] of vector)
        center.set(axis, (center.get(axis) || 0) + value)
      return compact(vector, 16)
    })
    return [id, compact(center, 140), samples]
  })
  return { vocabulary, classes }
}

// Avoid fitting the fallback index at startup or for a direct handbook match.
export function intentRanker(model, index) {
  return (question) => {
    index ??= buildIntentIndex(model.training)
    const { vocabulary, classes } = index
    const query = intentVector(intentFeatures(question), vocabulary)
    function score(weights) {
      let total = 0
      for (let i = 0; i < weights.length; i += 2)
        total += (query.get(weights[i]) || 0) * weights[i + 1] / 10000
      return total
    }
    // A centroid summarizes the topic. Its most similar training example preserves a specific operation.
    const ranking = classes.map(([id, center, examples]) => ({
      id,
      score: 0.6 * score(center) + 0.4 * Math.max(...examples.map(score)),
    }))
      .sort((a, b) => b.score - a.score)
    const best = ranking[0]
    return { id: best.id, score: best.score, margin: best.score - ranking[1].score }
  }
}
