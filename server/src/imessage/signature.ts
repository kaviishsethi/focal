// messages.dev signs each delivery: X-Webhook-Signature is the lowercase hex HMAC-SHA256 of
// `${X-Webhook-Timestamp}.${rawBody}` under the webhook's secret, and the timestamp is Unix ms.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

const timestampToleranceMs = 5 * 60_000;

export function webhookSecret(): string {
  const secret = process.env.MESSAGES_DEV_WEBHOOK_SECRET?.trim();
  if (!secret) throw new Error("MESSAGES_DEV_WEBHOOK_SECRET is required");
  return secret;
}

export function verifySignature(secret: string, body: Buffer, headers: IncomingHttpHeaders, now = Date.now()): boolean {
  const timestamp = headers["x-webhook-timestamp"];
  const signature = headers["x-webhook-signature"];
  if (typeof timestamp !== "string" || !/^\d{1,16}$/.test(timestamp) || typeof signature !== "string"
    || !/^[0-9a-f]{64}$/.test(signature) || Math.abs(now - Number(timestamp)) > timestampToleranceMs) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
