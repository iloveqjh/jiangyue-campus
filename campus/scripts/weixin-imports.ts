import type { Rule } from 'eslint'
import { Linter } from 'eslint'

const linter = new Linter()

// Uni generates long import aliases, repeated hundreds of times in a page.
// Only shorten top-level CommonJS imports used solely for member access.
// Each replacement is unused anywhere in the file, including nested scopes:
// lifting a block variable during WeChat's async lowering cannot capture it.
export function compactWeixinImports(code: string) {
  if (!/\w{4,}=require\(/.test(code))
    return code

  const used = new Set<string>()
  const imports = new WeakSet<object>()
  const members = new WeakSet<object>()
  const edits: Array<{ start: number, end: number, name: string }> = []
  const collect: Rule.RuleModule = {
    create(context) {
      return {
        Identifier(node) {
          used.add(node.name)
          const parent = node.parent
          if (parent.type === 'MemberExpression' && parent.object === node)
            members.add(node)
          if (parent.type === 'VariableDeclarator' && parent.id === node && parent.init?.type === 'CallExpression'
            && parent.init.callee.type === 'Identifier' && parent.init.callee.name === 'require') {
            imports.add(node)
          }
        },
        'Program:exit': function () {
          if (used.has('eval'))
            return
          const scope = context.sourceCode.scopeManager.scopes.find(s => s.type === 'function' && s.block.type === 'Program')
          let next = 0
          for (const variable of scope?.variables ?? []) {
            const [id] = variable.identifiers
            if (!id || variable.identifiers.length !== 1 || !imports.has(id) || variable.name.length < 4)
              continue
            const refs = variable.references.map(r => r.identifier).filter(node => node !== id)
            if (!refs.length || !refs.every(node => members.has(node)))
              continue
            let name: string
            do {
              name = `$${(next++).toString(36)}`
            } while (used.has(name))
            for (const node of [id, ...refs]) {
              const [start, end] = node.range!
              edits.push({ start, end, name })
            }
          }
        },
      }
    },
  }
  const errors = linter.verify(code, {
    languageOptions: { sourceType: 'commonjs' },
    plugins: { imports: { rules: { collect } } },
    rules: { 'imports/collect': 'error' },
  }, { allowInlineConfig: false })
  if (errors.length)
    throw new Error(errors[0]!.message)

  let out = ''
  let last = 0
  for (const { start, end, name } of edits.sort((a, b) => a.start - b.start)) {
    out += code.slice(last, start) + name
    last = end
  }
  return out + code.slice(last)
}
