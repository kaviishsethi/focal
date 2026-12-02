import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

const timestampToleranceMs = 5 * 60_000;

export function webhookKey(): Buffer {
  const secret = process.env.LINQ_WEBHOOK_SECRET;
  const encoded = secret?.startsWith("whsec_") ? secret.slice(6) : "";
  const key = Buffer.from(encoded, "base64");
  if (!key.length || key.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new Error("A valid LINQ_WEBHOOK_SECRET is required");
  }
  return key;
}

export function verifySignature(
  key: Buffer, body: Buffer, headers: IncomingHttpHeaders, now = Date.now(),
): boolean {
  const webhookId = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signature = headers["webhook-signature"];
  if (typeof webhookId !== "string" || !webhookId || typeof timestamp !== "string"
    || !/^\d+$/.test(timestamp) || typeof signature !== "string"
    || Math.abs(now - Number(timestamp) * 1_000) > timestampToleranceMs) {
    return false;
  }

  const expected = createHmac("sha256", key).update(`${webhookId}.${timestamp}.`).update(body).digest();
  return signature.split(" ").some((candidate) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(candidate)) return false;
    const received = Buffer.from(candidate.slice(3), "base64");
    return timingSafeEqual(expected, received);
  });
}
