import { type NextRequest, NextResponse } from 'next/server';
import { contentSecurityPolicy } from '@/lib/csp';
import { SESSION_COOKIE } from '@/lib/session-cookie';

const isPublicDemo = Boolean(process.env.HOOKS_DEMO_KEY);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!isPublicDemo && pathname !== '/sign-in' && !request.cookies.has(SESSION_COOKIE)) {
    return NextResponse.redirect(new URL('/sign-in', request.url));
  }
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development');
  // Next reads the nonce from the request header and puts it on its own scripts.
  const headers = new Headers(request.headers);
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = { matcher: '/((?!api/|_next/static|_next/image|icon.svg).*)' };
