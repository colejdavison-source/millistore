// Q8Milli Store backend. Runs as one Netlify Function (and locally via local-server.mjs).
//
// Storage is a key/value "store" (Netlify Blobs in production, a folder on disk locally):
//   db                      one JSON document: settings, products, orders, customers
//   files/<id>              upload info (type, size, number of chunks)
//   chunks/<id>/<n>         upload bytes, in pieces small enough for Netlify's request limit
//   asess/<hash>            admin sign-ins            csess/<customer>/<hash>  customer sign-ins
//   auth                    admin password hash (once changed in the admin panel)
//   rate/<hash>             rate-limit counters
import crypto from "node:crypto";
import { promisify } from "node:util";
import SEED from "./seed-data.mjs";

const pbkdf2 = promisify(crypto.pbkdf2);

// ---------------------------------------------------------------- constants
const PBKDF2_ROUNDS = 390000;
const ADMIN_COOKIE = "store_admin";
const CUSTOMER_COOKIE = "store_session";
const ADMIN_SESSION_SECONDS = 7 * 24 * 3600;
const CUSTOMER_SESSION_SECONDS = 30 * 24 * 3600;
const MAX_JSON_BYTES = 1024 * 1024;
export const CHUNK_SIZE = 3 * 1024 * 1024;          // each upload piece (Netlify allows ~4.5 MB per request)
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const MAX_RANGE_BYTES = 2 * CHUNK_SIZE;             // per video range response
const MAX_FULL_BYTES = 18 * 1024 * 1024;            // whole-file responses (Netlify streams up to 20 MB)
const SAFE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (l/1, o/0)
const ORDER_STATUSES = ["pending", "paid", "delivered", "cancelled"];

const MEDIA_TYPES = {
  ".jpg": "image", ".jpeg": "image", ".png": "image", ".webp": "image", ".gif": "image",
  ".mp4": "video", ".webm": "video", ".mov": "video", ".m4v": "video",
};
const MIME = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4",
};
const UPLOAD_URL_RE = /^\/uploads\/([a-f0-9]{24})(\.(?:jpg|jpeg|png|webp|gif|mp4|webm|mov|m4v))$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const LINK_RE = /^https:\/\/[^\s"'<>`]+$/;

export const DEFAULT_SETTINGS = {
  storeName: "Q8Milli Store",
  logo: "",
  accent: "#9b5cff",
  announcement: "Fast delivery on every order - support online 24/7",
  heroKicker: "Custom boosts available - DM @rckmilli on Telegram",
  heroTitle: "Skip the grind. Start rich.",
  heroSubtitle: "Hand-built modded accounts loaded with cash, rank and unlocks - delivered fast with full access.",
  heroVideo: "",
  currency: "$",
  discordUrl: "",
  telegram: "rckmilli",
  boostText: "Want something specific? Custom cash, rank, unlocks or a full account boost - DM me on Telegram and we'll set it up.",
  supportEmail: "",
  stats: [
    { value: "5", label: "Orders delivered" },
    { value: "10 min", label: "Average delivery" },
    { value: "4.9/5", label: "Customer rating" },
    { value: "24/7", label: "Support" },
  ],
  paymentMethods: [
    {
      name: "Cash App",
      instructions: "Send the exact total to $punchcruz and put your order ID in the note. Then message us on Telegram so we can confirm your payment.",
      link: "https://cash.app/$punchcruz", qr: "",
    },
  ],
  faq: [
    { q: "How fast is delivery?", a: "Most orders are delivered within 10 minutes of payment being confirmed." },
    { q: "How do I receive my account?", a: "Once delivered, open My account in the store. Your login details are shown under My orders." },
    { q: "What if something is wrong?", a: "Contact support within 48 hours of delivery and we'll make it right." },
  ],
  reviews: [],
  footerText: "Not affiliated with or endorsed by Rockstar Games or Take-Two Interactive.",
};

// ---------------------------------------------------------------- small helpers
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const now = () => Math.floor(Date.now() / 1000);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const randomHex = (bytes) => crypto.randomBytes(bytes).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (x) => JSON.parse(JSON.stringify(x));
// Netlify Blobs accepts string | ArrayBuffer | Blob, so hand it an exact ArrayBuffer copy
const toArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

function str(v, n) {
  if (v === null || v === undefined) return "";
  return String(v).trim().slice(0, n);
}

function num(v, lo = 0, hi = 1e7) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const x = Number(v);
  if (!Number.isFinite(x)) return null;
  return Math.round(Math.min(Math.max(x, lo), hi) * 100) / 100;
}

const dicts = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && !Array.isArray(x)) : []);

function safeCode(groups) {
  const out = [];
  for (let g = 0; g < groups; g++) {
    let s = "";
    for (let i = 0; i < 4; i++) s += SAFE_ALPHABET[crypto.randomInt(SAFE_ALPHABET.length)];
    out.push(s);
  }
  return out.join("-");
}
const tempPassword = () => safeCode(3);
const newRecoveryKey = () => safeCode(4);
const recoveryHash = (key) => sha256("recovery:" + String(key || "").toLowerCase().replace(/[^a-z0-9]/g, ""));

function sameText(a, b) {
  const x = Buffer.from(sha256(String(a)), "hex");
  const y = Buffer.from(sha256(String(b)), "hex");
  return crypto.timingSafeEqual(x, y);
}

async function makePwHash(pw) {
  const salt = crypto.randomBytes(16);
  const dk = await pbkdf2(pw, salt, PBKDF2_ROUNDS, 32, "sha256");
  return { salt: salt.toString("hex"), hash: dk.toString("hex"), rounds: PBKDF2_ROUNDS };
}

