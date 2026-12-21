import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) {
    const candidate = new URL(`${specifier}.ts`, context.parentURL)
    if (existsSync(candidate))
      return nextResolve(candidate.href, context)
  }
  return nextResolve(specifier, context)
}

export function load(url, context, nextLoad) {
  if (!url.endsWith('.ts'))
    return nextLoad(url, context)
  const source = readFileSync(fileURLToPath(url), 'utf8')
  const { outputText, diagnostics } = ts.transpileModule(source, {
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  const errors = diagnostics?.filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
  if (errors?.length)
    throw new SyntaxError(`${fileURLToPath(url)}: ${errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n')}`)
  return { format: 'module', source: outputText, shortCircuit: true }
}
