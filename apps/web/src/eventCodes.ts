// The URL name (slug) and short code (participant-code prefix) are made from the event name,
// so admins only type the name. Both must be unique across every event, archived ones included.

export function slugFor(name: string, taken: Iterable<string>) {
  const used = new Set(taken);
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70).replace(/-$/, "") || "event";
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** "Code Camp 2K26" and "CodeCamp 2026" → CC26; "Hackathon" → HAC. 2–6 letters and digits. */
export function prefixFor(name: string, taken: Iterable<string>) {
  const used = new Set([...taken].map((value) => value.toUpperCase()));
  const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);
  let base = words.map((word) => /\d/.test(word) ? word.replace(/\D/g, "").slice(-2) : word[0]).join("").toUpperCase().slice(0, 4);
  if (base.length < 2) base = name.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 3);
  if (base.length < 2) base = "EV";
  if (!used.has(base)) return base;
  const suffixes = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  for (const a of suffixes) if (!used.has(`${base}${a}`)) return `${base}${a}`;
  for (const a of suffixes) for (const b of suffixes) if (!used.has(`${base}${a}${b}`.slice(0, 6))) return `${base}${a}${b}`.slice(0, 6);
  return `${base.slice(0, 2)}${Date.now().toString(36).toUpperCase().slice(-4)}`;
}
