/**
 * pnpm fuzz [--seconds 45] [--workers 6]
 * pnpm fuzz --property 'agrees with the model' --seed 123 [--path 4:0:1]    replay a failure
 */
import { availableParallelism } from 'node:os'
import { parseArgs } from 'node:util'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { properties, tally } from '../test/properties.ts'

const RUNS = 2_000

type Work = { deadline: number; firstSeed: number }

type Message =
  | { done: true; cases: number; tally: typeof tally }
  | { done: false; property: string; seed: number; report: string }

if (isMainThread) await main()
else await work(workerData as Work)

function send(message: Message) {
  parentPort!.postMessage(message)
}

async function work({ deadline, firstSeed }: Work) {
  let cases = 0
  for (let seed = firstSeed; ; seed++)
    for (const property of properties) {
      if (Date.now() >= deadline) {
        send({ done: true, cases, tally })
        return
      }
      try {
        await property.assert({ seed, numRuns: RUNS })
        cases += RUNS
      } catch (error) {
        send({ done: false, property: property.name, seed, report: describe(error) })
        return
      }
    }
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.cause === undefined
    ? (error.stack ?? error.message)
    : `${error.message}\nCaused by: ${describe(error.cause)}`
}

function failed(report: string) {
  console.error(report)
  process.exitCode = 1
}

async function main() {
  const { values } = parseArgs({
    options: {
      seconds: { type: 'string', default: '45' },
      workers: { type: 'string', default: '6' },
      property: { type: 'string' },
      seed: { type: 'string' },
      path: { type: 'string' },
    },
  })

  if (values.property !== undefined) {
    const property = properties.find((p) => p.name === values.property)
    if (!property || values.seed === undefined)
      throw new Error(
        `Give --seed and one of these to --property:\n${properties.map((p) => p.name).join('\n')}`,
      )
    await property.assert({
      seed: Number(values.seed),
      numRuns: RUNS,
      ...(values.path !== undefined && { path: values.path }),
    })
    console.log('passed')
    return
  }

  const seconds = Number(values.seconds)
  const workers = Math.min(Number(values.workers), 6, availableParallelism())
  if (!(seconds > 0) || !(workers >= 1))
    throw new Error('--seconds and --workers must be positive numbers')

  const deadline = Date.now() + seconds * 1000
  // Seeds are 32-bit. Starting the workers a million apart keeps their ranges disjoint.
  const base = Math.floor(Math.random() * 2 ** 30)
  console.log(
    `${properties.length} properties, ${workers} workers, ${seconds} s, first seeds ${base} + n * 1000000`,
  )

  const totals: typeof tally = new Map()
  let cases = 0
  await Promise.all(
    Array.from(
      { length: workers },
      (_, n) =>
        new Promise<void>((resolve) => {
          let finished = false
          new Worker(new URL(import.meta.url), {
            workerData: { deadline, firstSeed: base + n * 1_000_000 } satisfies Work,
          })
            .on('message', (message: Message) => {
              finished = true
              if (!message.done) {
                failed(
                  `\nFAILED: ${message.property}\n${message.report}\nReplay: pnpm fuzz --property '${message.property}' --seed ${message.seed}`,
                )
                return
              }
              cases += message.cases
              for (const [name, { accepted, rejected }] of message.tally) {
                const total = totals.get(name) ?? { accepted: 0, rejected: 0 }
                totals.set(name, {
                  accepted: total.accepted + accepted,
                  rejected: total.rejected + rejected,
                })
              }
            })
            .on('error', (error) => {
              failed(`\nWorker ${n} crashed: ${describe(error)}`)
            })
            .on('exit', () => {
              if (!finished) failed(`\nWorker ${n} stopped without a result`)
              resolve()
            })
        }),
    ),
  )

  console.log(`${cases.toLocaleString('en')} cases passed`)
  console.table(Object.fromEntries(totals))
  if (cases === 0) process.exitCode = 1
}
