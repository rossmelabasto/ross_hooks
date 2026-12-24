import { formatCount, formatDuration, formatPercentile, plural } from '@/lib/format';
import { estimatePercentile, LATENCY_LIMITS_MS } from '@/lib/stats';

export function Latency({ counts }: { counts: number[] }) {
  const p50 = estimatePercentile(counts, 0.5);
  const p95 = estimatePercentile(counts, 0.95);
  const max = Math.max(...counts, 1);
  const all = counts.reduce((a, b) => a + b, 0);
  return (
    <div>
      <dl className="flex gap-8">
        {(
          [
            ['Half answer within', p50],
            ['95% answer within', p95],
          ] as const
        ).map(([name, value]) => (
          <div key={name}>
            <dt className="text-sm text-muted">{name}</dt>
            <dd className="font-display text-xl font-semibold">{formatPercentile(value)}</dd>
          </div>
        ))}
      </dl>
      <ol
        aria-label={`Duration of ${plural(all, 'attempt')}`}
        className="mt-4 space-y-1 text-xs tabular-nums"
      >
        {counts.map((count, i) => {
          const limit = LATENCY_LIMITS_MS[i];
          const name = limit ? `≤ ${formatDuration(limit)}` : `> ${formatDuration(10_000)}`;
          return (
            <li key={name} className="grid grid-cols-[4rem_1fr_3.25rem] items-center gap-3">
              <span className="text-right text-muted">{name}</span>
              <svg aria-hidden="true" width="100%" height="10">
                <rect width="100%" y="9" height="1" className="fill-line" />
                <rect
                  width={count === 0 ? 0 : `${Math.max(1, (count / max) * 100)}%`}
                  height="10"
                  className="fill-muted"
                />
              </svg>
              <span className="text-right">{formatCount(count)}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-sm text-muted">
        Estimates: only the count in each range is stored. Includes attempts that failed or timed
        out.
      </p>
    </div>
  );
}
