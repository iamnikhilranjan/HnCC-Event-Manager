export async function eventRequest<T>(projectUrl: string, headers: HeadersInit, path: string, body?: object): Promise<T> {
  const response = await fetch(new URL(`/rest/v1/${path}`, projectUrl), {
    headers,
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!response.ok) {
    const failure: { code?: string } = await response.json().catch(() => ({}));
    throw new Error(failure.code ?? "Event request failed");
  }
  return response.json();
}
