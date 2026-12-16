import { join } from "node:path";

const root = import.meta.dir;
const port = Number(process.env.FIXTURE_PORT ?? 4173);
const hostname = "127.0.0.1";

const server = Bun.serve({
  hostname,
  port,
  async fetch(request) {
    const url = new URL(request.url);
    let path = url.pathname === "/" ? "/index.html" : url.pathname;
    if (path.includes("..")) return new Response("bad request", { status: 400 });
    const file = Bun.file(join(root, path));
    if (await file.exists()) {
      return new Response(file, {
        headers: { "cache-control": "no-store" },
      });
    }
    return new Response("not found", { status: 404 });
  },
});

console.log(`fixture site listening on http://${hostname}:${server.port}`);
