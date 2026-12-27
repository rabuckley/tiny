type Verdict = boolean | void
type ChallengeOptions<Subject, Case> = {
  baseline: Subject
  variants: Readonly<Record<string, Subject>>
  cases: Iterable<Case>
}

/**
 * Finds the first failing case for each variant. Each case is shared across subjects.
 * A throw, rejection or `false` counts as a failure. Any baseline failure aborts the run.
 */
export async function challenge<Subject, Case>(
  verify: (subject: Subject, example: Case) => Verdict | Promise<Verdict>,
  { baseline, variants, cases }: ChallengeOptions<Subject, Case>,
) {
  async function assertPasses(subject: Subject, example: Case) {
    if ((await verify(subject, example)) === false) throw new Error('returned false')
  }

  const remaining = new Map(Object.entries(variants))
  if (remaining.size === 0) throw new RangeError('expected at least one variant')

  const caught: { variant: string; example: Case; error: unknown }[] = []
  let checked = 0
  // oxlint-disable no-await-in-loop -- Cases run in order so each witness is the first one.
  for (const example of cases) {
    // A later baseline failure invalidates the experiment even if every variant was caught.
    checked++
    try {
      await assertPasses(baseline, example)
    } catch (cause) {
      throw Object.assign(new Error(`baseline failed on case ${checked}`, { cause }), { example })
    }

    for (const [variant, subject] of remaining) {
      try {
        await assertPasses(subject, example)
      } catch (error) {
        caught.push({ variant, example, error })
        remaining.delete(variant)
      }
    }
  }
  // oxlint-enable no-await-in-loop

  if (checked === 0) throw new RangeError('expected at least one case')
  return { checked, caught, survivors: [...remaining.keys()] }
}
