// A folder-on-disk stand-in for Netlify Blobs, used only when running the store locally.
// Same methods and behaviour (ETags, onlyIfMatch / onlyIfNew) as the parts of @netlify/blobs we use.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function fsStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (key) => path.join(dir, encodeURIComponent(key));
  const etagOf = (buf) => `"${crypto.createHash("sha1").update(buf).digest("hex")}"`;
  const read = (key) => (fs.existsSync(file(key)) ? fs.readFileSync(file(key)) : null);

  function convert(buf, type) {
    if (type === "json") return JSON.parse(buf.toString("utf8"));
    if (type === "arrayBuffer") return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return buf.toString("utf8");
  }

  function write(key, data, opts = {}) {
    const buf = Buffer.isBuffer(data) ? data : typeof data === "string" ? Buffer.from(data) : Buffer.from(data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data);
    const cur = read(key);
    if (opts.onlyIfNew && cur) return { modified: false };
    if (opts.onlyIfMatch && (!cur || etagOf(cur) !== opts.onlyIfMatch)) return { modified: false };
    const tmp = file(key) + ".tmp" + process.pid;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file(key));
    return { modified: true, etag: etagOf(buf) };
  }

  return {
    async get(key, { type } = {}) { const b = read(key); return b ? convert(b, type) : null; },
    async getWithMetadata(key, { type } = {}) { const b = read(key); return b ? { data: convert(b, type), etag: etagOf(b), metadata: {} } : null; },
    async set(key, value, opts) { return write(key, value, opts); },
    async setJSON(key, value, opts) { return write(key, JSON.stringify(value), opts); },
    async delete(key) { try { fs.unlinkSync(file(key)); } catch { /* already gone */ } },
    async list({ prefix = "" } = {}) {
      const blobs = fs.readdirSync(dir).filter((f) => !f.includes(".tmp")).map(decodeURIComponent)
        .filter((k) => k.startsWith(prefix)).map((key) => ({ key }));
      return { blobs, directories: [] };
    },
  };
}
