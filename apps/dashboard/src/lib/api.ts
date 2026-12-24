export interface FieldIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  /** 0 when there was no usable answer. */
  readonly status: number;
  readonly code: string;
  readonly details: FieldIssue[];
  constructor(status: number, code: string, message: string, details: FieldIssue[] = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type Api = <T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
) => Promise<T>;

const TIMEOUT_MS = 8000;

export const apiUrl = () =>
  (process.env.HOOKS_API_URL || 'http://127.0.0.1:14000').replace(/\/+$/, '');

export interface ApiOptions {
  base?: string;
  request?: typeof fetch;
}

export function createApi(
  apiKey: string,
  { base = apiUrl(), request = fetch }: ApiOptions = {},
): Api {
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let status: number;
    let text: string;
    try {
      const response = await request(base + path, {
        method,
        headers: {
          authorization: `Bearer ${apiKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        // Following a redirect could hand the key to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      text = await response.text();
    } catch {
      throw new ApiError(0, 'unreachable', 'The API did not answer.');
    }
    const json = parse(text);
    if (status >= 200 && status < 300) return json as T;
    const error = (json as { error?: Partial<ApiError> } | undefined)?.error;
    throw new ApiError(
      status,
      error?.code ?? 'unexpected',
      error?.message ?? `The API answered ${status}.`,
      Array.isArray(error?.details) ? error.details : [],
    );
  };
}

function parse(text: string): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
