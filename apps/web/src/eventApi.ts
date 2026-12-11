/** A failed request: `message` is the stable error code, `detail` the server's message (e.g. a field name). */
export class ApiError extends Error {
  constructor(code: string, readonly detail?: string) {
    super(code);
  }
}

export async function eventRequest<T>(projectUrl: string, headers: HeadersInit, path: string, body?: object): Promise<T> {
  const response = await fetch(new URL(`/rest/v1/${path}`, projectUrl), {
    headers,
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!response.ok) {
    const failure: { code?: string; message?: string } = await response.json().catch(() => ({}));
    throw new ApiError(failure.code ?? "Event request failed", failure.message);
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
