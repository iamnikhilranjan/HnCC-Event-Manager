import { useState, type FormEvent } from "react";
import { copy } from "./copy";

export type Invitation = { tokenHash?: string; accessToken?: string; type?: "invite" | "recovery" };

export function readInvitation(location: Pick<Location, "pathname" | "hash">): Invitation | undefined {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const type = fragment.get("type");
  if (fragment.has("error_code")) return {};
  if (type === "invite" || type === "recovery") {
    const accessToken = fragment.get("access_token");
    if (accessToken) return { accessToken };
  }
  if (location.pathname === "/accept-invite") {
    return {
      tokenHash: fragment.get("token_hash") || undefined,
      type: type === "recovery" ? "recovery" : "invite",
    };
  }
}

const messages = copy.invite;
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const apiKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export function Invite({ invitation }: { invitation: Invitation }) {
  const [accessToken, setAccessToken] = useState(invitation.accessToken);
  const [state, setState] = useState<"ready" | "saving" | "complete" | "expired">(
    invitation.accessToken || invitation.tokenHash ? "ready" : "expired",
  );
  const [error, setError] = useState("");

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    if (state !== "ready" || typeof password !== "string") return;
    setError("");
    setState("saving");

    try {
      if (!supabaseUrl || !apiKey) throw new Error("Missing Auth configuration");
      const headers = { apikey: apiKey, "Content-Type": "application/json" };
      let token = accessToken;
      if (!token) {
        const verification = await fetch(new URL("/auth/v1/verify", supabaseUrl), {
          method: "POST",
          headers,
          body: JSON.stringify({ token_hash: invitation.tokenHash, type: invitation.type ?? "invite" }),
        });
        if (verification.status === 400 || verification.status === 401 || verification.status === 403) {
          setState("expired");
          return;
        }
        if (!verification.ok) throw new Error("Invitation verification failed");
        const session: { access_token?: string } = await verification.json();
        if (!session.access_token) throw new Error("Invitation session missing");
        token = session.access_token;
        setAccessToken(token);
      }

      const response = await fetch(new URL("/auth/v1/user", supabaseUrl), {
        method: "PUT",
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ password }),
      });
      if (response.status === 401 || response.status === 403) {
        setAccessToken(undefined);
        setState("expired");
        return;
      }
      if (!response.ok) {
        const failure: { error_code?: string; code?: string } = await response.json();
        if ((failure.error_code ?? failure.code) !== "weak_password") {
          throw new Error("Password update failed");
        }
        setError(messages.rejected);
        setState("ready");
        return;
      }
      form.reset();
      setAccessToken(undefined);
      setState("complete");
    } catch {
      setError(messages.failed);
      setState("ready");
    }
  }

  return (
    <section className="invite">
      <h1>{messages.title}</h1>
      {state === "expired" && <p role="alert">{messages.expired}</p>}
      {state === "complete" && (
        <>
          <p role="status">{messages.success}</p>
          <p><a className="invite__sign-in" href="/">{messages.signIn}</a></p>
        </>
      )}
      {(state === "ready" || state === "saving") && (
        <form className="invite__form" onSubmit={accept}>
          <label htmlFor="invite-password">{messages.password}</label>
          <input type="password" id="invite-password" name="password" autoComplete="new-password"
            minLength={12} required aria-describedby="invite-password-hint" disabled={state === "saving"} />
          <small id="invite-password-hint">{messages.hint}</small>
          {error && <p role="alert">{error}</p>}
          <button disabled={state === "saving"}>
            {state === "saving" ? messages.saving : messages.submit}
          </button>
        </form>
      )}
    </section>
  );
}
