'use client';

import { formatDuration, plural } from '@/lib/format';
import { useLive } from '@/lib/live';
import { beatSnippet } from '@/lib/snippets';
import type { Heartbeat } from '@/lib/types';
import type { JobsView } from '@/lib/views';
import { Ago, Clock, Countdown, useNow } from './clock';
import { CodeBlock } from './copy';
import { PageHeader, StatusMark } from './ui';

const minutes = (value: number) => formatDuration(value * 60_000);

export function Jobs({ initial, apiUrl }: { initial: JobsView; apiUrl: string }) {
  const [{ jobs }] = useLive('jobs', initial);
  const silent = jobs.filter((job) => job.status === 'down').length;
  return (
    <>
      <PageHeader title="Jobs">
        <p>
          Backups, reports and other tasks that say so each time they run. When one goes silent, an
          event is sent to your endpoints, and another when it is back.
        </p>
      </PageHeader>
      {jobs.length === 0 ? (
        <div className="max-w-3xl">
          <p className="mb-4 max-w-[60ch] text-muted">
            There are none yet. Run this at the end of a job, and it appears here. The numbers are
            how often it runs and how late it can be, in minutes.
          </p>
          <CodeBlock title="Report that a job ran" label="the command" text={beatSnippet(apiUrl)} />
        </div>
      ) : (
        <>
          <ul className="divide-y divide-line border-y border-line">
            {jobs.map((job) => (
              <Job key={job.name} job={job} />
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted">
            {plural(jobs.length, 'job')} of 50{silent > 0 && `, ${silent} silent`}.
          </p>
        </>
      )}
    </>
  );
}

function Job({ job }: { job: Heartbeat }) {
  const down = job.status === 'down';
  const now = useNow();
  // Past its time, but the check that runs every 5 minutes has not seen it yet.
  const late = !down && now > Date.parse(job.dueAt);
  return (
    <li className="grid items-center gap-x-6 gap-y-2 py-4 md:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <span className="flex items-center gap-2 text-sm font-medium">
        <StatusMark mark={down ? 'bad' : late ? 'warning' : 'good'} />
        {down ? 'Silent' : late ? 'Late' : 'On time'}
      </span>
      <div className="min-w-0">
        <p className="wrap-anywhere font-medium">{job.name}</p>
        <p className="text-sm text-muted">
          Every {minutes(job.everyMinutes)}, up to {minutes(job.graceMinutes)} late
        </p>
      </div>
      <p className="text-sm">
        <span className="text-muted">Last ran</span> <Ago iso={job.lastBeatAt} />
      </p>
      <p className="text-sm">
        {down || late ? (
          <>
            <span className="text-muted">Expected by</span> <Clock iso={job.dueAt} date />
          </>
        ) : (
          <>
            <span className="text-muted">Must run again</span> <Countdown iso={job.dueAt} />
          </>
        )}
      </p>
    </li>
  );
}
