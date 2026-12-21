import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';

// Prototype screens. server.ts registers them only in demo mode.
export function registerDemoRoutes(app: FastifyInstance) {
  for (const [url, file, type] of [
    ['/', 'index.html', 'text/html'],
    ['/admin', 'admin.html', 'text/html'],
    ['/style.css', 'style.css', 'text/css'],
  ] as const) {
    const body = readFileSync(new URL(`../demo/${file}`, import.meta.url), 'utf-8');
    app.get(url, async (_request, reply) => reply.type(`${type}; charset=utf-8`).send(body));
  }
}
