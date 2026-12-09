// Amazon SNS message signature verification (plan §10.3: ses-events has verify_jwt = false, so it
// must prove each message came from SNS). WebCrypto only, so it runs in Deno, Node and Vitest.

export type SnsMessage = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string; TopicArn: string; Message: string; Timestamp: string;
  SignatureVersion: "1" | "2"; Signature: string; SigningCertURL: string;
  Subject?: string; SubscribeURL?: string; Token?: string;
};

/** Only certificates and confirmation links on an SNS endpoint are trusted. */
export function isSnsUrl(value: string, pathSuffix?: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname)
      && !url.username && !url.password && !url.port && (!pathSuffix || url.pathname.endsWith(pathSuffix));
  } catch {
    return false;
  }
}

export function parseSnsMessage(value: unknown): SnsMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const message = value as Record<string, unknown>;
  const text = (key: string) => typeof message[key] === "string";
  if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(message.Type as string)) return undefined;
  if (!["MessageId", "TopicArn", "Message", "Timestamp", "Signature", "SigningCertURL"].every(text)) return undefined;
  if (message.SignatureVersion !== "1" && message.SignatureVersion !== "2") return undefined;
  if (message.Type !== "Notification" && !(text("SubscribeURL") && text("Token"))) return undefined;
  return message as unknown as SnsMessage;
}

/** The canonical string SNS signs: selected keys in a fixed order, each as "Key\nValue\n". */
export function stringToSign(message: SnsMessage) {
  const keys = message.Type === "Notification"
    ? ["Message", "MessageId", ...(message.Subject !== undefined ? ["Subject"] : []), "Timestamp", "TopicArn", "Type"]
    : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys.map((key) => `${key}\n${message[key as keyof SnsMessage]}\n`).join("");
}

// Minimal DER walker: enough to pull SubjectPublicKeyInfo out of an X.509 certificate.
function readTlv(bytes: Uint8Array, offset: number) {
  const tag = bytes[offset];
  let length = bytes[offset + 1];
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 4) throw new Error("Unsupported DER length");
    length = 0;
    for (let index = 0; index < count; index++) length = length * 256 + bytes[offset + 2 + index];
    header += count;
  }
  if (offset + header + length > bytes.length) throw new Error("Truncated DER");
  return { tag, start: offset, contentStart: offset + header, end: offset + header + length };
}

function children(bytes: Uint8Array, node: { contentStart: number; end: number }) {
  const items = [];
  for (let offset = node.contentStart; offset < node.end;) {
    const item = readTlv(bytes, offset);
    items.push(item);
    offset = item.end;
  }
  return items;
}

export function publicKeyFromPem(pem: string) {
  const body = pem.match(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/)?.[1];
  if (!body) throw new Error("Not a certificate");
  const der = Uint8Array.from(atob(body.replace(/\s+/g, "")), (character) => character.charCodeAt(0));
  const certificate = readTlv(der, 0);
  const tbs = children(der, certificate)[0];
  const fields = children(der, tbs);
  const spki = fields[fields[0].tag === 0xa0 ? 6 : 5];
  if (!spki || spki.tag !== 0x30) throw new Error("No public key");
  return der.slice(spki.start, spki.end);
}

export async function verifySnsSignature(message: SnsMessage, certificatePem: string) {
  const key = await crypto.subtle.importKey("spki", publicKeyFromPem(certificatePem),
    { name: "RSASSA-PKCS1-v1_5", hash: message.SignatureVersion === "1" ? "SHA-1" : "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(atob(message.Signature), (character) => character.charCodeAt(0));
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(stringToSign(message)));
}

/** SES event publishing (eventType) and identity notifications (notificationType) both map here. */
export function sesFeedback(message: string) {
  const event = JSON.parse(message) as {
    eventType?: string; notificationType?: string; mail?: { messageId?: string };
    bounce?: { bounceType?: string };
  };
  const type = event.eventType ?? event.notificationType;
  const messageId = event.mail?.messageId;
  if (!messageId || !type || !["Bounce", "Complaint", "Delivery"].includes(type)) return undefined;
  return { messageId, type: type as "Bounce" | "Complaint" | "Delivery", bounceType: event.bounce?.bounceType ?? null };
}
