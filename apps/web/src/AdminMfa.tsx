import { useState, type FormEvent } from "react";
import { copy } from "./copy";
import type { AuthTokens } from "./accessSession";

export type Authenticator = {
  id: string;
  factor_type: string;
  status: string;
};

type Props = {
  projectUrl: string;
  headers: HeadersInit;
  authenticators: Authenticator[];
  onVerified: (tokens: AuthTokens) => void;
  onSignOut: () => void;
};

const messages = copy.access;

export function AdminMfa({ projectUrl, headers, authenticators, onVerified, onSignOut }: Props) {
  const factor = authenticators.find((item) => item.factor_type === "totp" && item.status === "verified");
  const [enrollment, setEnrollment] = useState<{ id: string; secret: string; qrCode?: string }>();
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
      const result = await post<{ id: string; totp: { secret: string; qr_code?: string } }>(
        "/auth/v1/factors", { factor_type: "totp", issuer: copy.appName },
      );
      setEnrollment({
        id: result.id,
        secret: result.totp.secret,
        qrCode: result.totp.qr_code
          ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.totp.qr_code)}`
          : undefined,
      });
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
    const id = enrollment?.id ?? factor?.id;
    const code = values.get("code");
    if (typeof id !== "string" || typeof code !== "string" || !/^\d{6}$/.test(code)) return;
    setBusy(true);
    setError("");
    try {
      const path = `/auth/v1/factors/${encodeURIComponent(id)}`;
      const challenge = await post<{ id: string }>(`${path}/challenge`, {});
      const session = await post<AuthTokens>(`${path}/verify`, { challenge_id: challenge.id, code });
      if (!session.access_token || !session.refresh_token || !Number.isFinite(session.expires_in) || session.expires_in <= 0) throw new Error("Missing verified session");
      const verifiedHeaders = new Headers(headers);
      verifiedHeaders.set("Authorization", `Bearer ${session.access_token}`);
      const allowed = await post<boolean>("/rest/v1/rpc/can_access_admin", {}, verifiedHeaders);
      if (allowed !== true) throw new Error("No active admin access");
      form.reset();
      setEnrollment(undefined);
      onVerified(session);
    } catch {
      setError(messages.mfaError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="invite__form mfa">
      <h3>{messages.mfaTitle}</h3>
      {enrollment && (
        <div className="mfa__setup">
          {enrollment.qrCode && (
            <>
              <p>{messages.mfaSetup}</p>
              <img className="mfa__qr" src={enrollment.qrCode} alt={messages.mfaQrAlt} width={232} height={232} />
            </>
          )}
          <details className="mfa__manual" open={!enrollment.qrCode}>
            <summary>{messages.mfaManual}</summary>
            <p>{messages.mfaKeyHint}</p>
            <code>{enrollment.secret}</code>
          </details>
        </div>
      )}
      {factor || enrollment ? (
        <form className="invite__form" onSubmit={verify}>
          <label htmlFor="mfa-code">{messages.mfaCode}</label>
          <input id="mfa-code" name="code" inputMode="numeric" autoComplete="one-time-code"
            pattern="[0-9]{6}" maxLength={6} required disabled={busy} />
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{messages.mfaVerify}</button>
            <button type="button" className="mfa__secondary" onClick={onSignOut} disabled={busy}>{messages.signOut}</button>
          </div>
        </form>
      ) : (
        <div className="mfa__actions">
          <button type="button" onClick={enroll} disabled={busy}>{messages.mfaStart}</button>
          <button type="button" className="mfa__secondary" onClick={onSignOut} disabled={busy}>{messages.signOut}</button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
