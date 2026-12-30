// Small HTTP client for the mock CRM API, with timeouts and retries.

export class CrmApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Network errors, rate limits and server errors may succeed on a retry.
// 4xx errors (bad input, not found, needs confirmation) never will, so they are not retried.
const isRetryable = (status: number) => status === 429 || status >= 500;

export function createCrmClient(baseUrl: string, opts = { retries: 3, timeoutMs: 5000, backoffMs: 300 }) {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= opts.retries; attempt++) {
      try {
        const res = await fetch(baseUrl + path, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(opts.timeoutMs),
        });
        const json = (await res.json().catch(() => ({}))) as any;

        if (res.ok) return json as T;

        const err = new CrmApiError(
          res.status,
          json?.error?.code ?? "HTTP_ERROR",
          json?.error?.message ?? `CRM returned ${res.status}`,
          json?.error?.details,
        );
        if (!isRetryable(res.status)) throw err;
        lastError = err;
      } catch (e) {
        if (e instanceof CrmApiError && !isRetryable(e.status)) throw e;
        lastError = e; // timeout or connection refused
      }

      if (attempt < opts.retries) await sleep(opts.backoffMs * 2 ** (attempt - 1)); // 300ms, 600ms, ...
    }

    if (lastError instanceof CrmApiError) throw lastError;
    throw new CrmApiError(503, "CRM_UNAVAILABLE", `Could not reach the CRM after ${opts.retries} attempts`);
  }

  return {
    get: <T>(path: string) => request<T>("GET", path),
    post: <T>(path: string, body: unknown) => request<T>("POST", path, body),
    patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  };
}

export type CrmClient = ReturnType<typeof createCrmClient>;
