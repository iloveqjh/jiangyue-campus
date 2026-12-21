// Supplemental node:test reporter. Use the spec reporter in parallel to keep the original failures.
import { basename } from 'node:path'

export default async function* report(events) {
  const groups = new Map()
  let total = 0
  for await (const { type, data } of events) {
    if (type !== 'test:stderr' && type !== 'test:stdout') continue
    const file = basename(data.file || 'unknown')
    for (const match of data.message.matchAll(/\[Vue warn\]: (.*)/g)) {
      const kind = /^(onMounted|onBeforeUnmount|Failed to resolve component: [\w-]+|Extraneous non-props attributes)/.exec(match[1])?.[1] || 'other'
      if (!groups.has(file)) groups.set(file, { file, warnings: 0, counts: {} })
      const group = groups.get(file)
      group.counts[kind] = (group.counts[kind] || 0) + 1
      group.warnings++
      total++
    }
  }
  const files = Array.from(groups.values()).sort((a, b) => b.warnings - a.warnings || a.file.localeCompare(b.file))
  yield JSON.stringify({ total, files }, null, 2) + '\n'
}
