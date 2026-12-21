import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

function contains(parent, child) {
  const location = relative(parent, child)
  return !isAbsolute(location) && location !== '..' && !location.startsWith(`..${sep}`)
}

// Exclude the entire public repository, including docs and sibling tools.
export async function externalStudentDirectory(input, source = fileURLToPath(new URL('../..', import.meta.url))) {
  const [workspace, directory] = await Promise.all([realpath(source), realpath(input)])
  if (contains(workspace, directory) || contains(directory, workspace))
    throw Object.assign(new Error('EXTERNAL_DIRECTORY_REQUIRED'), { code: 'EXTERNAL_DIRECTORY_REQUIRED' })
  return directory
}