async function pwMatches(pw, rec) {
  const dk = await pbkdf2(String(pw), Buffer.from(rec.salt, "hex"), rec.rounds || PBKDF2_ROUNDS, 32, "sha256");
  const want = Buffer.from(rec.hash, "hex");
  return dk.length === want.length && crypto.timingSafeEqual(dk, want);
}

let dummyPw = null; // keeps login timing the same whether or not an email exists
async function getDummyPw() {
  if (!dummyPw) dummyPw = await makePwHash(randomHex(8));
  return dummyPw;
}

function looksLike(ext, h) {
  const at = (i, ...bytes) => bytes.every((b, k) => h[i + k] === b);
  const ascii = (i, s) => [...s].every((c, k) => h[i + k] === c.charCodeAt(0));
  if (ext === ".jpg" || ext === ".jpeg") return at(0, 0xff, 0xd8, 0xff);
  if (ext === ".png") return at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (ext === ".gif") return ascii(0, "GIF8");
  if (ext === ".webp") return ascii(0, "RIFF") && ascii(8, "WEBP");
  if (ext === ".webm") return at(0, 0x1a, 0x45, 0xdf, 0xa3);
  if ([".mp4", ".m4v", ".mov"].includes(ext)) return ["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].some((t) => ascii(4, t));
  return false;
}

// ---------------------------------------------------------------- database document
function normalize(db) {
  db.settings = { ...clone(DEFAULT_SETTINGS), ...(db.settings || {}) };
  for (const k of ["products", "orders", "customers"]) if (!Array.isArray(db[k])) db[k] = [];
  return db;
}

async function seedStore(store) {
  // First run on a fresh site: load the products/settings/QR code from your old local store.
  for (const [id, f] of Object.entries(SEED.uploads || {})) {
    const bytes = Buffer.from(f.base64, "base64");
    await store.set(`chunks/${id}/0`, toArrayBuffer(bytes));
    await store.setJSON(`files/${id}`, { ext: f.ext, type: MEDIA_TYPES[f.ext], size: bytes.length, chunkSize: CHUNK_SIZE, chunks: 1, complete: true, createdAt: now() });
  }
  await store.setJSON("db", normalize(clone(SEED.db || {})), { onlyIfNew: true });
}

async function loadDB(store) {
  for (let i = 0; i < 2; i++) {
    const r = await store.getWithMetadata("db", { type: "json" });
    if (r && r.data) return { db: normalize(r.data), etag: r.etag };
    await seedStore(store);
  }
  throw new HttpError(503, "Store data unavailable. Please try again.");
}

// Read-modify-write with a conditional save, so two orders at the same moment can't overwrite each other.
async function updateDB(store, change) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { db, etag } = await loadDB(store);
    const result = await change(db);
    const saved = await store.setJSON("db", db, { onlyIfMatch: etag });
    if (saved.modified) return result;
    await sleep(40 + Math.random() * 120 * (attempt + 1));
  }
  throw new HttpError(503, "The store is busy right now. Please try again.");
}

// ---------------------------------------------------------------- rate limiting (kept in the store)
async function rateOk(store, key, limit, windowSec) {
  const hits = (await store.get(`rate/${sha256(key)}`, { type: "json" })) || [];
  const t = Date.now() / 1000;
  return hits.filter((h) => t - h < windowSec).length < limit;
}

async function rateHit(store, key, windowSec = 3600) {
  const k = `rate/${sha256(key)}`;
  const t = Date.now() / 1000;
  const hits = ((await store.get(k, { type: "json" })) || []).filter((h) => t - h < windowSec);
  hits.push(t);
  await store.setJSON(k, hits.slice(-100));
}

// ---------------------------------------------------------------- uploads
async function uploadInfo(store, url) {
  const m = UPLOAD_URL_RE.exec(url || "");
  if (!m) return null;
  const info = await store.get(`files/${m[1]}`, { type: "json" });
  return info && info.complete && info.ext === m[2] ? info : null;
}

async function mediaUrl(store, v) {
  const u = str(v, 200);
  return (await uploadInfo(store, u)) ? u : "";
}

async function deleteUpload(store, url) {
  const m = UPLOAD_URL_RE.exec(url || "");
  if (!m) return;
  const { blobs } = await store.list({ prefix: `chunks/${m[1]}/` });
  await Promise.all(blobs.map((b) => store.delete(b.key)));
  await store.delete(`files/${m[1]}`);
}

function referencedUrls(db) {
  const refs = new Set();
  for (const p of db.products) for (const m of p.media || []) refs.add(m.url);
  for (const k of ["logo", "heroVideo"]) if (db.settings[k]) refs.add(db.settings[k]);
  for (const pm of db.settings.paymentMethods || []) if (pm.qr) refs.add(pm.qr);
  return refs;
}

const settingsFiles = (st) => [st.logo, st.heroVideo, ...(st.paymentMethods || []).map((pm) => pm.qr)];

async function cleanupFiles(store, urls) {
  if (!urls.some(Boolean)) return;
  const { db } = await loadDB(store);
  const refs = referencedUrls(db);
  await Promise.all(urls.filter((u) => u && !refs.has(u)).map((u) => deleteUpload(store, u)));
}

