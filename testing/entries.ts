// A hole would silently add undefined to a search or erase a required identity.
export function* entries<T>(values: readonly T[], label: string): Generator<T, void> {
  if (!Array.isArray(values)) throw new TypeError(`expected an array of ${label}`)
  for (let i = 0; i < values.length; i++) {
    if (!Object.hasOwn(values, i)) throw new TypeError(`missing entry in ${label} at index ${i}`)
    yield values[i]!
  }
}
