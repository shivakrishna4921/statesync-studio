const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Returns a key strictly between left and right when possible. */
export function fractionalBetween(left: string | null, right: string | null): string {
  let result = '';
  let index = 0;
  while (index < 64) {
    const leftDigit = left && index < left.length ? alphabet.indexOf(left[index]) : -1;
    const rightDigit = right && index < right.length ? alphabet.indexOf(right[index]) : alphabet.length;
    const low = leftDigit + 1;
    if (low < rightDigit) return result + alphabet[Math.floor((low + rightDigit) / 2)];
    result += alphabet[Math.max(0, leftDigit)];
    index += 1;
  }
  return `${result}m`;
}

export const comparePosition = (a: { positionKey: string; id: string }, b: { positionKey: string; id: string }): number =>
  a.positionKey.localeCompare(b.positionKey) || a.id.localeCompare(b.id);
