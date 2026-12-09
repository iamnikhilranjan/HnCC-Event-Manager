import { useState, type FormEvent } from "react";
import { copy } from "./copy";
import { EventVolunteers } from "./EventVolunteers";
import { AdminMfa, type Authenticator } from "./AdminMfa";

const messages = copy.access;
const projectUrl = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

type StaffSession = {
  accessToken: string;
  role: "admin" | "volunteer";
  authenticators: Authenticator[];
  verified?: boolean;
};

function authHeaders(accessToken?: string) {
  return {
    apikey: publishableKey,
    "Content-Type": "application/json",
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}

async function revokeSession(accessToken: string) {
  await fetch(new URL("/auth/v1/logout?scope=local", projectUrl), {
    method: "POST",
    headers: authHeaders(accessToken),
  }).catch(() => undefined);
}

export function StaffSignIn() {
  const [session, setSession] = useState<StaffSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = fields.get("email");
    const password = fields.get("password");
    const selectedRole = fields.get("role");
    if (typeof email !== "string" || typeof password !== "string"
      || (selectedRole !== "admin" && selectedRole !== "volunteer")) return;
    setBusy(true);
    setError("");
    let accessToken: string | undefined;

    try {
      if (!projectUrl || !publishableKey) throw new Error("Missing Auth configuration");
      const credentials = await fetch(new URL("/auth/v1/token?grant_type=password", projectUrl), {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if ([400, 401, 422].includes(credentials.status)) {
        setError(messages.invalid);
        return;
      }
      if (credentials.status === 429) {
        setError(messages.rateLimited);
        return;
      }
      if (!credentials.ok) throw new Error("Authentication failed");

      const auth: { access_token?: string; user?: { id?: string; factors?: Authenticator[] } } = await credentials.json();
      if (!auth.access_token || !auth.user?.id) throw new Error("Missing authenticated user");
      accessToken = auth.access_token;
      const profileUrl = new URL("/rest/v1/profiles", projectUrl);
      profileUrl.search = new URLSearchParams({ select: "role", id: `eq.${auth.user.id}`, active: "is.true" }).toString();
      const profile = await fetch(profileUrl, {
        headers: authHeaders(accessToken),
        cache: "no-store",
      });
      if (!profile.ok) throw new Error("Profile lookup failed");
      const rows: { role?: unknown }[] = await profile.json();
      const role = rows[0]?.role;
      if (role !== "admin" && role !== "volunteer") {
        await revokeSession(accessToken);
        setError(messages.noAccess);
        return;
      }
      if (role !== selectedRole) {
        await revokeSession(accessToken);
        setError(messages.wrongRole);
        return;
      }
      form.reset();
      setSession({ accessToken, role, authenticators: auth.user?.factors ?? [] });
    } catch {
      if (accessToken) await revokeSession(accessToken);
      setError(messages.unavailable);
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    if (!session) return;
    setSession(null);
    void revokeSession(session.accessToken);
  }

  return (
    <section className="staff" aria-labelledby="staff-heading">
      <div className="staff__heading">
        <h2 id="staff-heading">{session ? (session.role === "volunteer" ? messages.volunteer : messages.admin) : messages.title}</h2>
        {session && (session.role === "volunteer" || session.verified) && (
          <div className="invite__form mfa__actions">
            <button type="button" className="mfa__secondary" onClick={signOut}>{messages.signOut}</button>
          </div>
        )}
      </div>
      {session ? (
        <>
          {session.role === "volunteer" && (
            <EventVolunteers projectUrl={projectUrl} headers={authHeaders(session.accessToken)} admin={false} />
          )}
          {session.role === "admin" && (session.verified ? (
            <EventVolunteers projectUrl={projectUrl} headers={authHeaders(session.accessToken)} admin />
          ) : (
            <AdminMfa
              projectUrl={projectUrl}
              headers={authHeaders(session.accessToken)}
              authenticators={session.authenticators}
              onSignOut={signOut}
              onVerified={(accessToken) => setSession((current) =>
                current === session ? { ...current, accessToken, verified: true } : current)}
            />
          ))}
        </>
      ) : (
        <form className="invite__form" onSubmit={signIn}>
          <label htmlFor="sign-in-role">{messages.role}</label>
          <div className="event-select">
            <select id="sign-in-role" name="role" defaultValue="" required disabled={busy}>
              <option value="" disabled>{messages.chooseRole}</option>
              <option value="admin">{messages.admin}</option>
              <option value="volunteer">{messages.volunteer}</option>
            </select>
          </div>
          <label htmlFor="staff-email">{messages.email}</label>
          <input id="staff-email" name="email" type="email" autoComplete="username" required disabled={busy} />
          <label htmlFor="staff-password">{messages.password}</label>
          <input id="staff-password" name="password" type="password" autoComplete="current-password" required disabled={busy} />
          {error && <p role="alert">{error}</p>}
          <button disabled={busy}>{busy ? messages.signingIn : messages.signIn}</button>
        </form>
      )}
    </section>
  );
}
