import type { Authenticator } from "./AdminMfa";

export const projectUrl = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const storageKey = "hncc.refresh-token";

export type AuthTokens = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user?: { id: string; factors?: Authenticator[] };
};

export type AccessSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  role: "admin" | "volunteer";
  authenticators: Authenticator[];
  verified: boolean;
};

export function authHeaders(accessToken?: string) {
  return {
    apikey: publishableKey,
    "Content-Type": "application/json",
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}

export function rememberedToken() {
  try {
    return window.sessionStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

export function rememberToken(token?: string) {
  try {
    if (token) window.sessionStorage.setItem(storageKey, token);
    else window.sessionStorage.removeItem(storageKey);
  } catch {
    // Sign-in still works in memory if the browser blocks storage.
  }
}

export async function requestTokens(grant: "password" | "refresh_token", body: object) {
  if (!projectUrl || !publishableKey) throw new Error("Missing Auth configuration");
  return fetch(new URL(`/auth/v1/token?grant_type=${grant}`, projectUrl), {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body),
    cache: "no-store",
  });
}

export async function accessSession(tokens: AuthTokens, checkMfa = false): Promise<AccessSession | null> {
  if (!tokens.access_token || !tokens.refresh_token || !tokens.user?.id
    || !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) throw new Error("Invalid Auth session");
  const headers = authHeaders(tokens.access_token);
  const url = new URL("/rest/v1/profiles", projectUrl);
  url.search = new URLSearchParams({ select: "role", id: `eq.${tokens.user.id}`, active: "is.true" }).toString();
  const response = await fetch(url, { headers, cache: "no-store" });
  if (!response.ok) throw new Error("Profile lookup failed");
  const rows: { role?: unknown }[] = await response.json();
  const role = rows[0]?.role;
  if (role !== "admin" && role !== "volunteer") return null;

  let verified = false;
  if (role === "admin" && checkMfa) {
    const check = await fetch(new URL("/rest/v1/rpc/can_access_admin", projectUrl), {
      method: "POST", headers, body: "{}", cache: "no-store",
    });
    if (!check.ok) throw new Error("Admin verification failed");
    verified = await check.json() === true;
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: Date.now() + tokens.expires_in * 1_000,
    role,
    authenticators: tokens.user.factors ?? [],
    verified,
  };
}

let pending: { token: string; request: Promise<AccessSession | null> } | undefined;

export function refreshAccess(token: string): Promise<AccessSession | null> {
  if (pending?.token === token) return pending.request;
  const request = (async () => {
    const response = await requestTokens("refresh_token", { refresh_token: token });
    if ([400, 401, 403].includes(response.status)) return null;
    if (!response.ok) throw new Error("Session renewal unavailable");
    const tokens: AuthTokens = await response.json();
    // Keep a rotated token if the subsequent role lookup is temporarily offline.
    if (tokens.refresh_token && rememberedToken() === token) rememberToken(tokens.refresh_token);
    return accessSession(tokens, true);
  })();
  const current = { token, request };
  pending = current;
  void request.finally(() => { if (pending === current) pending = undefined; }).catch(() => undefined);
  return request;
}

export async function revokeSession(accessToken: string) {
  await fetch(new URL("/auth/v1/logout?scope=local", projectUrl), {
    method: "POST",
    headers: authHeaders(accessToken),
  }).catch(() => undefined);
}
