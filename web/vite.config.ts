import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { mockApi } from "./mock/vite.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(({ command, mode }) => {
  // Local runs only: take the public Privy app ID from the repo's .env when VITE_PRIVY_APP_ID
  // isn't set. loadEnv's prefix filter means no other key in that file is read.
  if (command === "serve" && !process.env.VITE_PRIVY_APP_ID && !process.env.VITEST) {
    const appId = loadEnv(mode, repoRoot, "PRIVY_APP_ID").PRIVY_APP_ID;
    if (appId) process.env.VITE_PRIVY_APP_ID = appId;
  }
  return {
    plugins: [react(), mockApi()],
    server: { fs: { allow: [repoRoot] } },
    test: {
      environment: "jsdom",
      setupFiles: ["test/setup.ts"],
      env: { TZ: "UTC" },
    },
  };
});
