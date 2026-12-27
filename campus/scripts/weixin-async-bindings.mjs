import { Linter } from 'eslint'

// WeChat can lower block-scoped variables to function scope in async code.
// An unrelated menu branch can then hide the store or flag read by another.
const linter = new Linter()
const noLiftedShadow = {
  create(context) {
    return {
      'Program:exit': function () {
        for (const scope of context.sourceCode.scopeManager.scopes) {
          const fn = scope.variableScope
          if (scope === fn || !fn.block.async)
            continue
          for (const binding of scope.variables) {
            if (!binding.defs.some(def => def.type === 'Variable' || def.type === 'FunctionName'))
              continue
            if (fn.set.has(binding.name) || fn.through.some(ref => ref.identifier.name === binding.name)) {
              context.report({
                node: binding.identifiers[0],
                message: 'Async lowering may shadow {{name}}',
                data: { name: binding.name },
              })
            }
          }
        }
      },
    }
  },
}

export function asyncBindingIssues(code) {
  if (!/\basync\b/.test(code))
    return []
  const issues = linter.verify(code, {
    languageOptions: { sourceType: 'commonjs' },
    plugins: { weixin: { rules: { 'no-lifted-shadow': noLiftedShadow } } },
    rules: { 'weixin/no-lifted-shadow': 'error' },
  }, { allowInlineConfig: false })
  return issues.map(issue => `${issue.line}:${issue.column} ${issue.message}`)
}