// ---------------------------------------------------------------- validation of admin input
async function cleanProduct(store, b, existing) {
  const p = { ...(existing || {}) };
  const title = str(b.title, 120);
  if (!title) throw new HttpError(400, "Title is required");
  p.title = title;
  p.platform = str(b.platform, 40);
  p.category = str(b.category, 40);
  p.badge = str(b.badge, 24);
  p.short = str(b.short, 240);
  p.description = str(b.description, 6000);
  let feats = b.features || [];
  if (typeof feats === "string") feats = feats.split(/\r?\n/);
  p.features = Array.isArray(feats) ? feats.map((f) => str(f, 140)).filter(Boolean).slice(0, 24) : [];
  const price = num(b.price);
  if (price === null) throw new HttpError(400, "Price must be a number");
  p.price = price;
  const ca = num(b.compareAt);
  p.compareAt = ca && ca > price ? ca : null;
  if (b.stock === null || b.stock === undefined || b.stock === "") p.stock = null;
  else {
    const n = num(b.stock, 0, 1e6);
    if (n === null) throw new HttpError(400, "Stock must be a number (or empty for unlimited)");
    p.stock = Math.floor(n);
  }
  p.visible = b.visible === undefined ? true : Boolean(b.visible);
  p.featured = Boolean(b.featured);
  const media = [];
  for (const m of dicts(b.media).slice(0, 30)) {
    const u = await mediaUrl(store, m.url);
    if (u && !media.some((x) => x.url === u)) media.push({ url: u, type: MEDIA_TYPES[UPLOAD_URL_RE.exec(u)[2]] });
  }
  p.media = media;
  p.updatedAt = now();
  return p;
}

async function cleanSettings(store, cur, b) {
  const out = { ...cur };
  for (const [key, n] of [["storeName", 60], ["announcement", 200], ["heroKicker", 80], ["heroTitle", 140], ["heroSubtitle", 320],
    ["currency", 4], ["supportEmail", 120], ["footerText", 400], ["boostText", 300]]) {
    if (key in b) out[key] = str(b[key], n);
  }
  if ("accent" in b) { const a = str(b.accent, 7); out.accent = HEX_RE.test(a) ? a : cur.accent; }
  if ("discordUrl" in b) { const d = str(b.discordUrl, 200); out.discordUrl = d.startsWith("https://") && LINK_RE.test(d) ? d : ""; }
  if ("telegram" in b) {
    const t = str(b.telegram, 80).replace(/^(https?:\/\/)?(t\.me\/|telegram\.me\/)?@?/i, "").replace(/\/+$/, "");
    out.telegram = /^[A-Za-z0-9_]{4,32}$/.test(t) ? t : "";
  }
  for (const key of ["logo", "heroVideo"]) if (key in b) out[key] = await mediaUrl(store, b[key]);
  if ("stats" in b) {
    out.stats = dicts(b.stats).map((x) => ({ value: str(x.value, 24), label: str(x.label, 40) })).filter((x) => x.value).slice(0, 4);
  }
  if ("paymentMethods" in b) {
    const methods = [];
    for (const x of dicts(b.paymentMethods).slice(0, 10)) {
      const name = str(x.name, 60);
      if (!name) continue;
      const link = str(x.link, 300);
      const qr = await mediaUrl(store, x.qr);
      methods.push({
        name, instructions: str(x.instructions, 1500),
        link: LINK_RE.test(link) ? link : "",
        qr: qr && MEDIA_TYPES[UPLOAD_URL_RE.exec(qr)[2]] === "image" ? qr : "",
      });
    }
    out.paymentMethods = methods;
  }
  if ("faq" in b) out.faq = dicts(b.faq).map((x) => ({ q: str(x.q, 200), a: str(x.a, 2000) })).filter((x) => x.q).slice(0, 30);
  if ("reviews" in b) {
    out.reviews = dicts(b.reviews).slice(0, 60).filter((x) => str(x.text, 600)).map((x) => ({
      name: str(x.name, 40) || "Customer", rating: Math.floor(num(x.rating, 1, 5) || 5), text: str(x.text, 600),
    }));
  }
  if (!out.storeName) out.storeName = "My Store";
  if (!out.currency) out.currency = "$";
  return out;
}

// ---------------------------------------------------------------- views
const publicCustomer = (c) => ({ id: c.id, email: c.email, name: c.name || "", contact: c.contact || "", createdAt: c.createdAt });

function paymentInfo(db, name) {
  const pm = (db.settings.paymentMethods || []).find((x) => x.name === name) || {};
  return { instructions: pm.instructions || "", link: pm.link || "", qr: pm.qr || "" };
}

function customerOrderView(db, o) {
  const pay = o.status === "pending" ? paymentInfo(db, o.payment) : { instructions: "", link: "", qr: "" };
  return {
    id: o.id, status: o.status, items: o.items, total: o.total, createdAt: o.createdAt, payment: o.payment,
    delivery: o.status === "delivered" ? o.delivery || "" : "", ...pay,
  };
}

function adminCustomerViews(db) {
  const stats = {};
  for (const o of db.orders) {
    if (!o.customerId) continue;
    const st = (stats[o.customerId] ||= { orders: 0, spent: 0 });
    st.orders += 1;
    if (o.status === "paid" || o.status === "delivered") st.spent += o.total;
  }
  return db.customers.map((c) => {
    const st = stats[c.id] || { orders: 0, spent: 0 };
    return {
      id: c.id, email: c.email, name: c.name || "", contact: c.contact || "", createdAt: c.createdAt,
      lastLoginAt: c.lastLoginAt || null, disabled: Boolean(c.disabled), orders: st.orders, spent: Math.round(st.spent * 100) / 100,
    };
  });
}

