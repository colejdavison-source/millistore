"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUSES = ["pending", "paid", "delivered", "cancelled"];
const ICON = {
  edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  dup: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
};

let D = { products: [], orders: [], settings: {}, stats: {} };
let orderFilter = "all";
let customerFilter = "all";

const money = (n) => `${esc(D.settings.currency || "$")}${Number(n || 0).toFixed(2)}`;
const fmtDate = (t) => new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function hexToRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || "");
  if (!m) return "155, 92, 255";
  const n = parseInt(m[1], 16);
  return `${n >> 16}, ${(n >> 8) & 255}, ${n & 255}`;
}

// ------------------------------------------------------------------ api
async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "X-Requested-With": "fetch", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let d = {};
  try { d = await r.json(); } catch { /* empty */ }
  if (r.status === 401) { showLogin(); throw new Error("Session expired. Please sign in again."); }
  if (!r.ok) throw new Error(d.error || `Request failed (${r.status})`);
  return d;
}

// Uploads go up in small pieces (Netlify accepts about 4.5 MB per request), 3 at a time, with retries.
function putPiece(url, blob, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("X-Requested-With", "fetch");
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded);
    x.onload = () => {
      let d = {};
      try { d = JSON.parse(x.responseText); } catch { /* empty */ }
      if (x.status === 401) showLogin();
      x.status < 300 ? resolve(d) : reject(Object.assign(new Error(d.error || "Upload failed"), { status: x.status }));
    };
    x.onerror = () => reject(new Error("Network error during upload"));
    x.send(blob);
  });
}

async function uploadFile(file, onProgress = () => {}) {
  const start = await api("POST", "/api/admin/upload/start", { name: file.name, size: file.size });
  const done = new Array(start.chunks).fill(0);
  const report = () => onProgress(Math.min(1, done.reduce((a, b) => a + b, 0) / file.size));
  let next = 0;
  async function worker() {
    while (next < start.chunks) {
      const n = next++;
      const piece = file.slice(n * start.chunkSize, Math.min(file.size, (n + 1) * start.chunkSize));
      for (let attempt = 1; ; attempt++) {
        try {
          await putPiece(`/api/admin/upload/${start.id}/${n}`, piece, (loaded) => { done[n] = loaded; report(); });
          done[n] = piece.size;
          report();
          break;
        } catch (ex) {
          if (attempt >= 3 || (ex.status && ex.status < 500 && ex.status !== 429)) throw ex;
          await new Promise((r) => setTimeout(r, 800 * attempt));
        }
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return api("POST", `/api/admin/upload/${start.id}/finish`);
}

function toast(msg, ok = true) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = `toast show ${ok ? "ok" : "bad"}`;
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 3000);
}

// ------------------------------------------------------------------ auth
function showLogin() {
  $("#app").hidden = true;
  $("#loginView").hidden = false;
  setTimeout(() => $("#loginPw").focus(), 50);
}

async function showApp() {
  await refresh();
  $("#loginView").hidden = true;
  $("#app").hidden = false;
  fillSettings();
}

async function refresh() {
  D = await api("GET", "/api/admin/data");
  document.documentElement.style.setProperty("--accent", D.settings.accent || "#9b5cff");
  document.documentElement.style.setProperty("--accent-rgb", hexToRgb(D.settings.accent));
  $("#brandName").textContent = D.settings.storeName || "Store";
  const pend = D.stats.pending + D.stats.paid;
  $("#pendingPill").hidden = !pend;
  $("#pendingPill").textContent = pend;
  renderDashboard();
  renderProducts();
  renderOrders();
  renderCustomers();
  renderDatalists();
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#loginErr").textContent = "";
  const btn = $("button", e.target);
  btn.disabled = true;
  try {
    const r = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("#loginPw").value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Sign in failed");
    $("#loginPw").value = "";
    await showApp();
    openTabFromHash();
  } catch (ex) {
    $("#loginErr").textContent = ex.message;
  } finally {
    btn.disabled = false;
  }
});

$("#logoutBtn").addEventListener("click", async () => {
  try { await api("POST", "/api/admin/logout"); } catch { /* ignore */ }
  showLogin();
});

