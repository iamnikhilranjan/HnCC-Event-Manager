// Private "certificates" bucket: admin-only through Storage RLS (migration 20261211120000).
const BUCKET = "certificates";

function storageHeaders(headers: HeadersInit, contentType?: string) {
  const result = new Headers(headers);
  if (contentType) result.set("Content-Type", contentType); else result.delete("Content-Type");
  return result;
}

export async function uploadFile(projectUrl: string, headers: HeadersInit, path: string, body: Blob | ArrayBuffer | Uint8Array, contentType: string) {
  const requestHeaders = storageHeaders(headers, contentType);
  requestHeaders.set("x-upsert", "true");
  const response = await fetch(new URL(`/storage/v1/object/${BUCKET}/${path}`, projectUrl), {
    method: "POST", headers: requestHeaders, body: body as BodyInit,
  });
  if (!response.ok) throw new Error(`upload_${response.status}`);
}

export async function downloadFile(projectUrl: string, headers: HeadersInit, path: string) {
  const response = await fetch(new URL(`/storage/v1/object/authenticated/${BUCKET}/${path}`, projectUrl), {
    headers: storageHeaders(headers), cache: "no-store",
  });
  if (!response.ok) throw new Error(`download_${response.status}`);
  return response.arrayBuffer();
}

export async function removeFile(projectUrl: string, headers: HeadersInit, path: string) {
  await fetch(new URL(`/storage/v1/object/${BUCKET}`, projectUrl), {
    method: "DELETE", headers: storageHeaders(headers, "application/json"), body: JSON.stringify({ prefixes: [path] }),
  }).catch(() => undefined);
}

/** A link that works for 60 seconds (plan §14.8). */
export async function signedUrl(projectUrl: string, headers: HeadersInit, path: string) {
  const response = await fetch(new URL(`/storage/v1/object/sign/${BUCKET}/${path}`, projectUrl), {
    method: "POST", headers: storageHeaders(headers, "application/json"), body: JSON.stringify({ expiresIn: 60 }),
  });
  if (!response.ok) throw new Error(`sign_${response.status}`);
  const { signedURL }: { signedURL: string } = await response.json();
  return new URL(`/storage/v1${signedURL}`, projectUrl).href;
}
