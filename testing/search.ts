export type Search<T> = Generator<T, void> & {
  /** Count the entire search without advancing it. */
  count: () => bigint
}

export function counted<T>(cases: Generator<T, void>, count: () => bigint): Search<T> {
  return Object.assign(cases, { count })
}

function* enumerate<T>(
  choicesAt: (position: number) => readonly T[],
  minLength: number,
  maxLength: number,
  copy = (value: T) => value,
): Generator<T[], void> {
  const indices = Array.from({ length: minLength }, () => 0)
  while (true) {
    yield indices.map((index, position) => copy(choicesAt(position)[index]!))

    // Count from the right. When every position rolls over, start the next length.
    let i = indices.length - 1
    while (i >= 0 && indices[i] === choicesAt(i).length - 1) {
      indices[i] = 0
      i--
    }
    if (i >= 0) indices[i] = indices[i]! + 1
    else if (indices.length === maxLength) return
    else indices.push(0)
  }
}

export function repeat<T>(
  choices: readonly T[],
  minLength: number,
  maxLength: number,
  copy?: (value: T) => T,
): Search<T[]> {
  if (choices.length === 0) throw new RangeError('expected at least one choice')
  if (
    !Number.isSafeInteger(minLength) ||
    !Number.isSafeInteger(maxLength) ||
    minLength < 0 ||
    maxLength < minLength
  )
    throw new RangeError('expected non-negative integer lengths in ascending order')

  const results = enumerate(() => choices, minLength, maxLength, copy)
  return counted(results, () => {
    const n = BigInt(choices.length)
    if (n === 1n) return BigInt(maxLength - minLength) + 1n
    if (minLength === maxLength) return n ** BigInt(minLength)
    // Sum n^length over the inclusive range as a geometric series.
    return (n ** (BigInt(maxLength) + 1n) - n ** BigInt(minLength)) / (n - 1n)
  })
}

export function product<T>(
  positions: readonly (readonly T[])[],
  copy?: (value: T) => T,
): Search<T[]> {
  if (positions.some((choices) => choices.length === 0))
    throw new RangeError('expected at least one choice per position')
  const length = positions.length
  const results = enumerate((i) => positions[i]!, length, length, copy)
  return counted(results, () => {
    let total = 1n
    for (const choices of positions) total *= BigInt(choices.length)
    return total
  })
}