// ------------------------------------------------------------------ tabs
function goTab(name) {
  $$(".side-nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$("[data-view]").forEach((v) => (v.hidden = v.dataset.view !== name));
  location.hash = name;
  window.scrollTo(0, 0);
  if (name === "preview") renderPreview();
  else $("#devices").innerHTML = ""; // unload live previews when not looking at them
}

function openTabFromHash() {
  const tab = location.hash.slice(1);
  if (["dashboard", "products", "orders", "customers", "settings", "preview"].includes(tab)) goTab(tab);
}

// ------------------------------------------------------------------ device preview
const DEVICES = {
  phone: { label: "Phone", size: [390, 844] },
  tablet: { label: "Tablet", size: [820, 1180] },
  desktop: { label: "Desktop", size: [1440, 900] },
};
let previewMode = "all";

function renderPreview() {
  const box = $("#devices");
  const keys = previewMode === "all" ? ["phone", "tablet", "desktop"] : [previewMode];
  const avail = Math.max(280, box.clientWidth || $(".main").clientWidth - 40);
  const maxH = Math.max(380, window.innerHeight - 260);
  const scales = keys.map((k) => {
    const [w, h] = DEVICES[k].size;
    const share = previewMode === "all" ? (k === "desktop" ? 1 : avail < 900 ? 1 : 0.5) : 1;
    return Math.min(1, (avail * share - 40) / w, (keys.length === 1 ? maxH : maxH * 0.85) / h);
  });
  box.innerHTML = keys.map((k, i) => {
    const [w, h] = DEVICES[k].size;
    const s = scales[i];
    return `
    <div class="device ${k}">
      <div class="device-label">${DEVICES[k].label} <span>${w} × ${h}</span></div>
      <div class="device-frame" style="width:${Math.round(w * s)}px;height:${Math.round(h * s)}px">
        <iframe src="/" title="${DEVICES[k].label} preview" style="width:${w}px;height:${h}px;transform:scale(${s})"></iframe>
      </div>
      ${k === "desktop" ? '<div class="stand"></div>' : ""}
    </div>`;
  }).join("");
}

$("#deviceSeg").addEventListener("click", (e) => {
  const b = e.target.closest("[data-device]");
  if (!b) return;
  previewMode = b.dataset.device;
  $$("#deviceSeg button").forEach((x) => x.classList.toggle("active", x === b));
  renderPreview();
});

let resizeTimer;
let lastPreviewWidth = window.innerWidth;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if ($('[data-view="preview"]').hidden || Math.abs(window.innerWidth - lastPreviewWidth) < 40) return;
    lastPreviewWidth = window.innerWidth;
    renderPreview();
  }, 250);
});

// ------------------------------------------------------------------ dashboard
function renderDashboard() {
  const s = D.stats;
  const avg = D.orders.filter((o) => ["paid", "delivered"].includes(o.status));
  $("#statGrid").innerHTML = [
    ["Revenue", money(s.revenue)],
    ["Orders", s.orders],
    ["Awaiting action", s.pending + s.paid],
    ["Customers", s.customers || 0],
  ].map(([l, v]) => `<div class="stat-card"><small>${l}</small><strong>${v}</strong></div>`).join("");

  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    days.push({ start: d.getTime() / 1000, label: d.toLocaleDateString(undefined, { month: "numeric", day: "numeric" }), v: 0 });
  }
  avg.forEach((o) => {
    const day = days.find((d, i) => o.createdAt >= d.start && (i === days.length - 1 || o.createdAt < days[i + 1].start));
    if (day) day.v += o.total;
  });
  const max = Math.max(1, ...days.map((d) => d.v));
  $("#chart").innerHTML = days.map((d) => `<div class="bar"><div style="height:${(d.v / max) * 100}%" data-v="${money(d.v)}"></div><span>${d.label}</span></div>`).join("");
  $("#chartTotal").textContent = money(days.reduce((a, d) => a + d.v, 0)).replace(/&amp;/g, "&");

  $("#recentOrders").innerHTML = ordersTable(D.orders.slice(0, 6), true);
}

// ------------------------------------------------------------------ products
function renderDatalists() {
  const uniq = (k, extra) => [...new Set([...extra, ...D.products.map((p) => p[k]).filter(Boolean)])];
  $("#platformList").innerHTML = uniq("platform", ["PC", "PS5", "PS4", "Xbox Series X|S", "Xbox One"]).map((v) => `<option value="${esc(v)}">`).join("");
  $("#categoryList").innerHTML = uniq("category", ["Accounts", "Money drops", "Services"]).map((v) => `<option value="${esc(v)}">`).join("");
}

function mediaThumb(p) {
  const m = (p.media || []).find((x) => x.type === "image") || (p.media || [])[0];
  const inner = !m ? esc((p.platform || p.title || "?").slice(0, 4))
    : m.type === "video" ? `<video src="${esc(m.url)}#t=0.5" muted preload="metadata"></video>` : `<img src="${esc(m.url)}" alt="" loading="lazy">`;
  return `<div class="pthumb">${inner}${(p.media || []).length > 1 ? `<span class="count">${p.media.length}</span>` : ""}</div>`;
}

