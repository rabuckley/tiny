import { spawnSync } from 'node:child_process'
import { availableParallelism } from 'node:os'

const spawn = (args: readonly string[], cwd: string, processors?: readonly number[]) => {
  const options = { cwd, encoding: 'utf8' } as const
  if (processors && process.platform === 'win32') {
    const mask = processors
      .reduce((bits, processor) => bits | (1n << BigInt(processor)), 0n)
      .toString(16)
    const command = [process.execPath, ...args]
      .map((arg) => `"${arg.replaceAll('"', '\\"')}"`)
      .join(' ')
    return spawnSync(
      'cmd',
      ['/d', '/s', '/c', `"start "" /b /wait /affinity ${mask} ${command}"`],
      {
        ...options,
        windowsVerbatimArguments: true,
      },
    )
  }
  return processors
    ? spawnSync('taskset', ['-c', processors.join(','), process.execPath, ...args], options)
    : spawnSync(process.execPath, args, options)
}

/** Hybrid CPUs run a process on a fast or a slow core by chance, which skews comparisons. */
export const fastProcessors = (cwd: string): number[] | undefined => {
  // One Windows affinity mask covers at most 64 processors.
  if (!['win32', 'linux'].includes(process.platform) || availableParallelism() > 64) return
  const times = Array.from({ length: availableParallelism() }, (_, processor) => {
    const { status, stdout } = spawn(['bench/calibrate.ts'], cwd, [processor])
    return status === 0 ? Number(stdout) : NaN
  })
  if (times.some((time) => Number.isNaN(time))) return
  const best = Math.min(...times)
  return times.flatMap((time, processor) => (time < 1.15 * best ? [processor] : []))
}

export const node = (
  args: readonly string[],
  cwd: string,
  processors?: readonly number[],
): string => {
  const { status, stdout, stderr, error } = spawn(args, cwd, processors)
  // Windows' `start` loses the exit code, but every script run here prints a result if it succeeds.
  if (status !== 0 || !stdout) throw error ?? new Error(`node ${args.join(' ')} failed:\n${stderr}`)
  return stdout
}