function adminData(db) {
  const o = db.orders;
  return {
    settings: db.settings, products: db.products, orders: o, customers: adminCustomerViews(db),
    stats: {
      revenue: Math.round(o.filter((x) => x.status === "paid" || x.status === "delivered").reduce((a, x) => a + x.total, 0) * 100) / 100,
      orders: o.length,
      pending: o.filter((x) => x.status === "pending").length,
      paid: o.filter((x) => x.status === "paid").length,
      products: db.products.length,
      customers: db.customers.length,
    },
  };
}

function adjustStock(db, order, direction) {
  for (const it of order.items) {
    const p = db.products.find((x) => x.id === it.id);
    if (p && p.stock !== null && p.stock !== undefined) p.stock = Math.max(0, p.stock + direction * it.qty);
  }
}

// ---------------------------------------------------------------- request context
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "SAMEORIGIN",
};

function cookieValue(req, name) {
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

class Ctx {
  constructor(req, deps) {
    this.req = req;
    this.store = deps.store;
    this.env = deps.env || {};
    this.ip = deps.ip || "unknown";
    this.secure = new URL(req.url).protocol === "https:";
    this.setCookies = [];
  }

  cookie(name, value, maxAge) {
    this.setCookies.push(`${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${this.secure ? "; Secure" : ""}`);
  }

  json(status, data) {
    const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS });
    for (const c of this.setCookies) headers.append("Set-Cookie", c);
    return new Response(JSON.stringify(data), { status, headers });
  }

  async body() {
    const len = Number(this.req.headers.get("content-length") || 0);
    if (len > MAX_JSON_BYTES) throw new HttpError(413, "Request too large");
    const text = await this.req.text();
    if (text.length > MAX_JSON_BYTES) throw new HttpError(413, "Request too large");
    let d;
    try { d = JSON.parse(text || "{}"); } catch { throw new HttpError(400, "Invalid JSON"); }
    if (!d || typeof d !== "object" || Array.isArray(d)) throw new HttpError(400, "Invalid JSON");
    return d;
  }

  requireFetchHeader() {
    // Other websites can't add this header without our permission, which blocks cross-site form tricks (CSRF).
    if (this.req.headers.get("x-requested-with") !== "fetch") throw new HttpError(403, "Forbidden");
  }

  // ---- admin auth
  async adminPasswordOk(pw) {
    const rec = await this.store.get("auth", { type: "json" });
    if (rec) return pwMatches(pw, rec);
    const envPw = this.env.ADMIN_PASSWORD || "";
    return envPw.length >= 8 && sameText(pw, envPw);
  }

  async adminConfigured() {
    return Boolean(await this.store.get("auth", { type: "json" })) || (this.env.ADMIN_PASSWORD || "").length >= 8;
  }

  async isAdmin() {
    const t = cookieValue(this.req, ADMIN_COOKIE);
    if (!t) return false;
    const s = await this.store.get(`asess/${sha256(t)}`, { type: "json" });
    return Boolean(s && s.exp > now());
  }

  // ---- customer auth (cookie = "<customerId>.<random token>")
  customerCookie() {
    const v = cookieValue(this.req, CUSTOMER_COOKIE) || "";
    const m = /^([a-f0-9]{12})\.([A-Za-z0-9_-]{20,100})$/.exec(v);
    return m ? { cid: m[1], key: `csess/${m[1]}/${sha256(m[2])}` } : null;
  }

  async currentCustomer(db) {
    const ck = this.customerCookie();
    if (!ck) return null;
    const s = await this.store.get(ck.key, { type: "json" });
    if (!s || s.exp < now()) return null;
    const c = db.customers.find((x) => x.id === ck.cid);
    return c && !c.disabled ? c : null;
  }

  async startCustomerSession(cid) {
    const token = crypto.randomBytes(32).toString("base64url");
    await this.store.setJSON(`csess/${cid}/${sha256(token)}`, { exp: now() + CUSTOMER_SESSION_SECONDS });
    this.cookie(CUSTOMER_COOKIE, `${cid}.${token}`, CUSTOMER_SESSION_SECONDS);
  }
}

async function endCustomerSessions(store, cid, keepKey = null) {
  const { blobs } = await store.list({ prefix: `csess/${cid}/` });
  await Promise.all(blobs.filter((b) => b.key !== keepKey).map((b) => store.delete(b.key)));
}

// ---------------------------------------------------------------- routes
export async function handle(req, deps) {
  const ctx = new Ctx(req, deps);
  const path = new URL(req.url).pathname;
  try {
    if (path.startsWith("/uploads/")) return await serveUpload(ctx, path.slice("/uploads/".length));
    if (path.startsWith("/api/")) return await api(ctx, path, req.method);
    throw new HttpError(404, "Not found");
  } catch (e) {
    if (e instanceof HttpError) return ctx.json(e.status, { error: e.message });
    console.error(e);
    return ctx.json(500, { error: "Server error" });
  }
}