function renderProducts() {
  const q = ($("#productSearch").value || "").toLowerCase();
  const list = D.products.filter((p) => !q || `${p.title} ${p.platform} ${p.category}`.toLowerCase().includes(q));
  if (!D.products.length) {
    $("#productList").innerHTML = `<div class="panel empty-state"><p>No products yet.</p><br><button class="btn" data-new-product>+ Add your first product</button></div>`;
    return;
  }
  $("#productList").innerHTML = list.map((p) => {
    const st = p.stock === null || p.stock === undefined ? "Unlimited" : p.stock <= 0 ? "Sold out" : `${p.stock} in stock`;
    const stCls = p.stock === null || p.stock === undefined ? "" : p.stock <= 0 ? "out" : p.stock <= 5 ? "low" : "";
    return `
    <div class="prow ${p.visible ? "" : "hidden-p"}" data-edit="${esc(p.id)}">
      ${mediaThumb(p)}
      <div>
        <h4>${esc(p.title)}${p.featured ? '<span class="star" title="Featured">★</span>' : ""}</h4>
        <div class="meta">${p.platform ? `<span>${esc(p.platform)}</span>` : ""}${p.category ? `<span>${esc(p.category)}</span>` : ""}${p.badge ? `<span>${esc(p.badge)}</span>` : ""}${p.visible ? "" : "<span>Hidden</span>"}</div>
      </div>
      <div class="pprice">${money(p.price)}</div>
      <div class="pstock ${stCls}">${st}</div>
      <div class="prow-actions">
        <label class="switch mini" title="Visible in store" data-stop><input type="checkbox" data-toggle-visible="${esc(p.id)}" ${p.visible ? "checked" : ""}><span></span></label>
        <a class="icon-btn" href="/?p=${encodeURIComponent(p.id)}" target="_blank" rel="noopener" title="View in store" data-stop>${ICON.eye}</a>
        <button class="icon-btn" data-dup="${esc(p.id)}" title="Duplicate">${ICON.dup}</button>
        <button class="icon-btn" data-edit-btn="${esc(p.id)}" title="Edit">${ICON.edit}</button>
        <button class="icon-btn danger" data-del="${esc(p.id)}" title="Delete">${ICON.trash}</button>
      </div>
    </div>`;
  }).join("") || `<div class="panel empty-state">No products match.</div>`;
}

$("#productSearch").addEventListener("input", renderProducts);

// ---- editor
let editing = null; // { id, media: [], uploads: [] }

function openEditor(p) {
  const f = $("#productForm");
  f.reset();
  editing = { id: p ? p.id : null, media: p ? [...(p.media || [])] : [], uploads: [] };
  $("#editorTitle").textContent = p ? "Edit product" : "New product";
  $("#deleteProduct").hidden = !p;
  const v = p || { visible: true, featured: false };
  f.elements.title.value = v.title || "";
  f.platform.value = v.platform || "";
  f.category.value = v.category || "";
  f.badge.value = v.badge || "";
  f.price.value = v.price ?? "";
  f.compareAt.value = v.compareAt ?? "";
  f.stock.value = v.stock ?? "";
  f.short.value = v.short || "";
  f.features.value = (v.features || []).join("\n");
  f.description.value = v.description || "";
  f.visible.checked = v.visible !== false;
  f.featured.checked = !!v.featured;
  renderMedia();
  openModal("productModal");
  setTimeout(() => f.elements.title.focus(), 100);
}

function renderMedia() {
  const items = editing.media.map((m, i) => `
    <div class="mitem">
      ${m.type === "video" ? `<video src="${esc(m.url)}#t=0.5" muted preload="metadata"></video>` : `<img src="${esc(m.url)}" alt="">`}
      ${i === 0 ? '<span class="cover">Cover</span>' : ""}
      ${m.type === "video" ? '<span class="kind">VIDEO</span>' : ""}
      <div class="mactions">
        ${i > 0 ? `<button type="button" data-mv="${i}" data-dir="-1" title="Move left">◀</button>` : ""}
        ${i > 0 ? `<button type="button" data-cover="${i}" title="Make cover">★</button>` : ""}
        ${i < editing.media.length - 1 ? `<button type="button" data-mv="${i}" data-dir="1" title="Move right">▶</button>` : ""}
        <button type="button" class="del" data-mdel="${i}" title="Remove">✕</button>
      </div>
    </div>`);
  const ups = editing.uploads.map((u) => `
    <div class="mitem uploading"><div>${esc(u.name.length > 22 ? u.name.slice(0, 20) + "…" : u.name)}<div class="progress"><div style="width:${Math.round(u.pct * 100)}%"></div></div></div></div>`);
  $("#mediaGrid").innerHTML = items.join("") + ups.join("");
}

async function handleFiles(files) {
  for (const file of files) {
    const u = { name: file.name, pct: 0 };
    editing.uploads.push(u);
    renderMedia();
    const ed = editing;
    uploadFile(file, (pct) => { u.pct = pct; if (editing === ed) renderMedia(); })
      .then((res) => { ed.media.push({ url: res.url, type: res.type }); })
      .catch((ex) => toast(`${file.name}: ${ex.message}`, false))
      .finally(() => { ed.uploads = ed.uploads.filter((x) => x !== u); if (editing === ed) renderMedia(); });
  }
}

