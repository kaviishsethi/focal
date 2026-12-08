import { fileURLToPath } from "node:url";

const parsedPort = Number(process.env.PORT);

export const httpConfig = {
  host: process.env.HOST?.trim() || "127.0.0.1",
  port: Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000,
  maxBodyBytes: 1024 * 1024,
  requestTimeoutMs: 9_000,
  /** The built web app (setup and access pages), served from the same origin. */
  webRoot: fileURLToPath(new URL("../../../web/dist/", import.meta.url)),
} as const;