async function api(ctx, path, m) {
  const { store } = ctx;
  if (m === "GET" && path === "/api/store") {
    const { db } = await loadDB(store);
    return ctx.json(200, { settings: db.settings, products: db.products.filter((p) => p.visible !== false) });
  }
  if (m === "POST" && path === "/api/orders") return createOrder(ctx);
  if (path.startsWith("/api/account/")) return accountApi(ctx, path, m);
  if (m === "POST" && path === "/api/admin/login") return adminLogin(ctx);
  if (m === "GET" && path === "/api/admin/me") return ctx.json(200, { authed: await ctx.isAdmin(), setup: await ctx.adminConfigured() });
  if (!path.startsWith("/api/admin/")) throw new HttpError(404, "Not found");

  // ---- everything below needs the admin session
  if (!(await ctx.isAdmin())) throw new HttpError(401, "Please log in");
  if (m !== "GET") ctx.requireFetchHeader();

  if (m === "POST" && path === "/api/admin/logout") {
    await store.delete(`asess/${sha256(cookieValue(ctx.req, ADMIN_COOKIE))}`);
    ctx.cookie(ADMIN_COOKIE, "", 0);
    return ctx.json(200, { ok: true });
  }
  if (m === "GET" && path === "/api/admin/data") return ctx.json(200, adminData((await loadDB(store)).db));
  if (m === "POST" && path === "/api/admin/password") return adminChangePassword(ctx);
  if (m === "POST" && path === "/api/admin/upload/start") return uploadStart(ctx);
  let mm = /^\/api\/admin\/upload\/([a-f0-9]{24})\/(\d{1,4})$/.exec(path);
  if (mm && m === "PUT") return uploadChunk(ctx, mm[1], Number(mm[2]));
  mm = /^\/api\/admin\/upload\/([a-f0-9]{24})\/finish$/.exec(path);
  if (mm && m === "POST") return uploadFinish(ctx, mm[1]);

  if (m === "PUT" && path === "/api/admin/settings") {
    const body = await ctx.body();
    const { db: cur } = await loadDB(store);
    const cleaned = await cleanSettings(store, cur.settings, body); // checks uploads outside the write loop
    const old = await updateDB(store, (db) => { const o = settingsFiles(db.settings); db.settings = cleaned; return o; });
    await cleanupFiles(store, old);
    return ctx.json(200, cleaned);
  }
  if (m === "POST" && path === "/api/admin/products") {
    const p = await cleanProduct(store, await ctx.body(), null);
    p.id = randomHex(5);
    p.createdAt = now();
    await updateDB(store, (db) => { db.products.unshift(p); });
    return ctx.json(200, p);
  }
  mm = /^\/api\/admin\/products\/([a-f0-9]{1,32})$/.exec(path);
  if (mm && (m === "PUT" || m === "DELETE")) {
    const body = m === "PUT" ? await ctx.body() : {};
    const { db: snap } = await loadDB(store);
    const existing = snap.products.find((x) => x.id === mm[1]);
    if (!existing) throw new HttpError(404, "Product not found");
    const updated = m === "PUT" ? await cleanProduct(store, body, existing) : null;
    const oldMedia = await updateDB(store, (db) => {
      const i = db.products.findIndex((x) => x.id === mm[1]);
      if (i < 0) throw new HttpError(404, "Product not found");
      const media = (db.products[i].media || []).map((x) => x.url);
      if (m === "DELETE") db.products.splice(i, 1);
      else db.products[i] = { ...updated, stock: body.stock === undefined ? db.products[i].stock : updated.stock };
      return media;
    });
    await cleanupFiles(store, oldMedia);
    return ctx.json(200, m === "DELETE" ? { ok: true } : updated);
  }
  mm = /^\/api\/admin\/orders\/([A-Z0-9-]{1,32})$/.exec(path);
  if (mm && (m === "PUT" || m === "DELETE")) {
    const body = m === "PUT" ? await ctx.body() : {};
    const result = await updateDB(store, (db) => {
      const i = db.orders.findIndex((x) => x.id === mm[1]);
      if (i < 0) throw new HttpError(404, "Order not found");
      if (m === "DELETE") { db.orders.splice(i, 1); return { ok: true }; }
      const o = db.orders[i];
      const status = str(body.status, 20) || o.status;
      if (!ORDER_STATUSES.includes(status)) throw new HttpError(400, "Invalid status");
      if (status !== o.status) {
        if (status === "cancelled") adjustStock(db, o, +1);
        else if (o.status === "cancelled") adjustStock(db, o, -1);
        o.status = status;
        (o.history ||= []).push({ status, at: now() });
      }
      if ("delivery" in body) o.delivery = str(body.delivery, 4000);
      if ("note" in body) o.note = str(body.note, 2000);
      return o;
    });
    return ctx.json(200, result);
  }
  mm = /^\/api\/admin\/customers\/([a-f0-9]{1,32})(\/reset-password)?$/.exec(path);
  if (mm) {
    const cid = mm[1];
    if (mm[2] && m === "POST") {
      const temp = tempPassword();
      const rec = await makePwHash(temp);
      await updateDB(store, (db) => {
        const c = db.customers.find((x) => x.id === cid);
        if (!c) throw new HttpError(404, "Customer not found");
        c.pw = rec;
      });
      await endCustomerSessions(store, cid); // signs them out everywhere
      return ctx.json(200, { tempPassword: temp });
    }
    if (!mm[2] && m === "PUT") {
      const body = await ctx.body();
      const disabled = await updateDB(store, (db) => {
        const c = db.customers.find((x) => x.id === cid);
        if (!c) throw new HttpError(404, "Customer not found");
        if ("disabled" in body) c.disabled = Boolean(body.disabled);
        return c.disabled;
      });
      if (disabled) await endCustomerSessions(store, cid);
      return ctx.json(200, { ok: true });
    }
    if (!mm[2] && m === "DELETE") {
      await updateDB(store, (db) => {
        const i = db.customers.findIndex((x) => x.id === cid);
        if (i < 0) throw new HttpError(404, "Customer not found");
        db.customers.splice(i, 1);
      });
      await endCustomerSessions(store, cid);
      return ctx.json(200, { ok: true });
    }
  }
  throw new HttpError(404, "Not found");
}