$("#fileInput").addEventListener("change", (e) => { handleFiles([...e.target.files]); e.target.value = ""; });
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => handleFiles([...e.dataTransfer.files]));
drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#fileInput").click(); } });

$("#mediaGrid").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const m = editing.media;
  if (b.dataset.mdel !== undefined) m.splice(+b.dataset.mdel, 1);
  if (b.dataset.mv !== undefined) {
    const i = +b.dataset.mv, j = i + +b.dataset.dir;
    [m[i], m[j]] = [m[j], m[i]];
  }
  if (b.dataset.cover !== undefined) m.unshift(...m.splice(+b.dataset.cover, 1));
  renderMedia();
});

$("#productForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (editing.uploads.length) return toast("Wait for uploads to finish first", false);
  const f = e.target;
  const body = {
    title: f.elements.title.value, platform: f.platform.value, category: f.category.value, badge: f.badge.value,
    price: f.price.value, compareAt: f.compareAt.value, stock: f.stock.value, short: f.short.value,
    features: f.features.value, description: f.description.value,
    visible: f.visible.checked, featured: f.featured.checked, media: editing.media,
  };
  const btn = $("#saveProduct");
  btn.disabled = true;
  try {
    if (editing.id) await api("PUT", `/api/admin/products/${editing.id}`, body);
    else await api("POST", "/api/admin/products", body);
    closeModal($("#productModal"));
    toast(editing.id ? "Product updated" : "Product created");
    await refresh();
  } catch (ex) {
    toast(ex.message, false);
  } finally {
    btn.disabled = false;
  }
});

async function deleteProduct(id) {
  const p = D.products.find((x) => x.id === id);
  if (!p || !confirm(`Delete "${p.title}"? Its uploaded images and videos will be removed too.`)) return false;
  try {
    await api("DELETE", `/api/admin/products/${id}`);
    toast("Product deleted");
    await refresh();
    return true;
  } catch (ex) { toast(ex.message, false); return false; }
}

$("#deleteProduct").addEventListener("click", async () => {
  if (await deleteProduct(editing.id)) closeModal($("#productModal"));
});

// ------------------------------------------------------------------ orders
function ordersTable(list, compact = false) {
  if (!list.length) return `<div class="empty-state">No orders yet.</div>`;
  return `<table class="table"><thead><tr>
    <th>Order</th><th class="hide-sm">Date</th><th>Customer</th>${compact ? "" : '<th class="hide-sm">Items</th><th class="hide-sm">Payment</th>'}<th>Total</th><th>Status</th>
  </tr></thead><tbody>${list.map((o) => `
    <tr data-order="${esc(o.id)}">
      <td class="mono c-id">${esc(o.id)}</td>
      <td class="hide-sm muted">${fmtDate(o.createdAt)}</td>
      <td class="c-cust">${o.customerName ? `${esc(o.customerName)} · ` : ""}${esc(o.email)}${o.contact ? `<br><small class="muted">${esc(o.contact)}</small>` : ""}</td>
      ${compact ? "" : `<td class="hide-sm">${o.items.map((i) => `${esc(i.title)}${i.qty > 1 ? ` ×${i.qty}` : ""}`).join(", ")}</td><td class="hide-sm muted">${esc(o.payment || "-")}</td>`}
      <td class="c-total"><strong>${money(o.total)}</strong></td>
      <td class="c-status"><span class="status ${o.status}">${o.status}</span></td>
    </tr>`).join("")}</tbody></table>`;
}

function renderOrders() {
  const counts = { all: D.orders.length };
  STATUSES.forEach((s) => (counts[s] = D.orders.filter((o) => o.status === s).length));
  $("#orderFilter").innerHTML = ["all", ...STATUSES].map((s) => `<button class="${orderFilter === s ? "active" : ""}" data-ofilter="${s}">${s}<small>${counts[s]}</small></button>`).join("");
  const q = ($("#orderSearch").value || "").toLowerCase();
  const list = D.orders.filter((o) => (orderFilter === "all" || o.status === orderFilter) &&
    (!q || `${o.id} ${o.email} ${o.contact} ${o.items.map((i) => i.title).join(" ")}`.toLowerCase().includes(q)));
  $("#orderTable").innerHTML = ordersTable(list);
}

$("#orderSearch").addEventListener("input", renderOrders);

