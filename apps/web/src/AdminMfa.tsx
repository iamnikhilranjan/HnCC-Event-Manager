import { useState, type FormEvent } from "react";
import { copy } from "./copy";

export type Authenticator = {
  id: string;
  factor_type: string;
  status: string;
  friendly_name?: string;
};

type Props = {
  projectUrl: string;
  headers: HeadersInit;
  authenticators: Authenticator[];
  onVerified: (accessToken: string) => void;
};

const messages = copy.staff;

export function AdminMfa({ projectUrl, headers, authenticators, onVerified }: Props) {
  const factors = authenticators.filter((item) => item.factor_type === "totp" && item.status === "verified");
  const [enrollment, setEnrollment] = useState<{ id: string; secret: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function post<T>(path: string, body: object, requestHeaders = headers): Promise<T> {
    const response = await fetch(new URL(path, projectUrl), {
      method: "POST",
      headers: requestHeaders,
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Authentication request failed");
    return response.json();
  }

  async function enroll() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await post<{ id: string; totp: { secret: string } }>(
        "/auth/v1/factors", { factor_type: "totp" },
      );
      setEnrollment({ id: result.id, secret: result.totp.secret });
    } catch {
      setError(messages.unavailable);
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const id = enrollment?.id ?? values.get("factor");
    const code = values.get("code");
    if (typeof id !== "string" || typeof code !== "string" || !/^\d{6}$/.test(code)) return;
    setBusy(true);
    setError("");
    try {
      const path = `/auth/v1/factors/${encodeURIComponent(id)}`;
      const challenge = await post<{ id: string }>(`${path}/challenge`, {});
      const session = await post<{ access_token: string }>(`${path}/verify`, { challenge_id: challenge.id, code });
      if (!session.access_token) throw new Error("Missing verified session");
      const verifiedHeaders = new Headers(headers);
      verifiedHeaders.set("Authorization", `Bearer ${session.access_token}`);
      const allowed = await post<boolean>("/rest/v1/rpc/can_access_admin", {}, verifiedHeaders);
      if (allowed !== true) throw new Error("No active admin access");
      form.reset();
      setEnrollment(undefined);
      onVerified(session.access_token);
    } catch {
      setError(messages.mfaError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="invite__form">
      <h3>{messages.mfaTitle}</h3>
      {enrollment && <p>{messages.mfaSetup} <code>{enrollment.secret}</code></p>}
      {factors.length || enrollment ? (
        <form className="invite__form" onSubmit={verify}>
          {!enrollment && (
            <select name="factor" aria-label={messages.mfaTitle} disabled={busy}>
              {factors.map((factor, index) => (
                <option key={factor.id} value={factor.id}>{factor.friendly_name ?? `${messages.mfaTitle} ${index + 1}`}</option>
              ))}
            </select>
          )}
          <label htmlFor="mfa-code">{messages.mfaCode}</label>
          <input id="mfa-code" name="code" inputMode="numeric" autoComplete="one-time-code"
            pattern="[0-9]{6}" maxLength={6} required disabled={busy} />
          <button disabled={busy}>{messages.mfaVerify}</button>
        </form>
      ) : (
        <button onClick={enroll} disabled={busy}>{messages.mfaStart}</button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