// ---------------------------------------------------------------- admin auth
async function adminLogin(ctx) {
  const { store } = ctx;
  if (!(await ctx.adminConfigured())) {
    throw new HttpError(503, "No admin password yet. In Netlify, add an environment variable named ADMIN_PASSWORD (8+ characters), then redeploy.");
  }
  if (!(await rateOk(store, "login:" + ctx.ip, 5, 900))) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
  const body = await ctx.body();
  if (!(await ctx.adminPasswordOk(str(body.password, 200)))) {
    await rateHit(store, "login:" + ctx.ip, 900);
    await sleep(400);
    throw new HttpError(403, "Wrong password");
  }
  const token = crypto.randomBytes(32).toString("base64url");
  await store.setJSON(`asess/${sha256(token)}`, { exp: now() + ADMIN_SESSION_SECONDS });
  ctx.cookie(ADMIN_COOKIE, token, ADMIN_SESSION_SECONDS);
  return ctx.json(200, { ok: true });
}

async function adminChangePassword(ctx) {
  const body = await ctx.body();
  if (!(await ctx.adminPasswordOk(str(body.current, 200)))) throw new HttpError(403, "Current password is wrong");
  const pw = str(body.new, 200);
  if (pw.length < 8) throw new HttpError(400, "New password must be at least 8 characters");
  await ctx.store.setJSON("auth", await makePwHash(pw));
  // sign out every other admin session
  const keep = `asess/${sha256(cookieValue(ctx.req, ADMIN_COOKIE))}`;
  const { blobs } = await ctx.store.list({ prefix: "asess/" });
  await Promise.all(blobs.filter((b) => b.key !== keep).map((b) => ctx.store.delete(b.key)));
  return ctx.json(200, { ok: true });
}

// ---------------------------------------------------------------- uploads (in chunks)
async function uploadStart(ctx) {
  const body = await ctx.body();
  const name = str(body.name, 200);
  const ext = (/\.[A-Za-z0-9]+$/.exec(name)?.[0] || "").toLowerCase();
  if (!MEDIA_TYPES[ext]) throw new HttpError(400, "Only images (JPG, PNG, WEBP, GIF) and videos (MP4, WEBM, MOV) are allowed");
  const size = Math.floor(Number(body.size));
  if (!(size > 0)) throw new HttpError(400, "Empty file");
  const type = MEDIA_TYPES[ext];
  if (type === "image" && size > MAX_IMAGE_BYTES) throw new HttpError(413, "Images can be up to 15 MB");
  if (type === "video" && size > MAX_VIDEO_BYTES) throw new HttpError(413, "Videos can be up to 500 MB");
  const id = randomHex(12);
  const chunks = Math.ceil(size / CHUNK_SIZE);
  await ctx.store.setJSON(`files/${id}`, { ext, type, size, chunkSize: CHUNK_SIZE, chunks, complete: false, createdAt: now() });
  return ctx.json(200, { id, chunkSize: CHUNK_SIZE, chunks });
}

async function uploadChunk(ctx, id, n) {
  const info = await ctx.store.get(`files/${id}`, { type: "json" });
  if (!info || info.complete) throw new HttpError(404, "Upload not found");
  if (n >= info.chunks) throw new HttpError(400, "Bad piece number");
  const expected = n === info.chunks - 1 ? info.size - n * info.chunkSize : info.chunkSize;
  const bytes = new Uint8Array(await ctx.req.arrayBuffer());
  if (bytes.length !== expected) throw new HttpError(400, "Upload piece has the wrong size. Please try again.");
  if (n === 0 && !looksLike(info.ext, bytes.subarray(0, 16))) {
    await ctx.store.delete(`files/${id}`);
    throw new HttpError(400, `That file doesn't look like a valid ${info.type}`);
  }
  await ctx.store.set(`chunks/${id}/${n}`, toArrayBuffer(bytes));
  return ctx.json(200, { ok: true });
}

async function uploadFinish(ctx, id) {
  const info = await ctx.store.get(`files/${id}`, { type: "json" });
  if (!info) throw new HttpError(404, "Upload not found");
  const { blobs } = await ctx.store.list({ prefix: `chunks/${id}/` });
  if (blobs.length !== info.chunks) throw new HttpError(400, "Upload is incomplete. Please try again.");
  info.complete = true;
  await ctx.store.setJSON(`files/${id}`, info);
  return ctx.json(200, { url: `/uploads/${id}${info.ext}`, type: info.type });
}

