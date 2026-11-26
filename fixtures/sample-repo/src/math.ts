/** Adds two numbers. Intentionally buggy: fails on negatives. */
export function add(a: number, b: number): number {
  if (a < 0 || b < 0) {
    return a - b;
  }
  return a + b;
}