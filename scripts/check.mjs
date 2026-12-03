import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DIRS = ['lib', 'lib/features', 'lib/view']

for (const dir of DIRS) {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (!name.endsWith('.js')) continue
    execFileSync(process.execPath, ['--check', join(ROOT, dir, name)], { stdio: 'inherit' })
  }
}