async function serveUpload(ctx, name) {
  const m = /^([a-f0-9]{24})(\.(?:jpg|jpeg|png|webp|gif|mp4|webm|mov|m4v))$/.exec(name);
  const info = m && (await ctx.store.get(`files/${m[1]}`, { type: "json" }));
  if (!info || !info.complete || info.ext !== m[2]) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });

  const size = info.size;
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = ctx.req.headers.get("range");
  if (range) {
    const r = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (r && (r[1] || r[2])) {
      if (r[1] === "") start = Math.max(0, size - Number(r[2]));
      else { start = Number(r[1]); end = r[2] ? Math.min(Number(r[2]), size - 1) : size - 1; }
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, ...SECURITY_HEADERS } });
      }
      end = Math.min(end, start + MAX_RANGE_BYTES - 1); // browsers simply ask for the next part
      status = 206;
    }
  }
  if (status === 200 && size > MAX_FULL_BYTES) {
    return new Response("This file is too large to download in one go. Play it in the store.", { status: 413, headers: SECURITY_HEADERS });
  }

  const headers = {
    "Content-Type": MIME[info.ext],
    "Content-Length": String(end - start + 1),
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=31536000, immutable",
    // let Netlify's CDN keep whole files; never cache partial (range) answers there
    "Netlify-CDN-Cache-Control": status === 200 ? "public, durable, max-age=31536000, immutable" : "no-store",
    ...SECURITY_HEADERS,
  };
  if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  if (ctx.req.method === "HEAD") return new Response(null, { status, headers });

  const cs = info.chunkSize;
  let piece = Math.floor(start / cs);
  const lastPiece = Math.floor(end / cs);
  const store = ctx.store;
  const body = new ReadableStream({
    async pull(controller) {
      if (piece > lastPiece) return controller.close();
      const buf = new Uint8Array(await store.get(`chunks/${m[1]}/${piece}`, { type: "arrayBuffer" }));
      const from = piece === Math.floor(start / cs) ? start - piece * cs : 0;
      const to = piece === lastPiece ? end - piece * cs + 1 : buf.length;
      controller.enqueue(buf.subarray(from, to));
      piece += 1;
    },
  });
  return new Response(body, { status, headers });
}

// ---------------------------------------------------------------- customer accounts
async function accountApi(ctx, path, m) {
  const { store } = ctx;
  if (m !== "GET") ctx.requireFetchHeader();
  if (m === "GET" && path === "/api/account/me") {
    const { db } = await loadDB(store);
    const c = await ctx.currentCustomer(db);
    return ctx.json(200, { customer: c ? publicCustomer(c) : null });
  }
  if (m === "POST" && path === "/api/account/signup") return signup(ctx);
  if (m === "POST" && path === "/api/account/login") return customerLogin(ctx);
  if (m === "POST" && path === "/api/account/reset") return resetWithRecoveryKey(ctx);
  if (m === "POST" && path === "/api/account/logout") {
    const ck = ctx.customerCookie();
    if (ck) await store.delete(ck.key);
    ctx.cookie(CUSTOMER_COOKIE, "", 0);
    return ctx.json(200, { ok: true });
  }

  const { db } = await loadDB(store);
  const c = await ctx.currentCustomer(db);
  if (!c) throw new HttpError(401, "Please sign in");
  if (m === "GET" && path === "/api/account/orders") {
    return ctx.json(200, { orders: db.orders.filter((o) => o.customerId === c.id).map((o) => customerOrderView(db, o)) });
  }
  if (m === "POST" && path === "/api/account/password") {
    if (!(await rateOk(store, "cpw:" + c.id, 10, 900))) throw new HttpError(429, "Too many attempts. Please wait 15 minutes.");
    const body = await ctx.body();
    const pw = String(body.new || "");
    if (!(await pwMatches(String(body.current || "").slice(0, 200), c.pw))) {
      await rateHit(store, "cpw:" + c.id, 900);
      throw new HttpError(403, "Your current password is wrong");
    }
    if (pw.length < 8 || pw.length > 200) throw new HttpError(400, "New password must be at least 8 characters");
    const rec = await makePwHash(pw);
    await updateDB(store, (d) => { const x = d.customers.find((y) => y.id === c.id); if (x) x.pw = rec; });
    await endCustomerSessions(store, c.id, ctx.customerCookie().key); // sign out other devices, keep this one
    return ctx.json(200, { ok: true });
  }
  if (m === "POST" && path === "/api/account/recovery-key") {
    if (!(await rateOk(store, "cpw:" + c.id, 10, 900))) throw new HttpError(429, "Too many attempts. Please wait 15 minutes.");
    const body = await ctx.body();
    if (!(await pwMatches(String(body.password || "").slice(0, 200), c.pw))) {
      await rateHit(store, "cpw:" + c.id, 900);
      throw new HttpError(403, "Your password is wrong");
    }
    const key = newRecoveryKey();
    await updateDB(store, (d) => { const x = d.customers.find((y) => y.id === c.id); if (x) x.recovery = recoveryHash(key); });
    return ctx.json(200, { recoveryKey: key });
  }
  throw new HttpError(404, "Not found");
}

async function signup(ctx) {
  const { store } = ctx;
  if (!(await rateOk(store, "signup:" + ctx.ip, 10, 3600))) {
    throw new HttpError(429, "Too many sign-up attempts from your network. Please try again later.");
  }
  await rateHit(store, "signup:" + ctx.ip);
  const body = await ctx.body();
  const email = str(body.email, 200).toLowerCase();
  const name = str(body.name, 60);
  const pw = String(body.password || "");
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "Please enter a valid email");
  if (pw.length < 8) throw new HttpError(400, "Password must be at least 8 characters");
  if (pw.length > 200) throw new HttpError(400, "Password is too long");
  const rec = await makePwHash(pw);
  const key = newRecoveryKey();
  const c = await updateDB(store, (db) => {
    if (db.customers.some((x) => x.email === email)) throw new HttpError(409, "An account with this email already exists");
    const t = now();
    const cust = { id: randomHex(6), email, name, contact: "", pw: rec, recovery: recoveryHash(key), createdAt: t, lastLoginAt: t, disabled: false };
    db.customers.unshift(cust);
    return cust;
  });
  await ctx.startCustomerSession(c.id);
  return ctx.json(200, { customer: publicCustomer(c), recoveryKey: key });
}

