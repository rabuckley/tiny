import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { do_not_optimize, measure } from 'mitata'
import type { ChildResult, LibraryName } from './run.ts'
import { type Adapter, type Scenario, scenarios, type Validate } from './scenarios.ts'

const MS = 1e6

const load = async (library: LibraryName): Promise<Adapter> => {
  switch (library) {
    case 'tiny':
      return (await import('./libs/tiny.ts')).adapter
    case 'valibot':
      return (await import('./libs/valibot.ts')).adapter
    case 'arktype':
      return (await import('./libs/arktype.ts')).adapter
    case 'zod-jitless': {
      const { config } = await import('zod')
      config({ jitless: true })
      return (await import('./libs/zod.ts')).adapter
    }
    case 'zod':
      return (await import('./libs/zod.ts')).adapter
  }
}

const verify = (adapter: Adapter, validate: Validate, { inputs, expect, rejects }: Scenario) => {
  for (const input of inputs) {
    const result = adapter.read(validate(input))
    if ('issues' in expect)
      assert.equal('issues' in result ? result.issues.length : 0, expect.issues)
    else
      assert.ok(
        'value' in result &&
          isDeepStrictEqual(result.value, expect.value(input), { skipPrototype: true }),
        `wrong result for ${JSON.stringify(input).slice(0, 200)}: ${JSON.stringify(result).slice(0, 200)}`,
      )
  }
  for (const input of rejects)
    assert.ok('issues' in adapter.read(validate(input)), `should reject ${JSON.stringify(input)}`)
}

const run = (validate: Validate, inputs: readonly unknown[], milliseconds: number) => {
  const end = performance.now() + milliseconds
  for (let i = 0; performance.now() < end; i++)
    for (let n = 0; n < 16; n++) do_not_optimize(validate(inputs[(i * 16 + n) % inputs.length]))
}

/** ArkType builds messages only when they are read, so a fair failure timing has to read them. */
const readingIssues = (adapter: Adapter, validate: Validate) => (input: unknown) => {
  const result = adapter.read(validate(input))
  let size = 0
  if ('issues' in result)
    for (const { message, path } of result.issues) size += message.length + (path?.length ?? 0)
  return size
}

const [library, name, milliseconds] = process.argv.slice(2) as [LibraryName, string, string]
const adapter = await load(library)

let subject: () => unknown
if (name === 'construct') {
  let salt = 0
  subject = () => adapter.construct(salt++)
  const end = performance.now() + 60
  while (performance.now() < end) do_not_optimize(subject())
} else {
  const scenario = scenarios[name]
  assert.ok(scenario, `unknown scenario ${name}`)
  // Run the other schemas first, or V8 would specialise shared library code for this one.
  for (const other of Object.values(scenarios))
    if (other !== scenario) run(adapter.schemas[other.schema](), other.inputs, 12)

  const validator = adapter.schemas[scenario.schema]()
  verify(adapter, validator, scenario)
  const { inputs, expect } = scenario
  const validate = 'issues' in expect ? readingIssues(adapter, validator) : validator
  run(validate, inputs, 60)
  let i = 0
  subject = () => {
    if (i === inputs.length) i = 0
    return validate(inputs[i++])
  }
}

const { p50, p99, avg, ticks } = await measure(
  () => {
    do_not_optimize(subject())
  },
  {
    min_cpu_time: Number(milliseconds) * MS,
    min_samples: 50,
    // The default of 4096 averages away the garbage collections that p99 should show.
    batch_samples: 256,
  },
)
const result: ChildResult = { p50, p99, avg, ticks }
console.log(JSON.stringify(result))
