let best = Infinity
let x = 1
for (let repeat = 0; repeat < 8; repeat++) {
  const start = performance.now()
  for (let i = 0; i < 1e6; i++) x = (Math.imul(x, 1_664_525) + 1_013_904_223) | 0
  best = Math.min(best, performance.now() - start)
}
// Using `x` keeps the loop from being optimised away.
console.log(Number.isInteger(x) ? best : NaN)
