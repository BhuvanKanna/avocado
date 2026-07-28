import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import handler from "./api/claude.js";

/**
 * In production the /api/claude route is a serverless function.
 * In dev we mount the same handler as Vite middleware so there is
 * only ever one copy of the proxy logic to maintain.
 */
function apiRoute(env) {
  return {
    name: "avocado-api",
    configureServer(server) {
      server.middlewares.use("/api/claude", async (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          return res.end("Method not allowed");
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
        } catch {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: "Invalid JSON body" }));
        }
        process.env.ANTHROPIC_API_KEY =
          process.env.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY;
        await handler(
          {
            method: "POST",
            body,
            // Forwarded so the rate limiter can identify the caller in dev.
            headers: req.headers,
            socket: req.socket,
          },
          {
            setHeader(name, value) {
              res.setHeader(name, value);
              return this;
            },
            status(code) {
              res.statusCode = code;
              return this;
            },
            json(payload) {
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(payload));
            },
          }
        );
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return { plugins: [react(), apiRoute(env)], server: { port: 5173 } };
});
