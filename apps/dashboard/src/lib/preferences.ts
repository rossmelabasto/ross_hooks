import { cookies } from 'next/headers';

/** Read from cookies on the server, so the first paint is already right without inline scripts. */
export async function readPreferences() {
  const jar = await cookies();
  const theme = jar.get('theme')?.value;
  const timeZone = jar.get('tz')?.value ?? 'UTC';
  return {
    theme: theme === 'light' || theme === 'dark' ? theme : ('system' as const),
    timeZone: isTimeZone(timeZone) ? timeZone : 'UTC',
  };
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
