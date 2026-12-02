// Serves the mock API from the Vite dev server, so `npm run dev -w web` needs no Bluff server.
import type { Plugin } from "vite";
import { createMockApi } from "./api.ts";

export function mockApi(): Plugin {
  return {
    name: "bluff-mock-api",
    apply: "serve",
    configureServer(server) {
      const api = createMockApi();
      server.middlewares.use("/api", (req, res) => {
        const { status, body } = api(req.method ?? "GET", `/api${req.url ?? ""}`, req.headers.authorization ?? null);
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(body));
      });
    },
  };
}
