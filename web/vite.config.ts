import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(({ mode }) => {
  // Dev server and builds on this machine: take the public Privy app ID from the repo's .env when
  // VITE_PRIVY_APP_ID isn't set, so a built /setup is never "focal isn't set up here." Tests never
  // read it. loadEnv's prefix filter means no other key in that file is read.
  if (!process.env.VITE_PRIVY_APP_ID && !process.env.VITEST && !process.env.FOCAL_MOCK) {
    const appId = loadEnv(mode, repoRoot, "PRIVY_APP_ID").PRIVY_APP_ID;
    if (appId) process.env.VITE_PRIVY_APP_ID = appId;
  }
  return {
    plugins: [react()],
    server: { fs: { allow: [repoRoot] } },
    test: {
      environment: "jsdom",
      setupFiles: ["test/setup.ts"],
      env: { TZ: "UTC" },
    },
  };
});
