/** The sends that failed, of what k6 wrote: `sendText` of scenarios/common.js leaves each one in a line of its own. */
export const failedSends = (output) =>
  output.split('\n').flatMap((line) => {
    if (!line.startsWith('{"failedSend":')) return [];
    try {
      return [JSON.parse(line).failedSend];
    } catch {
      // Cut short, when k6 is stopped.
      return [];
    }
  });

/** Counted by what they got, the most common first: `38 × no answer (request timeout) · 2 × 500 {"error":…}`. */
export function describeFailedSends(failed) {
  const counts = new Map();
  for (const { status, error, body } of failed) {
    const answer = status ? `${status} ${body}`.trim() : `no answer (${error})`;
    counts.set(answer, (counts.get(answer) ?? 0) + 1);
  }
  const sorted = [...counts].sort(([, a], [, b]) => b - a);
  const rest = sorted.length > 5 ? [`and ${sorted.length - 5} more kinds`] : [];
  return [...sorted.slice(0, 5).map(([answer, count]) => `${count} × ${answer}`), ...rest].join(' · ');
}
