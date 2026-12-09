import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { dateRange, formatPassCode } from "../../../packages/shared/passEmail";
import { copy } from "./copy";

const messages = copy.pass;
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const apiKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

type Pass =
  | { status: "valid" | "inactive"; name: string; participant_code: string; event: string; venue: string | null;
    start_date: string | null; end_date: string | null; sessions: string[] }
  | { status: "replaced" | "invalid" | "rate_limited" };

export function readPassToken(pathname: string) {
  return /^\/p\/([0-9A-Za-z-]{10,64})\/?$/.exec(pathname)?.[1];
}

export function PassPage({ token }: { token: string }) {
  const [pass, setPass] = useState<Pass>();
  const [failed, setFailed] = useState(false);
  const [qr, setQr] = useState("");

  useEffect(() => {
    let active = true;
    fetch(new URL("/functions/v1/pass", supabaseUrl), {
      method: "POST", cache: "no-store",
      headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    }).then(async (response) => {
      const result = await response.json() as Pass;
      if (!("status" in result)) throw new Error("Unexpected response");
      if (active) setPass(result);
    }).catch(() => { if (active) setFailed(true); });
    // The QR always encodes the canonical link, whatever case or separators the address bar shows.
    void QRCode.toDataURL(`${window.location.origin}/p/${token.replace(/-/g, "").toUpperCase()}`,
      { errorCorrectionLevel: "Q", margin: 4, width: 600, color: { dark: "#000000", light: "#ffffff" } })
      .then((url) => { if (active) setQr(url); });
    return () => { active = false; };
  }, [token]);

  if (failed) return <p role="alert">{messages.error}</p>;
  if (!pass) return <p role="status">{messages.loading}</p>;
  if (pass.status !== "valid" && pass.status !== "inactive") {
    return <p role="alert">{pass.status === "replaced" ? messages.replaced
      : pass.status === "rate_limited" ? messages.rateLimited : messages.invalid}</p>;
  }

  const dates = dateRange(pass.start_date, pass.end_date);
  return (
    <section className="pass" aria-labelledby="pass-heading">
      <p>{messages.title} · {pass.event}</p>
      <h1 id="pass-heading">{pass.name}</h1>
      <p className="mono">{pass.participant_code}</p>
      {pass.status === "inactive" ? <p role="alert">{messages.inactive}</p> : (
        <>
          <p>{messages.show}</p>
          {qr && <img className="pass__qr" src={qr} width={300} height={300} alt={`QR ${pass.participant_code}`} />}
          <p>{messages.code}<br /><strong className="mono pass__code">{formatPassCode(token.replace(/-/g, "").toUpperCase())}</strong></p>
        </>
      )}
      {[dates, pass.venue].filter(Boolean).length > 0 && <p>{[dates, pass.venue].filter(Boolean).join(" · ")}</p>}
      {!!pass.sessions.length && <p>{messages.sessions}: {pass.sessions.join(", ")}</p>}
    </section>
  );
}
