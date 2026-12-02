import { fileURLToPath } from "node:url";

export const httpConfig = {
  host: "127.0.0.1",
  port: 3000,
  maxBodyBytes: 1024 * 1024,
  requestTimeoutMs: 9_000,
  /** The built web app (setup and access pages), served from the same origin. */
  webRoot: fileURLToPath(new URL("../../../web/dist/", import.meta.url)),
} as const;
