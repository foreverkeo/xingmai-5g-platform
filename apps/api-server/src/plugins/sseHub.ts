import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { SSE_CHANNEL } from "@xingmai/dispatch-worker";

export function registerSseHub(app: FastifyInstance, redisUrl?: string): { close: () => Promise<void> } {
  const clients = new Set<{ write: (chunk: string) => void; end: () => void }>();
  const subscriber = new Redis(redisUrl ?? process.env.REDIS_URL ?? "redis://127.0.0.1:6379", {
    maxRetriesPerRequest: null,
  });

  subscriber.subscribe(SSE_CHANNEL).catch((err) => {
    app.log.error({ err }, "SSE Redis subscribe failed");
  });

  subscriber.on("message", (_channel, message) => {
    const frame = `data: ${message}\n\n`;
    for (const client of clients) {
      try {
        client.write(frame);
      } catch {
        clients.delete(client);
      }
    }
  });

  app.get("/api/internal/events/stream", async (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    reply.raw.write(
      `data: ${JSON.stringify({ type: "CONNECTED", timestamp: new Date().toISOString(), payload: { ok: true } })}\n\n`
    );

    const client = {
      write: (chunk: string) => reply.raw.write(chunk),
      end: () => reply.raw.end(),
    };
    clients.add(client);

    const keepAlive = setInterval(() => {
      try {
        reply.raw.write(": ping\n\n");
      } catch {
        clearInterval(keepAlive);
        clients.delete(client);
      }
    }, 15000);

    req.raw.on("close", () => {
      clearInterval(keepAlive);
      clients.delete(client);
    });

    return reply;
  });

  return {
    close: async () => {
      for (const c of clients) {
        try {
          c.end();
        } catch {
          // ignore
        }
      }
      clients.clear();
      await subscriber.quit();
    },
  };
}
