import Link from 'next/link';
import { buttonClass } from './ui';

/** The API only pages forwards; the browser's back button covers the rest. */
export function Pager({
  path,
  params = {},
  cursor,
  isFirst,
}: {
  path: string;
  params?: Record<string, string>;
  cursor?: string;
  isFirst: boolean;
}) {
  if (isFirst && !cursor) return null;
  const first = new URLSearchParams(params).toString();
  return (
    <nav aria-label="Pages" className="mt-6 flex justify-between gap-4">
      {isFirst ? (
        <span />
      ) : (
        <Link href={first ? `${path}?${first}` : path} className={buttonClass()}>
          Back to newest
        </Link>
      )}
      {cursor && (
        <Link
          href={`${path}?${new URLSearchParams({ ...params, cursor })}`}
          className={buttonClass()}
        >
          Older
        </Link>
      )}
    </nav>
  );
}