async function customerLogin(ctx) {
  const { store } = ctx;
  const body = await ctx.body();
  const email = str(body.email, 200).toLowerCase();
  const pw = String(body.password || "").slice(0, 200);
  if (!(await rateOk(store, "clogin:" + ctx.ip, 10, 900)) || !(await rateOk(store, "clogin-email:" + email, 30, 900))) {
    throw new HttpError(429, "Too many attempts. Please wait 15 minutes and try again.");
  }
  const { db } = await loadDB(store);
  const c = db.customers.find((x) => x.email === email);
  const ok = await pwMatches(pw, c ? c.pw : await getDummyPw()); // same work whether or not the email exists
  if (!c || !ok) {
    await rateHit(store, "clogin:" + ctx.ip, 900);
    await rateHit(store, "clogin-email:" + email, 900);
    throw new HttpError(403, "Wrong email or password");
  }
  if (c.disabled) throw new HttpError(403, "This account has been disabled. Please contact support.");
  await updateDB(store, (d) => { const x = d.customers.find((y) => y.id === c.id); if (x) x.lastLoginAt = now(); });
  await ctx.startCustomerSession(c.id);
  return ctx.json(200, { customer: publicCustomer(c) });
}

async function resetWithRecoveryKey(ctx) {
  const { store } = ctx;
  const body = await ctx.body();
  const email = str(body.email, 200).toLowerCase();
  const pw = String(body.password || "");
  if (!(await rateOk(store, "reset:" + ctx.ip, 10, 900)) || !(await rateOk(store, "reset-email:" + email, 10, 3600))) {
    throw new HttpError(429, "Too many attempts. Please wait a while and try again.");
  }
  if (pw.length < 8 || pw.length > 200) throw new HttpError(400, "Your new password needs at least 8 characters");
  const given = recoveryHash(str(body.recoveryKey, 100));
  const { db } = await loadDB(store);
  const c = db.customers.find((x) => x.email === email);
  if (!c || !c.recovery || !sameText(given, c.recovery)) {
    await rateHit(store, "reset:" + ctx.ip, 900);
    await rateHit(store, "reset-email:" + email);
    throw new HttpError(403, "That email and recovery key don't match");
  }
  if (c.disabled) throw new HttpError(403, "This account has been disabled. Please contact support.");
  const rec = await makePwHash(pw);
  const key = newRecoveryKey(); // each key works once
  await updateDB(store, (d) => {
    const x = d.customers.find((y) => y.id === c.id);
    if (!x || x.recovery !== c.recovery) throw new HttpError(403, "That email and recovery key don't match");
    x.pw = rec;
    x.recovery = recoveryHash(key);
    x.lastLoginAt = now();
  });
  await endCustomerSessions(store, c.id); // sign out anyone using the old password
  await ctx.startCustomerSession(c.id);
  return ctx.json(200, { customer: publicCustomer(c), recoveryKey: key });
}

// ---------------------------------------------------------------- orders
async function createOrder(ctx) {
  const { store } = ctx;
  ctx.requireFetchHeader();
  const { db: snap } = await loadDB(store);
  const customer = await ctx.currentCustomer(snap);
  if (!customer) throw new HttpError(401, "Please sign in or create an account to place your order");
  if (!(await rateOk(store, "order:" + ctx.ip, 8, 600)) || !(await rateOk(store, "order-c:" + customer.id, 8, 600))) {
    throw new HttpError(429, "Too many orders in a short time. Please wait a few minutes.");
  }
  const body = await ctx.body();
  const contact = str(body.contact, 120);
  const payment = str(body.payment, 60);
  const items = body.items;
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, "Your cart is empty");

  const order = await updateDB(store, (db) => {
    const methods = (db.settings.paymentMethods || []).map((x) => x.name);
    if (methods.length && !methods.includes(payment)) throw new HttpError(400, "Please choose a payment method");
    const merged = new Map();
    for (const it of items.slice(0, 50)) {
      if (!it || typeof it !== "object") continue;
      const pid = str(it.id, 32);
      let qty = parseInt(it.qty ?? 1, 10);
      if (!Number.isFinite(qty)) qty = 1;
      merged.set(pid, (merged.get(pid) || 0) + Math.max(1, Math.min(qty, 99)));
    }
    const lines = [];
    let total = 0;
    for (const [pid, qty] of merged) {
      const p = db.products.find((x) => x.id === pid);
      if (!p || p.visible === false) throw new HttpError(400, "An item in your cart is no longer available");
      if (p.stock !== null && p.stock !== undefined && p.stock < qty) {
        throw new HttpError(409, p.stock <= 0 ? `${p.title} is sold out` : `Only ${p.stock} left of ${p.title}`);
      }
      lines.push({ id: pid, title: p.title, platform: p.platform || "", price: p.price, qty });
      total += p.price * qty;
    }
    for (const ln of lines) {
      const p = db.products.find((x) => x.id === ln.id);
      if (p.stock !== null && p.stock !== undefined) p.stock -= ln.qty;
    }
    const c = db.customers.find((x) => x.id === customer.id);
    if (c && contact) c.contact = contact; // remembered for their next checkout
    const t = now();
    const o = {
      id: "ORD-" + randomHex(4).toUpperCase(),
      customerId: customer.id, customerName: customer.name || "",
      email: customer.email, contact, payment,
      items: lines, total: Math.round(total * 100) / 100, status: "pending",
      delivery: "", note: "", createdAt: t, history: [{ status: "pending", at: t }],
    };
    db.orders.unshift(o);
    return { o, pay: paymentInfo(db, payment) };
  });
  await rateHit(store, "order:" + ctx.ip, 600);
  await rateHit(store, "order-c:" + customer.id, 600);
  return ctx.json(200, { id: order.o.id, total: order.o.total, payment, ...order.pay });
}
