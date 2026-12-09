// Scanner rules from plan §8.4 that do not need a camera, kept pure so they are unit tested.

/** Crockford base32 normalisation, matching public.normalise_pass_token. */
export function normaliseToken(value: string) {
  return value.replace(/[^0-9A-Za-z]/g, "").toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0");
}

export const isFullToken = (value: string) => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(normaliseToken(value));

/** A QR must be https://<this app's host>/p/<token>; anything else is "not an HnCC pass". */
export function tokenFromQr(text: string, appOrigin: string) {
  try {
    const url = new URL(text.trim());
    const app = new URL(appOrigin);
    const local = app.hostname === "localhost" || app.hostname === "127.0.0.1";
    if (url.host !== app.host || (url.protocol !== "https:" && !(local && url.protocol === app.protocol))) return undefined;
    const match = /^\/p\/([0-9A-Za-z-]{26,40})\/?$/.exec(url.pathname);
    return match && isFullToken(match[1]) ? normaliseToken(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

type Attempt = { token: string; id: string; at: number; recorded: boolean };

/**
 * Keeps the same client_scan_id when the same pass is retried within 2 minutes after a
 * "Not recorded" (the first request may have reached the server; the retry then replays the truth).
 * Any other scan gets a fresh id, so a second scan of a checked-in pass shows "Already checked in".
 */
export class ScanIds {
  private attempts: Attempt[] = [];
  constructor(private readonly newId: () => string = () => crypto.randomUUID(), private readonly now = () => Date.now()) {}

  idFor(token: string) {
    const time = this.now();
    this.attempts = this.attempts.filter((attempt) => time - attempt.at < 120_000);
    const retry = this.attempts.find((attempt) => attempt.token === token && !attempt.recorded);
    if (retry) return retry.id;
    const attempt = { token, id: this.newId(), at: time, recorded: false };
    this.attempts.push(attempt);
    return attempt.id;
  }

  /** The server answered (whatever the verdict): the next scan of this pass is a new scan. */
  settled(id: string) {
    for (const attempt of this.attempts) if (attempt.id === id) attempt.recorded = true;
  }
}

/** Ignore the same decoded token for 3 seconds so one QR held in view is not submitted twice. */
export class Debounce {
  private last?: { token: string; at: number };
  constructor(private readonly windowMs = 3000, private readonly now = () => Date.now()) {}
  accept(token: string) {
    const time = this.now();
    if (this.last && this.last.token === token && time - this.last.at < this.windowMs) return false;
    this.last = { token, at: time };
    return true;
  }
}

/** True when `version` is older than `minimum` (dotted numbers, e.g. 0.5.0). */
export function isOutdated(version: string, minimum: string | null | undefined) {
  if (!minimum) return false;
  const a = version.split(".").map(Number), b = minimum.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference < 0;
  }
  return false;
}
