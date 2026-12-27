export type Search<T> = Generator<T, void> & {
  /** Count the entire search without advancing it. */
  count: () => bigint
}

export type IndexedSearch<T> = Search<T> & {
  /** Read a zero-based case without advancing the search. */
  at: (index: bigint) => T
  /** Start an independent search from start (inclusive) to end (exclusive). */
  slice: (start: bigint, end: bigint) => Search<T>
}

export function counted<T>(cases: Generator<T, void>, count: () => bigint): Search<T> {
  return Object.assign(cases, { count })
}

export function mapSearch<A, B>(
  source: IndexedSearch<A>,
  project: (row: A) => B,
): IndexedSearch<B> {
  function* mapped(rows: Search<A>) {
    for (const row of rows) yield project(row)
  }
  return Object.assign(counted(mapped(source), source.count), {
    at: (index: bigint) => project(source.at(index)),
    slice(start: bigint, end: bigint) {
      const rows = source.slice(start, end)
      return counted(mapped(rows), rows.count)
    },
  })
}

function checkIndex(index: bigint) {
  if (typeof index !== 'bigint') throw new TypeError('expected a bigint index')
  if (index < 0n) throw new RangeError('expected a non-negative index')
}

function indexed<T>(
  choices: readonly T[] | ((position: number) => readonly T[]),
  minLength: number,
  maxLength: number,
  count: () => bigint,
  copy = (value: T) => value,
): IndexedSearch<T[]> {
  const choicesAt = typeof choices === 'function' ? choices : () => choices

  // Decode from the right, omitting leading zeros. Checking a bound this way
  // needs neither a full row nor a potentially enormous count().
  function decode(index: bigint, digits?: number[]) {
    if (typeof choices !== 'function' && choices.length === 1) {
      if (index > maxLength - minLength) throw new RangeError('index outside search')
      return minLength + Number(index)
    }

    let used = 0
    while (index > 0n) {
      if (used === maxLength) throw new RangeError('index outside search')
      const position = minLength - used - 1
      // Beyond the required positions, zero means stop and 1..radix select a choice.
      if (position < 0) index--
      const radix = BigInt(choicesAt(Math.max(0, position)).length)
      digits?.push(Number(index % radix))
      index /= radix
      used++
    }
    return Math.max(minLength, used)
  }

  function seek(index: bigint) {
    const digits: number[] = []
    const length = decode(index, digits)
    return Array.from({ length }, (_, i) => digits[length - i - 1] ?? 0)
  }

  function row(indices: number[]) {
    return indices.map((index, position) => copy(choicesAt(position)[index]!))
  }

  function* enumerate(start = 0n, remaining?: bigint) {
    if (remaining === 0n) return
    const indices = seek(start)
    while (true) {
      yield row(indices)
      if (remaining !== undefined && --remaining === 0n) return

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

  return Object.assign(counted(enumerate(), count), {
    at(index: bigint) {
      checkIndex(index)
      return row(seek(index))
    },
    slice(start: bigint, end: bigint) {
      checkIndex(start)
      checkIndex(end)
      if (start > end) throw new RangeError('expected start <= end')
      if (end > 0n) decode(end - 1n)
      return counted(enumerate(start, end - start), () => end - start)
    },
  })
}

export function repeat<T>(
  choices: readonly T[],
  minLength: number,
  maxLength: number,
  copy?: (value: T) => T,
): IndexedSearch<T[]> {
  if (choices.length === 0) throw new RangeError('expected at least one choice')
  if (
    !Number.isSafeInteger(minLength) ||
    !Number.isSafeInteger(maxLength) ||
    minLength < 0 ||
    maxLength < minLength
  )
    throw new RangeError('expected non-negative integer lengths in ascending order')

  function count() {
    const n = BigInt(choices.length)
    if (n === 1n) return BigInt(maxLength - minLength) + 1n
    if (minLength === maxLength) return n ** BigInt(minLength)
    // Sum n^length over the inclusive range as a geometric series.
    return (n ** (BigInt(maxLength) + 1n) - n ** BigInt(minLength)) / (n - 1n)
  }
  return indexed(choices, minLength, maxLength, count, copy)
}

export function product<T>(
  positions: readonly (readonly T[])[],
  copy?: (value: T) => T,
): IndexedSearch<T[]> {
  if (positions.some((choices) => choices.length === 0))
    throw new RangeError('expected at least one choice per position')
  const length = positions.length
  function count() {
    let total = 1n
    for (const choices of positions) total *= BigInt(choices.length)
    return total
  }
  return indexed((i) => positions[i]!, length, length, count, copy)
}
