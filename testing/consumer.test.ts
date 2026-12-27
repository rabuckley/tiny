import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

test('the README compiles and runs against the built package', () => {
  const root = import.meta.dirname
  const tsc = join(root, 'node_modules/typescript/bin/tsc')
  const project = mkdtempSync(join(root, '.consumer-'))
  const run = (...args: string[]) => {
    try {
      return execFileSync(process.execPath, args, { cwd: project, encoding: 'utf8' })
    } catch (error) {
      // TypeScript sends diagnostics to stdout, which execFileSync omits from the message.
      throw new Error((error as { stdout: string }).stdout, { cause: error })
    }
  }
  try {
    copyFileSync(join(root, 'package.json'), join(project, 'package.json'))
    run(tsc, '-p', join(root, 'tsconfig.build.json'), '--outDir', join(project, 'dist'))
    const readme = readFileSync(join(root, 'README.md'), 'utf8').replaceAll('\r\n', '\n')
    const snippets = [...readme.matchAll(/```ts\n([\s\S]*?)```/gu)]
    expect(snippets.length).toBeGreaterThan(0)
    writeFileSync(join(project, 'example.ts'), snippets.map((match) => match[1]).join('\n'))
    run(
      tsc,
      '--ignoreConfig',
      '--strict',
      '--target',
      'es2023',
      '--module',
      'nodenext',
      '--types',
      'node',
      '--noEmit',
      'example.ts',
    )
    run('example.ts')
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
}, 30_000)