// ------------------------------------------------------------------ customers
function customersTable(list) {
  if (!list.length) {
    return `<div class="empty-state">${D.customers.length ? "No customers match." : "No customers yet. They'll show up here as soon as someone signs up."}</div>`;
  }
  return `<table class="table"><thead><tr>
    <th>Customer</th><th class="hide-sm">Telegram / Discord</th><th>Joined</th><th class="hide-sm">Orders</th><th>Spent</th><th>Status</th>
  </tr></thead><tbody>${list.map((c) => `
    <tr data-customer="${esc(c.id)}">
      <td class="c-id"><strong>${esc(c.name || c.email.split("@")[0])}</strong><br><small class="muted">${esc(c.email)}</small></td>
      <td class="hide-sm muted">${esc(c.contact || "-")}</td>
      <td class="c-cust muted">${fmtDate(c.createdAt)}<span class="show-sm"> · ${c.orders} order${c.orders === 1 ? "" : "s"}</span></td>
      <td class="hide-sm">${c.orders}</td>
      <td class="c-total"><strong>${money(c.spent)}</strong></td>
      <td class="c-status"><span class="status ${c.disabled ? "cancelled" : "delivered"}">${c.disabled ? "disabled" : "active"}</span></td>
    </tr>`).join("")}</tbody></table>`;
}

function renderCustomers() {
  const all = D.customers || [];
  const counts = { all: all.length, active: all.filter((c) => !c.disabled).length, disabled: all.filter((c) => c.disabled).length };
  $("#customerFilter").innerHTML = ["all", "active", "disabled"]
    .map((k) => `<button class="${customerFilter === k ? "active" : ""}" data-cfilter="${k}">${k}<small>${counts[k]}</small></button>`).join("");
  const q = ($("#customerSearch").value || "").toLowerCase();
  const list = all.filter((c) => (customerFilter === "all" || (customerFilter === "disabled") === c.disabled) &&
    (!q || `${c.name} ${c.email} ${c.contact}`.toLowerCase().includes(q)));
  $("#customerTable").innerHTML = customersTable(list);
}

$("#customerSearch").addEventListener("input", renderCustomers);

function openCustomer(id) {
  const c = D.customers.find((x) => x.id === id);
  if (!c) return;
  const orders = D.orders.filter((o) => o.customerId === c.id);
  const when = (t) => (t ? new Date(t * 1000).toLocaleString() : "-");
  $("#customerTitle").textContent = c.name || c.email;
  $("#customerBody").innerHTML = `
    <div class="od">
      <div class="od-grid">
        <div><small>Name</small><span>${esc(c.name || "-")}</span></div>
        <div><small>Email</small><span>${esc(c.email)}</span></div>
        <div><small>Telegram / Discord</small><span>${esc(c.contact || "-")}</span></div>
        <div><small>Status</small><span><span class="status ${c.disabled ? "cancelled" : "delivered"}">${c.disabled ? "disabled" : "active"}</span></span></div>
        <div><small>Signed up</small><span>${when(c.createdAt)}</span></div>
        <div><small>Last sign-in</small><span>${when(c.lastLoginAt)}</span></div>
        <div><small>Orders</small><span>${c.orders}</span></div>
        <div><small>Total spent (paid)</small><span>${money(c.spent)}</span></div>
      </div>
      <div>
        <label style="margin-bottom:.5rem">Their orders</label>
        ${orders.length ? `<div class="panel flush">${ordersTable(orders, true)}</div>` : `<div class="empty-state small">No orders yet.</div>`}
      </div>
      <div id="tempPwBox"></div>
      <div class="od-actions">
        <button class="btn danger ghost" id="cDelete">Delete</button>
        <div class="spacer"></div>
        <button class="btn ghost" id="cToggle">${c.disabled ? "Enable account" : "Disable account"}</button>
        <button class="btn" id="cReset">Reset password</button>
      </div>
    </div>`;

  $("#cReset").onclick = async () => {
    if (!confirm(`Reset the password for ${c.email}?\n\nThey'll be signed out everywhere and will need the new temporary password to sign in.`)) return;
    try {
      const { tempPassword } = await api("POST", `/api/admin/customers/${c.id}/reset-password`);
      $("#tempPwBox").innerHTML = `
        <div class="temp-pw">
          <small>New temporary password (only shown this once)</small>
          <div class="temp-row"><code>${esc(tempPassword)}</code><button type="button" class="btn sm" id="copyTemp">Copy</button></div>
          <p class="muted small">Send it to the customer, e.g. on Telegram. They can change it under My account → Change password.</p>
        </div>`;
      $("#copyTemp").onclick = () => navigator.clipboard.writeText(tempPassword).then(() => toast("Temporary password copied"));
    } catch (ex) { toast(ex.message, false); }
  };
  $("#cToggle").onclick = async () => {
    const disable = !c.disabled;
    if (disable && !confirm(`Disable ${c.email}?\n\nThey'll be signed out and can't sign in or buy until you enable the account again.`)) return;
    try {
      await api("PUT", `/api/admin/customers/${c.id}`, { disabled: disable });
      toast(disable ? "Account disabled" : "Account enabled");
      await refresh();
      openCustomer(c.id);
    } catch (ex) { toast(ex.message, false); }
  };
  $("#cDelete").onclick = async () => {
    if (!confirm(`Delete the account ${c.email}?\n\nTheir past orders stay in your Orders list. This can't be undone.`)) return;
    try {
      await api("DELETE", `/api/admin/customers/${c.id}`);
      toast("Customer deleted");
      closeModal($("#customerModal"));
      await refresh();
    } catch (ex) { toast(ex.message, false); }
  };
  openModal("customerModal");
}

