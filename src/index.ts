import { getArchiveStats, getItemById, searchItems } from "./db.ts";
import { getProviderStatuses, runAgentTurn } from "./harness.ts";
import type { ChatRequestBody, Env } from "./types.ts";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health" && request.method === "GET") {
      try {
        const stats = await getArchiveStats(env.DB);
        const providers = getProviderStatuses(env);
        const hasLiveKey = providers.some((p) => p.configured);
        return jsonResponse({
          ok: true,
          stats,
          providers,
          defaultMode: hasLiveKey ? "live" : "demo",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return jsonResponse(
          {
            ok: false,
            error: message,
            hint: "Run `npm run db:setup:local` to create and seed the local D1 database.",
          },
          500,
        );
      }
    }

    if (url.pathname === "/api/items" && request.method === "GET") {
      try {
        const query = url.searchParams.get("q") || undefined;
        const licenseParam = url.searchParams.get("license") || "all";
        const license =
          licenseParam === "cc0" || licenseParam === "ccby" ? licenseParam : "all";
        const category = url.searchParams.get("category") || "all";
        const limit = Number(url.searchParams.get("limit") || "50");

        const items = await searchItems(env.DB, { query, license, category, limit });
        return jsonResponse({ items, count: items.length });
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : String(err) },
          500,
        );
      }
    }

    if (url.pathname.startsWith("/api/items/") && request.method === "GET") {
      const id = decodeURIComponent(url.pathname.slice("/api/items/".length));
      const item = await getItemById(env.DB, id);
      if (!item) return jsonResponse({ error: "Item not found" }, 404);
      return jsonResponse({ item });
    }

    if (url.pathname === "/api/chat" && request.method === "POST") {
      let body: ChatRequestBody;
      try {
        body = (await request.json()) as ChatRequestBody;
      } catch {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }

      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();

      const emit = (event: string, data: unknown) => {
        const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        writer.write(encoder.encode(chunk)).catch(() => {
          // Client disconnected
        });
      };

      // Run the agent turn asynchronously while streaming SSE events to the browser
      (async () => {
        try {
          await runAgentTurn(env, body, emit);
        } catch (err) {
          emit("error", { message: err instanceof Error ? err.message : String(err) });
        } finally {
          await writer.close().catch(() => {});
        }
      })();

      return new Response(readable, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // Serve static web UI assets from ./public
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
