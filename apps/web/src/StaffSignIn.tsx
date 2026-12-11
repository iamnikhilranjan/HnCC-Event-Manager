import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { copy } from "./copy";
import { EventVolunteers } from "./EventVolunteers";
import { Scanner } from "./Scanner";
import { AdminMfa } from "./AdminMfa";
import {
  accessSession, authHeaders, projectUrl, refreshAccess, rememberedToken,
  rememberToken, requestTokens, revokeSession, type AccessSession, type AuthTokens,
} from "./accessSession";

const messages = copy.access;

/** `hero` (club name and app title) shows only on the sign-in screen, not once signed in. */
export function StaffSignIn({ hero }: { hero?: ReactNode } = {}) {
  const [session, setSession] = useState<AccessSession | null>(null);
  const [restoring, setRestoring] = useState(() => !!rememberedToken());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);

  const restore = useCallback(async () => {
    const token = rememberedToken();
    if (!token) return;
    const attempt = ++generation.current;
    setRestoring(true);
    setError("");
    try {
      const restored = await refreshAccess(token);
      if (attempt !== generation.current) return;
      rememberToken(restored?.refreshToken);
      setSession(restored);
    } catch {
      if (attempt === generation.current) setError(messages.restoreFailed);
    } finally {
      if (attempt === generation.current) setRestoring(false);
    }
  }, []);

  useEffect(() => {
    void restore();
    return () => { generation.current++; };
  }, [restore]);

  useEffect(() => {
    if (!session) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function renew(current: AccessSession) {
      try {
        const renewed = await refreshAccess(rememberedToken() ?? current.refreshToken);
        if (!active) return;
        rememberToken(renewed?.refreshToken);
        setSession(renewed);
      } catch {
        if (!active) return;
        if (Date.now() >= current.expiresAt) {
          setSession(null);
          setError(messages.restoreFailed);
        } else {
          timer = setTimeout(() => void renew(current), Math.min(30_000, current.expiresAt - Date.now()));
        }
      }
    }
    timer = setTimeout(() => void renew(session), Math.max(1_000, session.expiresAt - Date.now() - 60_000));
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [session]);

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
      const credentials = await requestTokens("password", { email: email.trim(), password });
      if ([400, 401, 422].includes(credentials.status)) {
        // Deliberately generic, including for deactivated (banned) accounts: Auth reports a ban
        // even when the password is wrong, so naming it would reveal which staff emails exist.
        setError(messages.invalid);
        return;
      }
      if (credentials.status === 429) {
        setError(messages.rateLimited);
        return;
      }
      if (!credentials.ok) throw new Error("Authentication failed");

      const auth: AuthTokens = await credentials.json();
      accessToken = auth.access_token;
      const next = await accessSession(auth);
      if (!next || next.role !== selectedRole) {
        await revokeSession(accessToken);
        setError(next ? messages.wrongRole : messages.noAccess);
        return;
      }
      form.reset();
      rememberToken(next.refreshToken);
      setSession(next);
    } catch {
      if (accessToken) await revokeSession(accessToken);
      setError(messages.unavailable);
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    if (!session) return;
    generation.current++;
    rememberToken();
    setSession(null);
    void revokeSession(session.accessToken);
  }

  return (
    <>
    {!session && hero}
    <section className="staff" aria-labelledby="staff-heading">
      <div className="staff__heading">
        <h2 id="staff-heading">{session ? (session.role === "volunteer" ? messages.volunteer : messages.admin) : messages.title}</h2>
        {session && (session.role === "volunteer" || session.verified) && (
          <div className="invite__form mfa__actions">
            <button type="button" className="mfa__secondary" onClick={signOut}>{messages.signOut}</button>
          </div>
        )}
      </div>
      {restoring ? <p role="status">{messages.restoring}</p> : session ? (
        <>
          {session.role === "volunteer" && (
            <Scanner projectUrl={projectUrl} headers={authHeaders(session.accessToken)} />
          )}
          {session.role === "admin" && (session.verified ? (
            <EventVolunteers projectUrl={projectUrl} headers={authHeaders(session.accessToken)} admin />
          ) : (
            <AdminMfa
              projectUrl={projectUrl}
              headers={authHeaders(session.accessToken)}
              authenticators={session.authenticators}
              onSignOut={signOut}
              onVerified={(tokens) => {
                rememberToken(tokens.refresh_token);
                setSession({
                  ...session, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
                  expiresAt: Date.now() + tokens.expires_in * 1_000, verified: true,
                });
              }}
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
          {error === messages.restoreFailed && (
            <button type="button" onClick={() => void restore()}>{messages.tryRestore}</button>
          )}
          <button disabled={busy}>{busy ? messages.signingIn : messages.signIn}</button>
          <small className="sign-in__forgot">{messages.forgot}</small>
        </form>
      )}
    </section>
    </>
  );
}
