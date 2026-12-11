import { useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { formatDate } from "./certificate/tokens";

const messages = copy.verify;
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const apiKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
type Result =
  | { status: "valid" | "revoked" | "superseded"; name: string; event: string; issue_date: string }
  | { status: "not_found" | "rate_limited" | "error" };

export function isVerifyPath(pathname: string) {
  return /^\/verify(\/[^/]*)?\/?$/.test(pathname);
}

/** Public certificate check (plan §14.7): /verify and /verify/<reference>. */
export function VerifyPage({ pathname }: { pathname: string }) {
  const initial = decodeURIComponent(/^\/verify\/([^/]+)/.exec(pathname)?.[1] ?? "");
  const [ref, setRef] = useState(initial);
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);

  async function check(value: string) {
    const clean = value.trim().toUpperCase();
    if (!clean) return;
    setBusy(true);
    try {
      const response = await fetch(new URL("/functions/v1/verify-certificate", supabaseUrl), {
        method: "POST", cache: "no-store",
        headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ref: clean }),
      });
      setResult(response.status === 429 ? { status: "rate_limited" } : response.ok ? await response.json() : { status: "error" });
      if (window.location.pathname !== `/verify/${clean}`) window.history.replaceState(null, "", `/verify/${clean}`);
    } catch {
      setResult({ status: "error" });
    } finally {
      setBusy(false);
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initial) void check(initial); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void check(ref);
  }

  return (
    <section className="verify">
      <h1>{messages.title}</h1>
      <p>{messages.intro}</p>
      <form className="invite__form" onSubmit={submit}>
        <label htmlFor="verify-ref">{messages.label}</label>
        <input id="verify-ref" className="mono" value={ref} maxLength={40} autoComplete="off" spellCheck={false}
          placeholder="HNCC-XXXX-XXXX-XXXX" onChange={(event) => setRef(event.target.value)} />
        <button disabled={busy || !ref.trim()}>{busy ? messages.checking : messages.check}</button>
      </form>
      {result && (
        <div className="verify__result" role="status">
          {result.status === "valid" || result.status === "revoked" || result.status === "superseded" ? (
            <>
              <p className={`verify__status is-${result.status}`}>
                {result.status === "valid" ? `✓ ${messages.valid}` : result.status === "revoked" ? messages.revoked : messages.superseded}
              </p>
              <dl className="participant-profile__details">
                <div><dt>{messages.holder}</dt><dd>{result.name}</dd></div>
                <div><dt>{messages.event}</dt><dd>{result.event}</dd></div>
                <div><dt>{messages.issued}</dt><dd>{formatDate(result.issue_date)}</dd></div>
              </dl>
            </>
          ) : (
            <p role="alert">{result.status === "not_found" ? messages.notFound : result.status === "rate_limited" ? messages.rateLimited : messages.error}</p>
          )}
        </div>
      )}
    </section>
  );
}
