export const SESSION_COOKIE = 'ross_hooks_key';
export const API_KEY_PATTERN = /^rhk_[\w-]{32}$/;

export const sessionCookieOptions = (production: boolean) => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: production,
  path: '/',
  maxAge: 30 * 24 * 60 * 60,
});
