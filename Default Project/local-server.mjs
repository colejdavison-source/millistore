// Run the store on your own computer (needs Node.js 20+):   node local-server.mjs
// Uses the same backend code as Netlify, with data saved in the .local-data folder.
//   Store: http://localhost:8888      Admin: http://localhost:8888/admin
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { handle } from "./lib/app.mjs";
import { fsStore } from "./lib/fs-store.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 8888);
const store = fsStore(process.env.DATA_DIR || path.join(ROOT, ".local-data"));
const env = { ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "" };

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
// same headers netlify.toml adds in production
const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
};

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/uploads/")) {
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : Readable.toWeb(req),
        duplex: "half",
      });
      const response = await handle(request, { store, env, ip: req.socket.remoteAddress });
      const headers = {};
      response.headers.forEach((v, k) => { if (k !== "set-cookie") headers[k] = v; });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) headers["set-cookie"] = cookies;
      res.writeHead(response.status, headers);
      if (response.body && req.method !== "HEAD") Readable.fromWeb(response.body).pipe(res);
      else res.end();
      return;
    }
    let rel = url.pathname === "/" ? "index.html" : url.pathname === "/admin" || url.pathname === "/admin/" ? "admin.html" : decodeURIComponent(url.pathname.slice(1));
    const full = path.resolve(PUBLIC, rel);
    if (!full.startsWith(PUBLIC + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404, HEADERS).end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(full)] || "application/octet-stream", "Cache-Control": "no-cache", ...HEADERS });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500).end("Server error");
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`\n  Store:  http://localhost:${PORT}\n  Admin:  http://localhost:${PORT}/admin\n`);
  if (!env.ADMIN_PASSWORD) console.log("  Tip: start with ADMIN_PASSWORD=yourpassword node local-server.mjs to enable the admin panel\n");
});
