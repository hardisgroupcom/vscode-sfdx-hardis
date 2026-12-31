// Tiny local replacement for the axios usages that were spread across the codebase.
// Wraps the native fetch API (available in Node 18+, the VS Code extension host runtime)
// and reproduces the axios behaviors the call sites relied on:
// - throw on non-2xx responses (fetch resolves normally on 4xx/5xx)
// - a `timeoutMs` option backed by AbortSignal.timeout
// - the thrown error carries the HTTP `status` so callers can inspect it if needed
//
// IMPORTANT: proxy (http.proxy) and corporate root certificate support for the global
// `fetch` is provided by the VS Code extension host itself (`http.fetchAdditionalSupport`),
// which is only available from VS Code >= 1.95. This is a runtime constraint that cannot be
// expressed in this file, hence the `engines.vscode` floor set in package.json.

export interface HttpRequestOptions {
  /** Aborts the request after the given number of milliseconds */
  timeoutMs?: number;
  /** Extra headers to send with the request */
  headers?: Record<string, string>;
}

export class HttpError extends Error {
  status: number;
  /** Headers of the response, read by the adaptive batches to wait the delay of a Retry-After */
  headers: Record<string, string>;

  constructor(
    message: string,
    status: number,
    headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
  }
}

async function request(
  url: string,
  options: HttpRequestOptions = {},
  init: { method?: string; body?: string } = {},
): Promise<Response> {
  const signal = options.timeoutMs
    ? AbortSignal.timeout(options.timeoutMs)
    : undefined;
  const response = await fetch(url, {
    headers: options.headers,
    signal,
    ...init,
  });
  if (!response.ok) {
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    throw new HttpError(
      `Request to ${url} failed with status ${response.status}`,
      response.status,
      headers,
    );
  }
  return response;
}

/**
 * Fetches a URL and parses the response body as JSON.
 * Throws an HttpError (with a `status` property) on non-2xx responses.
 */
export async function getJson<T = any>(
  url: string,
  options: HttpRequestOptions = {},
): Promise<T> {
  const response = await request(url, options);
  return (await response.json()) as T;
}

/**
 * Posts a JSON body to a URL and parses the response body as JSON.
 * Throws an HttpError (with a `status` property) on non-2xx responses.
 */
export async function postJson<T = any>(
  url: string,
  body: any,
  options: HttpRequestOptions = {},
): Promise<T> {
  const response = await request(
    url,
    {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    },
    { method: "POST", body: JSON.stringify(body) },
  );
  return (await response.json()) as T;
}

/**
 * Fetches a URL and returns the response body as text.
 * Throws an HttpError (with a `status` property) on non-2xx responses.
 */
export async function getText(
  url: string,
  options: HttpRequestOptions = {},
): Promise<string> {
  const response = await request(url, options);
  return await response.text();
}

/**
 * Fetches a small image. Throws an HttpError on non-2xx responses, and an Error as soon as the
 * body goes over `maxBytes`: the rest is not downloaded.
 */
export async function getImage(
  url: string,
  options: HttpRequestOptions & { maxBytes: number },
): Promise<{ type: string; bytes: Buffer }> {
  const response = await request(url, options);
  const type = (response.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const chunks: Buffer[] = [];
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body as any) {
      size += chunk.length;
      if (size > options.maxBytes) {
        throw new Error(
          `Image of ${new URL(url).host} over ${options.maxBytes} bytes`,
        );
      }
      chunks.push(Buffer.from(chunk));
    }
  }
  return { type, bytes: Buffer.concat(chunks) };
}

/**
 * Fetches a URL, only checking that the response is reachable and returns a 2xx status.
 * Throws an HttpError (with a `status` property) on non-2xx responses.
 */
export async function ping(
  url: string,
  options: HttpRequestOptions = {},
): Promise<void> {
  await request(url, options);
}