function openOrder(id) {
  const o = D.orders.find((x) => x.id === id);
  if (!o) return;
  let status = o.status;
  const cust = o.customerId ? D.customers.find((c) => c.id === o.customerId) : null;
  $("#orderTitle").textContent = o.id;
  $("#orderBody").innerHTML = `
    <div class="od">
      <div class="od-grid">
        <div><small>Customer account</small><span>${cust
          ? `<button type="button" class="link accent" data-open-customer="${esc(cust.id)}">${esc(cust.name || cust.email)} →</button>`
          : o.customerId ? "Account deleted" : "-"}</span></div>
        <div><small>Email</small><span>${esc(o.email)}</span></div>
        <div><small>Contact</small><span>${esc(o.contact || "-")}</span></div>
        <div><small>Placed</small><span>${new Date(o.createdAt * 1000).toLocaleString()}</span></div>
        <div><small>Payment method</small><span>${esc(o.payment || "-")}</span></div>
      </div>
      <div class="od-items">
        ${o.items.map((i) => `<div class="ln"><span>${esc(i.title)}${i.platform ? ` · ${esc(i.platform)}` : ""} × ${i.qty}</span><span>${money(i.price * i.qty)}</span></div>`).join("")}
        <div class="ln tot"><span>Total</span><span>${money(o.total)}</span></div>
      </div>
      <div>
        <label style="margin-bottom:.5rem">Status</label>
        <div class="status-pick">${STATUSES.map((s) => `<button type="button" class="${s} ${s === status ? "active" : ""}" data-st="${s}">${s}</button>`).join("")}</div>
      </div>
      <label>Delivery details <small>- shown to the customer in <b>My orders</b> once status is <b>Delivered</b> (e.g. login email + password)</small>
        <textarea class="input mono" id="odDelivery" rows="5">${esc(o.delivery || "")}</textarea></label>
      <label>Private note <small>(only you see this)</small>
        <textarea class="input" id="odNote" rows="2">${esc(o.note || "")}</textarea></label>
      <div class="od-actions">
        <button class="btn danger ghost" id="odDelete">Delete</button>
        <div class="spacer"></div>
        <button class="btn ghost" id="odCopy">Copy email</button>
        <button class="btn" id="odSave">Save</button>
      </div>
    </div>`;
  $(".status-pick").onclick = (e) => {
    const b = e.target.closest("[data-st]");
    if (!b) return;
    status = b.dataset.st;
    $$(".status-pick button").forEach((x) => x.classList.toggle("active", x === b));
  };
  $("#odCopy").onclick = () => navigator.clipboard.writeText(o.email).then(() => toast("Email copied"));
  $("#odSave").onclick = async () => {
    const delivery = $("#odDelivery").value;
    if (status === "delivered" && !delivery.trim() && !confirm("Mark as delivered with no delivery details?")) return;
    try {
      await api("PUT", `/api/admin/orders/${o.id}`, { status, delivery, note: $("#odNote").value });
      toast("Order saved");
      closeModal($("#orderModal"));
      await refresh();
    } catch (ex) { toast(ex.message, false); }
  };
  $("#odDelete").onclick = async () => {
    if (!confirm(`Delete order ${o.id}? This can't be undone.`)) return;
    try {
      await api("DELETE", `/api/admin/orders/${o.id}`);
      toast("Order deleted");
      closeModal($("#orderModal"));
      await refresh();
    } catch (ex) { toast(ex.message, false); }
  };
  openModal("orderModal");
}

// ------------------------------------------------------------------ settings
const REPEATERS = {
  stats: { max: 4, add: "Add stat", fields: [["value", "Value", "input", "2,400+"], ["label", "Label", "input", "Orders delivered"]] },
  paymentMethods: { max: 10, add: "Add payment method", fields: [
    ["name", "Name", "input", "Cash App"],
    ["link", "Pay link (optional, must start with https://)", "input", "https://cash.app/$yourtag"],
    ["instructions", "Instructions shown after checkout", "textarea", "Send the exact total to $yourtag with your order ID in the note."],
    ["qr", "QR code image (optional)", "image", ""],
  ] },
  reviews: { max: 60, add: "Add review", fields: [["name", "Name", "input", "Customer"], ["rating", "Stars (1-5)", "number", "5"], ["text", "Review", "textarea", "Great service!"]] },
  faq: { max: 30, add: "Add question", fields: [["q", "Question", "input", ""], ["a", "Answer", "textarea", ""]] },
};
let rep = {};
let slots = {};

