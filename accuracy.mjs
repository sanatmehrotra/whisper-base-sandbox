const words = text => text.normalize('NFC').toLocaleLowerCase()
  .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export function wordErrorRate(reference, candidate) {
  const expected = words(reference);
  if (!expected.length) return null;
  const actual = words(candidate);
  let previous = Array.from({ length: actual.length + 1 }, (_, i) => i);
  for (let row = 1; row <= expected.length; row++) {
    const current = [row];
    for (let col = 1; col <= actual.length; col++) {
      current[col] = Math.min(
        current[col - 1] + 1,
        previous[col] + 1,
        previous[col - 1] + Number(expected[row - 1] !== actual[col - 1]),
      );
    }
    previous = current;
  }
  return 100 * previous[actual.length] / expected.length;
}
