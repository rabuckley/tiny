import { entries } from './entries.ts'
import { counted, type Search } from './search.ts'

function* enumerate(maxDistinct: number, minLength: number, maxLength: number) {
  for (let length = minLength; length <= maxLength; length++) {
    const slots = Array.from({ length }, () => 0)
    const maxima = slots.slice()
    while (true) {
      yield slots.slice()

      // A new label must be exactly one greater than the largest label to its left.
      let i = length - 1
      while (i > 0 && slots[i] === Math.min(maxDistinct - 1, maxima[i - 1]! + 1)) i--
      if (i <= 0) break
      slots[i] = slots[i]! + 1
      slots.fill(0, i + 1)
      maxima.fill(Math.max(maxima[i - 1]!, slots[i]!), i)
    }
  }
}

function count(maxDistinct: number, minLength: number, maxLength: number): bigint {
  if (maxDistinct === 1) return BigInt(maxLength - minLength) + 1n
  const byWidth = Array.from({ length: Math.min(maxDistinct, maxLength) + 1 }, () => 0n)
  byWidth[0] = 1n
  let total = minLength === 0 ? 1n : 0n
  for (let length = 1; length <= maxLength; length++) {
    // Append one of k existing labels or introduce the kth. Descend to keep the previous row.
    for (let k = Math.min(length, maxDistinct); k > 0; k--) {
      byWidth[k] = BigInt(k) * byWidth[k]! + byWidth[k - 1]!
      if (length >= minLength) total += byWidth[k]!
    }
    byWidth[0] = 0n
  }
  return total
}

/** Enumerate equality patterns with labels numbered from zero in order of first occurrence. */
export function patterns({ maxDistinct }: { maxDistinct: number }) {
  if (!Number.isSafeInteger(maxDistinct) || maxDistinct < 1)
    throw new RangeError('expected maxDistinct to be a positive safe integer')

  function search(minLength: number, maxLength: number): Search<number[]> {
    if (!Number.isSafeInteger(maxLength) || maxLength < 0)
      throw new RangeError('expected a non-negative safe integer length')
    return counted(enumerate(maxDistinct, minLength, maxLength), () =>
      count(maxDistinct, minLength, maxLength),
    )
  }

  return {
    through: (maxLength: number) => search(0, maxLength),
    ofLength: (length: number) => search(length, length),
  }
}

export type Pattern = {
  readonly slots: readonly number[]
  readonly width: number
  /** Supply one distinct name per slot label, in order of first occurrence. */
  fill: <T>(names: readonly T[]) => T[]
}

/** Capture which positions share a value under Map equality. */
export function patternOf(values: readonly unknown[]): Pattern {
  const labels = new Map<unknown, number>()
  const slots: number[] = []
  for (const value of entries(values, 'values')) {
    let slot = labels.get(value)
    if (slot === undefined) {
      slot = labels.size
      labels.set(value, slot)
    }
    slots.push(slot)
  }
  const width = labels.size
  return {
    slots: Object.freeze(slots),
    width,
    fill<T>(names: readonly T[]): T[] {
      const replacements = [...entries(names, 'names')]
      if (replacements.length !== width || new Set(replacements).size !== width)
        throw new RangeError(`expected exactly ${width} distinct names`)
      return slots.map((slot) => replacements[slot]!)
    },
  }
}
