'use client';

import { type PointerEvent, useState } from 'react';
import { formatCount, formatRate } from '@/lib/format';
import { type Column, niceMax, total } from '@/lib/stats';
import { useTimeZone } from './clock';

const HEIGHT = 220;
const BAR = 0.62;
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact' });

/** Accepted attempts grow up from the line and failed ones down, on one shared scale. */
export function AttemptsChart({ data }: { data: Column[] }) {
  const timeZone = useTimeZone();
  const [picked, setPicked] = useState<number>();
  const active = picked === undefined ? undefined : data[picked];
  const shown = active ?? total(data);

  const accepted = data.map((column) => column.attempts - column.failedAttempts);
  const up = niceMax(Math.max(...accepted));
  const maxFailed = Math.max(...data.map((column) => column.failedAttempts));
  const down = maxFailed === 0 ? 0 : niceMax(maxFailed);
  const compact = Math.max(up, down) >= 10_000;
  const tick = (value: number) => (compact ? COMPACT.format(value) : formatCount(value));
  const unit = HEIGHT / (up + down);
  const zero = up * unit;
  const slot = 100 / data.length;
  // A single attempt has to stay visible next to thousands.
  const size = (count: number) => (count === 0 ? 0 : Math.max(2, count * unit - 1));

  const label = (column: Column, withDay: boolean) => {
    const format = (offset: number, day: boolean) =>
      new Intl.DateTimeFormat('en-GB', {
        ...(day ? { weekday: 'short', day: 'numeric' } : {}),
        hour: '2-digit',
        minute: '2-digit',
        timeZone,
      }).format(Date.parse(column.from) + offset * 3_600_000);
    return withDay ? `${format(0, true)} to ${format(column.hours, false)}` : format(0, false);
  };
  const dayLabel = (column: Column) =>
    new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone }).format(
      Date.parse(column.from),
    );
  const hourly = data[0]?.hours === 1;
  const step = hourly ? 6 : 24 / (data[0]?.hours ?? 24);

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const index = Math.floor(((event.clientX - box.left) / box.width) * data.length);
    setPicked(Math.min(data.length - 1, Math.max(0, index)));
  };

  return (
    <div>
      <dl aria-live={active ? 'polite' : 'off'} className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <div className="basis-full text-muted sm:basis-auto">
          <dt className="sr-only">Period</dt>
          <dd>{active ? label(active, true) : 'Whole period'}</dd>
        </div>
        <Reading
          name="Accepted"
          value={shown.attempts - shown.failedAttempts}
          swatch={<rect y="1" width="10" height="10" className="fill-success" />}
        />
        <Reading
          name="Failed"
          value={shown.failedAttempts}
          swatch={<path d="M1 2h10v9H1z" className="fill-danger" />}
        />
        <Reading name="Given up" value={shown.dead} />
      </dl>

      <div className="mt-4 flex gap-3">
        <svg
          width="36"
          height={HEIGHT + 4}
          aria-hidden="true"
          className="shrink-0 fill-muted text-xs"
        >
          <text x="100%" y="11" textAnchor="end">
            {tick(up)}
          </text>
          <text x="100%" y={zero + 4} textAnchor="end">
            0
          </text>
          {down > 0 && (
            <text x="100%" y={HEIGHT} textAnchor="end">
              {tick(down)}
            </text>
          )}
        </svg>
        <div className="min-w-0 flex-1">
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot hold a drawing. */}
          <svg
            role="group"
            aria-label={`Delivery attempts over time. ${formatCount(shown.attempts)} attempts, ${formatRate(shown.failedAttempts, shown.attempts)} failed. Use the arrow keys to read each period, or the table below.`}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read the columns.
            tabIndex={0}
            width="100%"
            height={HEIGHT}
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={() => setPicked(undefined)}
            onBlur={() => setPicked(undefined)}
            onKeyDown={(event) => {
              const last = data.length - 1;
              const from = picked ?? (event.key === 'ArrowLeft' ? data.length : -1);
              const to = {
                ArrowLeft: from - 1,
                ArrowRight: from + 1,
                Home: 0,
                End: last,
              }[event.key];
              if (to === undefined) return;
              event.preventDefault();
              setPicked(Math.min(last, Math.max(0, to)));
            }}
            className="block touch-pan-y"
          >
            {picked !== undefined && (
              <rect
                x={`${picked * slot}%`}
                width={`${slot}%`}
                height="100%"
                className="fill-bg-2"
              />
            )}
            {data.map((column, i) => {
              const x = `${(i + (1 - BAR) / 2) * slot}%`;
              const width = `${BAR * slot}%`;
              const ok = size(accepted[i]!);
              return (
                <g key={column.from}>
                  <rect x={x} width={width} y={zero - ok} height={ok} className="fill-success" />
                  <rect
                    x={x}
                    width={width}
                    y={zero + 1}
                    height={size(column.failedAttempts)}
                    className="fill-danger"
                  />
                </g>
              );
            })}
            <line x1="0" x2="100%" y1={zero} y2={zero} className="stroke-muted" />
          </svg>
          <svg width="100%" height="20" aria-hidden="true" className="fill-muted text-xs">
            {data.map((column, i) => {
              const place = data.length - 1 - i;
              if (hourly ? place % step !== 0 : i % step !== 0) return null;
              return (
                <text
                  key={column.from}
                  x={`${(i + 0.5) * slot}%`}
                  y="15"
                  textAnchor={i === 0 ? 'start' : place === 0 ? 'end' : 'middle'}
                >
                  {hourly ? label(column, false) : dayLabel(column)}
                </text>
              );
            })}
          </svg>
        </div>
      </div>

      <details className="mt-3 text-sm">
        <summary className="link w-fit list-none text-muted hover:text-fg">
          Show the numbers as a table
        </summary>
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: lets the keyboard scroll it. */}
        <div tabIndex={0} className="mt-3 max-h-80 overflow-auto">
          <table className="w-full min-w-md text-right tabular-nums">
            <thead className="text-muted">
              <tr className="border-b border-line">
                <th className="py-1.5 text-left font-normal">Period</th>
                {['Events', 'Accepted', 'Failed', 'Given up'].map((name) => (
                  <th key={name} className="py-1.5 pl-4 font-normal">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.toReversed().map((column) => (
                <tr key={column.from} className="border-b border-line">
                  <th className="py-1.5 text-left font-normal">{label(column, true)}</th>
                  <td>{formatCount(column.events)}</td>
                  <td>{formatCount(column.attempts - column.failedAttempts)}</td>
                  <td>{formatCount(column.failedAttempts)}</td>
                  <td>{formatCount(column.dead)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function Reading({
  name,
  value,
  swatch,
}: {
  name: string;
  value: number;
  swatch?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      {swatch && (
        <svg aria-hidden="true" width="12" height="12">
          {swatch}
        </svg>
      )}
      <dt className="text-muted">{name}</dt>
      <dd className="font-medium tabular-nums">{formatCount(value)}</dd>
    </div>
  );
}