function fillSettings() {
  const s = D.settings;
  const f = $("#settingsForm");
  ["storeName", "currency", "announcement", "heroKicker", "heroTitle", "heroSubtitle", "discordUrl", "telegram", "boostText", "supportEmail", "footerText"].forEach((k) => (f[k].value = s[k] || ""));
  f.accent.value = s.accent || "#9b5cff";
  $("#accentHex").textContent = f.accent.value;
  rep = {};
  Object.keys(REPEATERS).forEach((k) => { rep[k] = JSON.parse(JSON.stringify(s[k] || [])); renderRepeater(k); });
  slots = { logo: s.logo || "", heroVideo: s.heroVideo || "" };
  Object.keys(slots).forEach(renderSlot);
}

function renderRepeater(key) {
  const cfg = REPEATERS[key];
  const el = $(`[data-repeater="${key}"]`);
  el.className = "rep";
  el.innerHTML = rep[key].map((item, i) => `
    <div class="rep-item">
      <div class="rep-fields">${cfg.fields.map(([name, label, type, ph]) => type === "image" ? `
        <div class="full rep-image"><span>${label}</span>
          <div class="slot">
            <div class="prev">${item[name] ? `<img src="${esc(item[name])}" alt="">` : "None"}</div>
            <div class="slot-actions">
              <label class="btn ghost sm">${item[name] ? "Replace" : "Upload"}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-rep-upload="${key}" data-ri="${i}" data-rf="${name}" hidden></label>
              ${item[name] ? `<button type="button" class="link" data-rep-clear="${key}" data-ri="${i}" data-rf="${name}">Remove</button>` : ""}
            </div>
          </div>
        </div>` : `
        <label class="${type === "textarea" ? "full" : ""}">${label}
          ${type === "textarea"
            ? `<textarea class="input" rows="2" data-rk="${key}" data-ri="${i}" data-rf="${name}" placeholder="${esc(ph)}">${esc(item[name])}</textarea>`
            : `<input class="input" ${type === "number" ? 'type="number" min="1" max="5"' : ""} data-rk="${key}" data-ri="${i}" data-rf="${name}" value="${esc(item[name])}" placeholder="${esc(ph)}">`}
        </label>`).join("")}
      </div>
      <button type="button" class="icon-btn danger" data-rdel="${key}" data-ri="${i}" title="Remove">${ICON.trash}</button>
    </div>`).join("") +
    (rep[key].length < cfg.max ? `<button type="button" class="btn ghost sm rep-add" data-radd="${key}">+ ${cfg.add}</button>` : "");
}

function renderSlot(key) {
  const el = $(`[data-slot="${key}"]`);
  const url = slots[key];
  const isVid = /\.(mp4|webm|mov|m4v)$/i.test(url);
  el.innerHTML = `
    <div class="prev">${!url ? "None" : isVid ? `<video src="${esc(url)}" muted autoplay loop playsinline></video>` : `<img src="${esc(url)}" alt="">`}</div>
    <div class="slot-actions">
      <label class="btn ghost sm">${url ? "Replace" : "Upload"}<input type="file" accept="${esc(el.dataset.accept)}" data-slot-input="${key}" hidden></label>
      ${url ? `<button type="button" class="link" data-slot-clear="${key}">Remove</button>` : ""}
      <span class="muted small" data-slot-status="${key}"></span>
    </div>`;
}

$("#settingsForm").addEventListener("submit", (e) => e.preventDefault());

$("#settingsForm").addEventListener("input", (e) => {
  const t = e.target;
  if (t.dataset.rk) rep[t.dataset.rk][+t.dataset.ri][t.dataset.rf] = t.value;
  if (t.name === "accent") $("#accentHex").textContent = t.value;
});

$("#settingsForm").addEventListener("change", async (e) => {
  const t = e.target;
  if (t.dataset.repUpload && t.files[0]) {
    try {
      toast("Uploading...");
      const res = await uploadFile(t.files[0]);
      rep[t.dataset.repUpload][+t.dataset.ri][t.dataset.rf] = res.url;
      renderRepeater(t.dataset.repUpload);
      toast("Uploaded. Click Save changes to apply.");
    } catch (ex) { toast(ex.message, false); }
    return;
  }
  const key = e.target.dataset.slotInput;
  if (!key || !e.target.files[0]) return;
  const status = $(`[data-slot-status="${key}"]`);
  try {
    const res = await uploadFile(e.target.files[0], (p) => (status.textContent = `Uploading ${Math.round(p * 100)}%`));
    slots[key] = res.url;
    renderSlot(key);
    toast("Uploaded. Click Save changes to apply.");
  } catch (ex) {
    status.textContent = "";
    toast(ex.message, false);
  }
});

$("#settingsForm").addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.radd) {
    const key = t.dataset.radd;
    rep[key].push(Object.fromEntries(REPEATERS[key].fields.map(([n]) => [n, n === "rating" ? 5 : ""])));
    renderRepeater(key);
  } else if (t.dataset.rdel) {
    rep[t.dataset.rdel].splice(+t.dataset.ri, 1);
    renderRepeater(t.dataset.rdel);
  } else if (t.dataset.slotClear) {
    slots[t.dataset.slotClear] = "";
    renderSlot(t.dataset.slotClear);
  } else if (t.dataset.repClear) {
    rep[t.dataset.repClear][+t.dataset.ri][t.dataset.rf] = "";
    renderRepeater(t.dataset.repClear);
  }
});

$("#saveSettings").addEventListener("click", async () => {
  const f = $("#settingsForm");
  const body = { ...rep, ...slots };
  ["storeName", "currency", "accent", "announcement", "heroKicker", "heroTitle", "heroSubtitle", "discordUrl", "telegram", "boostText", "supportEmail", "footerText"].forEach((k) => (body[k] = f[k].value));
  if (body.discordUrl && !body.discordUrl.startsWith("https://")) return toast("Discord URL must start with https://", false);
  const btn = $("#saveSettings");
  btn.disabled = true;
  try {
    await api("PUT", "/api/admin/settings", body);
    await refresh();
    fillSettings();
    toast("Settings saved. Your store is updated.");
  } catch (ex) { toast(ex.message, false); } finally { btn.disabled = false; }
});

$("#pwForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    await api("POST", "/api/admin/password", { current: f.current.value, new: f.new.value });
    f.reset();
    toast("Password updated. Other sessions were signed out.");
  } catch (ex) { toast(ex.message, false); }
});

// ------------------------------------------------------------------ modals + global clicks
function openModal(id) { $(`#${id}`).classList.add("open"); document.body.classList.add("lock"); }
function closeModal(m) {
  if (!m) return;
  m.classList.remove("open");
  $$("video", m).forEach((v) => v.pause());
  if (!$(".modal.open")) document.body.classList.remove("lock");
}

document.addEventListener("click", async (e) => {
  const t = e.target;
  if (t.closest("[data-close]")) return closeModal(t.closest(".modal"));
  const tab = t.closest("[data-tab]");
  if (tab) return goTab(tab.dataset.tab);
  const go = t.closest("[data-goto]");
  if (go) return goTab(go.dataset.goto);
  if (t.closest("[data-new-product]")) return openEditor(null);
  const of = t.closest("[data-ofilter]");
  if (of) { orderFilter = of.dataset.ofilter; return renderOrders(); }
  const cf = t.closest("[data-cfilter]");
  if (cf) { customerFilter = cf.dataset.cfilter; return renderCustomers(); }
  const oc = t.closest("[data-open-customer]");
  if (oc) { closeModal(t.closest(".modal")); return openCustomer(oc.dataset.openCustomer); }
  const orow = t.closest("[data-order]");
  if (orow) { closeModal(t.closest(".modal")); return openOrder(orow.dataset.order); }
  const crow = t.closest("[data-customer]");
  if (crow) return openCustomer(crow.dataset.customer);

  const vis = t.closest("[data-toggle-visible]");
  if (vis) {
    const p = D.products.find((x) => x.id === vis.dataset.toggleVisible);
    try {
      await api("PUT", `/api/admin/products/${p.id}`, { ...p, visible: vis.checked });
      toast(vis.checked ? "Product is now visible" : "Product hidden from store");
      await refresh();
    } catch (ex) { toast(ex.message, false); vis.checked = !vis.checked; }
    return;
  }
  if (t.closest("[data-stop]")) return;
  const dup = t.closest("[data-dup]");
  if (dup) {
    const p = D.products.find((x) => x.id === dup.dataset.dup);
    try {
      await api("POST", "/api/admin/products", { ...p, title: `${p.title} (copy)`, visible: false });
      toast("Duplicated as a hidden draft");
      await refresh();
    } catch (ex) { toast(ex.message, false); }
    return;
  }
  const del = t.closest("[data-del]");
  if (del) return deleteProduct(del.dataset.del);
  const edit = t.closest("[data-edit-btn]") || t.closest("[data-edit]");
  if (edit) return openEditor(D.products.find((x) => x.id === (edit.dataset.editBtn || edit.dataset.edit)));
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { const m = $$(".modal.open").pop(); if (m) closeModal(m); }
});

// ------------------------------------------------------------------ boot
(async () => {
  try {
    const me = await fetch("/api/admin/me").then((r) => r.json());
    $("#setupHint").hidden = me.setup;
    if (!me.authed) return showLogin();
    await showApp();
    openTabFromHash();
  } catch {
    showLogin();
    $("#loginErr").textContent = "Can't reach the server. Is it running?";
  }
})();
