"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.8 7L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
  cart: '<svg viewBox="0 0 24 24"><path d="M3 4h2l2.4 11.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 2-1.5L21 8H6"/><circle cx="10" cy="20.5" r="1.3"/><circle cx="17" cy="20.5" r="1.3"/></svg>',
  badge: '<svg viewBox="0 0 24 24"><path d="m9 12 2 2 4-4"/><circle cx="12" cy="12" r="9"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
};

let S = {};
let P = [];
let ME = null;            // signed-in customer, or null
let pendingAction = null; // what to do right after the customer signs in (e.g. continue to checkout)
let authMode = "signup";
let authReason = "";
let cart = [];
try { cart = JSON.parse(localStorage.getItem("cart") || "[]").filter((i) => i && i.id && i.qty > 0); } catch { cart = []; }
const state = { platform: "All", q: "", sort: "featured" };

const money = (n) => `${esc(S.currency || "$")}${Number(n || 0).toFixed(2)}`;
const isVideoUrl = (u) => /\.(mp4|webm|mov|m4v)$/i.test(u || "");
const byId = (id) => P.find((p) => p.id === id);
const firstImage = (p) => (p.media || []).find((m) => m.type === "image");
const firstVideo = (p) => (p.media || []).find((m) => m.type === "video");
const isSoldOut = (p) => p.stock !== null && p.stock !== undefined && p.stock <= 0;
const maxQty = (p) => (p.stock === null || p.stock === undefined ? 99 : Math.max(0, Math.min(99, p.stock)));
const initials = (t) => (t || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

function hexToRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || "");
  if (!m) return "155, 92, 255";
  const n = parseInt(m[1], 16);
  return `${n >> 16}, ${(n >> 8) & 255}, ${n & 255}`;
}

function thumbHTML(p, cls = "") {
  const img = firstImage(p);
  if (img) return `<img class="${cls}" src="${esc(img.url)}" alt="${esc(p.title)}" loading="lazy">`;
  const vid = firstVideo(p);
  if (vid) return `<video class="${cls}" src="${esc(vid.url)}#t=0.5" muted playsinline preload="metadata"></video>`;
  return `<div class="placeholder ${cls}">${esc(p.platform || initials(p.title))}</div>`;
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
  try { d = await r.json(); } catch { /* empty body */ }
  if (!r.ok) {
    const e = new Error(d.error || "Something went wrong. Please try again.");
    e.status = r.status;
    throw e;
  }
  return d;
}

async function loadMe() {
  try { ME = (await api("GET", "/api/account/me")).customer; } catch { ME = null; }
}

// ------------------------------------------------------------------ boot
async function init() {
  const meReady = loadMe();
  try {
    const r = await fetch("/api/store");
    if (!r.ok) throw new Error();
    const d = await r.json();
    S = d.settings || {};
    P = d.products || [];
  } catch {
    $("#grid").innerHTML = "";
    toast("Couldn't load the store. Please refresh.", false);
    return;
  }
  await meReady;
  renderAccountUI();
  cart = cart.filter((i) => byId(i.id));
  applySettings();
  renderChips();
  renderGrid();
  renderCart();
  setupReveal();
  onScroll(); // page height changed after loading products; re-check which tab is active
  const pid = new URLSearchParams(location.search).get("p");
  if (pid && byId(pid)) openProduct(pid);
}

function applySettings() {
  const root = document.documentElement.style;
  root.setProperty("--accent", S.accent || "#9b5cff");
  root.setProperty("--accent-rgb", hexToRgb(S.accent));
  document.title = `${S.storeName || "Store"} | ${S.heroTitle || "Shop"}`;

  const name = S.storeName || "Store";
  let split = -1;
  for (let i = name.length - 1; i > 0; i--) if (/[A-Z]/.test(name[i]) || name[i - 1] === " ") { split = i; break; }
  const logo = S.logo
    ? `<img src="${esc(S.logo)}" alt="${esc(name)}">`
    : split > 0 ? `${esc(name.slice(0, split))}<span>${esc(name.slice(split))}</span>` : esc(name);
  $$(".js-logo").forEach((el) => (el.innerHTML = logo));
  $$(".js-store-name").forEach((el) => (el.textContent = name));

  const ann = $("#announce");
  ann.textContent = S.announcement || "";
  ann.hidden = !S.announcement;

  $("#heroKicker .txt").textContent = S.heroKicker || "";
  $("#heroKicker").hidden = !S.heroKicker;
  const t = S.heroTitle || "";
  const cut = t.indexOf(". ");
  $("#heroTitle").innerHTML = cut > -1 ? `${esc(t.slice(0, cut + 1))}<br><span class="grad">${esc(t.slice(cut + 2))}</span>` : `<span class="grad">${esc(t)}</span>`;
  $("#heroSubtitle").textContent = S.heroSubtitle || "";

  if (S.heroVideo) {
    $("#heroMedia").innerHTML = isVideoUrl(S.heroVideo)
      ? `<video src="${esc(S.heroVideo)}" autoplay muted loop playsinline></video>`
      : `<img src="${esc(S.heroVideo)}" alt="">`;
  }

  $("#stats").innerHTML = (S.stats || []).map((x) => `<div class="stat"><strong>${esc(x.value)}</strong><small>${esc(x.label)}</small></div>`).join("");

  $$(".js-discord").forEach((el) => { el.hidden = !S.discordUrl; if (S.discordUrl) el.href = S.discordUrl; });
  const tg = S.telegram ? `https://t.me/${encodeURIComponent(S.telegram)}` : "";
  $$(".js-telegram").forEach((el) => { el.hidden = !tg; if (tg) el.href = tg; });
  $$(".js-telegram-handle").forEach((el) => (el.textContent = S.telegram ? `@${S.telegram}` : ""));
  $$(".js-no-telegram").forEach((el) => (el.hidden = !!tg));
  $("#boost").hidden = !tg;
  $("#boostText").textContent = S.boostText || "";
  const se = $("#supportEmail");
  se.hidden = !S.supportEmail;
  if (S.supportEmail) { se.href = `mailto:${S.supportEmail}`; se.textContent = S.supportEmail; }

  const reviews = S.reviews || [];
  $("#reviews").hidden = !reviews.length;
  $$(".js-has-reviews").forEach((el) => (el.hidden = !reviews.length));
  if (reviews.length) {
    const avg = reviews.reduce((a, r) => a + (r.rating || 5), 0) / reviews.length;
    $("#ratingSummary").innerHTML = `<strong>${avg.toFixed(1)}</strong><div><div class="stars">${stars(Math.round(avg))}</div><small>${reviews.length} review${reviews.length === 1 ? "" : "s"}</small></div>`;
    $("#reviewsList").innerHTML = reviews.map((r) => `
      <div class="review reveal">
        <div class="stars">${stars(r.rating)}</div>
        <p>"${esc(r.text)}"</p>
        <div class="review-who"><div class="avatar">${esc(initials(r.name))}</div><div><strong>${esc(r.name)}</strong><small>${ICON.badge}Verified buyer</small></div></div>
      </div>`).join("");
  }

  const faq = S.faq || [];
  $("#faq").hidden = !faq.length;
  $$(".js-has-faq").forEach((el) => (el.hidden = !faq.length));
  $("#faqList").innerHTML = faq.map((f) => `<details class="reveal"><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("");

  $("#footerText").textContent = S.footerText || "";
  $("#year").textContent = new Date().getFullYear();
}

const stars = (n) => "★".repeat(Math.max(0, Math.min(5, n || 5))) + "☆".repeat(5 - Math.max(0, Math.min(5, n || 5)));

// ------------------------------------------------------------------ shop
function renderChips() {
  const counts = {};
  P.forEach((p) => { if (p.platform) counts[p.platform] = (counts[p.platform] || 0) + 1; });
  const plats = Object.keys(counts);
  $("#chips").hidden = plats.length < 2;
  $("#chips").innerHTML = [["All", P.length], ...plats.map((k) => [k, counts[k]])]
    .map(([k, n]) => `<button class="chip ${state.platform === k ? "active" : ""}" data-platform="${esc(k)}">${esc(k)}<small>${n}</small></button>`).join("");
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  let list = P.filter((p) => (state.platform === "All" || p.platform === state.platform) &&
    (!q || [p.title, p.platform, p.category, p.short, p.badge, ...(p.features || [])].join(" ").toLowerCase().includes(q)));
  const sorters = {
    featured: (a, b) => (isSoldOut(a) - isSoldOut(b)) || (b.featured - a.featured) || (b.createdAt - a.createdAt),
    new: (a, b) => b.createdAt - a.createdAt,
    low: (a, b) => a.price - b.price,
    high: (a, b) => b.price - a.price,
  };
  return list.sort(sorters[state.sort] || sorters.featured);
}

function renderGrid() {
  const list = filtered();
  $("#emptyGrid").hidden = list.length > 0;
  $("#grid").innerHTML = list.map((p, i) => {
    const so = isSoldOut(p);
    const img = firstImage(p);
    const vid = firstVideo(p);
    const low = !so && p.stock !== null && p.stock !== undefined && p.stock <= 5;
    return `
    <article class="card ${p.featured ? "featured" : ""}" data-open="${esc(p.id)}" style="animation-delay:${Math.min(i, 8) * 60}ms" tabindex="0">
      <div class="card-media">
        ${thumbHTML(p)}
        ${img && vid ? `<video class="hover-vid" data-src="${esc(vid.url)}" muted loop playsinline preload="none"></video>` : ""}
        <div class="card-tags">
          ${p.platform ? `<span class="tag">${esc(p.platform)}</span>` : "<span></span>"}
          ${p.badge ? `<span class="tag badge">${esc(p.badge)}</span>` : ""}
        </div>
        ${vid ? `<span class="tag vid">${ICON.play}Video</span>` : ""}
        ${so ? `<div class="soldout">Sold out</div>` : ""}
      </div>
      <div class="card-body">
        <h3>${esc(p.title)}</h3>
        ${p.short ? `<p class="short">${esc(p.short)}</p>` : ""}
        ${(p.features || []).length ? `<ul class="card-feats">${p.features.slice(0, 3).map((f) => `<li>${esc(f)}</li>`).join("")}${p.features.length > 3 ? `<li>+${p.features.length - 3} more</li>` : ""}</ul>` : ""}
        ${low ? `<span class="stock-line">Only ${p.stock} left</span>` : ""}
        <div class="card-foot">
          <div class="price">${money(p.price)}${p.compareAt ? `<s>${money(p.compareAt)}</s>` : ""}</div>
          <button class="add-btn" data-add="${esc(p.id)}" ${so ? "disabled" : ""} aria-label="Add to cart">${ICON.plus}</button>
        </div>
      </div>
    </article>`;
  }).join("");

  const play = (v) => { if (!v.src) v.src = v.dataset.src; v.play().then(() => v.classList.add("playing")).catch(() => {}); };
  const stop = (v) => { v.pause(); v.classList.remove("playing"); };

  if (isTouch && "IntersectionObserver" in window) {
    // Phones/tablets have no hover: play a card's preview video while it's mostly on screen.
    if (videoObserver) videoObserver.disconnect();
    videoObserver = new IntersectionObserver((entries) => entries.forEach((en) => {
      const v = $(".hover-vid", en.target);
      en.isIntersecting ? play(v) : stop(v);
    }), { threshold: 0.7 });
    $$(".card").forEach((card) => { if ($(".hover-vid", card)) videoObserver.observe(card); });
  } else {
    $$(".card").forEach((card) => {
      const v = $(".hover-vid", card);
      if (!v) return;
      card.addEventListener("mouseenter", () => play(v));
      card.addEventListener("mouseleave", () => stop(v));
    });
  }
}
const isTouch = window.matchMedia("(hover: none)").matches;
let videoObserver = null;

// ------------------------------------------------------------------ product modal
function openProduct(id) {
  const p = byId(id);
  if (!p) return;
  const media = p.media || [];
  const so = isSoldOut(p);
  let qty = 1;
  const pct = p.compareAt ? Math.round((1 - p.price / p.compareAt) * 100) : 0;
  $("#productBody").innerHTML = `
  <div class="pd">
    <div class="pd-gallery">
      <div class="pd-stage" id="pdStage"></div>
      ${media.length > 1 ? `<div class="pd-thumbs">${media.map((m, i) => `
        <button class="pd-thumb ${i ? "" : "active"}" data-i="${i}" aria-label="Show media ${i + 1}">
          ${m.type === "video" ? `<video src="${esc(m.url)}#t=0.5" muted preload="metadata"></video><span class="play">${ICON.play}</span>` : `<img src="${esc(m.url)}" alt="">`}
        </button>`).join("")}</div>` : ""}
    </div>
    <div class="pd-info">
      <div class="pd-tags">
        ${p.platform ? `<span class="tag">${esc(p.platform)}</span>` : ""}
        ${p.category ? `<span class="tag">${esc(p.category)}</span>` : ""}
        ${p.badge ? `<span class="tag badge">${esc(p.badge)}</span>` : ""}
      </div>
      <h2>${esc(p.title)}</h2>
      <div class="pd-price"><span class="price">${money(p.price)}</span>${p.compareAt ? `<s class="muted">${money(p.compareAt)}</s><span class="save">Save ${pct}%</span>` : ""}</div>
      ${so ? `<span class="stock-line">Sold out</span>` : p.stock !== null && p.stock !== undefined ? `<span class="stock-line ${p.stock > 5 ? "ok" : ""}">${p.stock > 5 ? "In stock" : `Only ${p.stock} left`}</span>` : `<span class="stock-line ok">In stock</span>`}
      ${p.short ? `<p class="pd-short">${esc(p.short)}</p>` : ""}
      ${(p.features || []).length ? `<ul class="pd-feats">${p.features.map((f) => `<li>${ICON.check}<span>${esc(f)}</span></li>`).join("")}</ul>` : ""}
      ${p.description ? `<div class="pd-desc">${esc(p.description)}</div>` : ""}
      <div class="pd-buy">
        <div class="qty lg"><button data-q="-1" aria-label="Less">−</button><span id="pdQty">1</span><button data-q="1" aria-label="More">+</button></div>
        <button class="btn btn-lg" id="pdAdd" ${so ? "disabled" : ""}>${ICON.cart}${so ? "Sold out" : "Add to cart"}</button>
      </div>
      <button class="btn btn-lg ghost full" id="pdBuy" ${so ? "disabled" : ""}>Buy now</button>
      <div class="pd-assure"><span>${ICON.bolt}Fast delivery</span><span>${ICON.shield}Secure checkout</span><span>${ICON.chat}24/7 support</span></div>
    </div>
  </div>`;

  const showStage = (i) => {
    const m = media[i];
    $("#pdStage").innerHTML = !m
      ? `<div class="placeholder">${esc(p.platform || initials(p.title))}</div>`
      : m.type === "video"
        ? `<video src="${esc(m.url)}" controls autoplay muted playsinline></video>`
        : `<img src="${esc(m.url)}" alt="${esc(p.title)}">`;
    $$(".pd-thumb").forEach((t) => t.classList.toggle("active", +t.dataset.i === i));
  };
  showStage(0);

  $("#productBody").onclick = (e) => {
    const th = e.target.closest(".pd-thumb");
    if (th) return showStage(+th.dataset.i);
    const q = e.target.closest("[data-q]");
    if (q) {
      qty = Math.max(1, Math.min(maxQty(p) || 1, qty + +q.dataset.q));
      $("#pdQty").textContent = qty;
    }
  };
  $("#pdAdd").onclick = () => { if (addToCart(p.id, qty)) closeModal($('[data-modal="product"]')); };
  $("#pdBuy").onclick = () => { if (addToCart(p.id, qty, true)) { closeModal($('[data-modal="product"]')); startCheckout(); } };

  history.replaceState(null, "", `?p=${encodeURIComponent(p.id)}`);
  openModal("product");
}

// ------------------------------------------------------------------ cart
function saveCart() { localStorage.setItem("cart", JSON.stringify(cart)); }

function addToCart(id, qty = 1, silent = false) {
  const p = byId(id);
  if (!p || isSoldOut(p)) return false;
  const line = cart.find((i) => i.id === id);
  const current = line ? line.qty : 0;
  const allowed = Math.min(maxQty(p), current + qty);
  if (allowed <= current) { toast(`Only ${maxQty(p)} available`, false); return false; }
  if (line) line.qty = allowed; else cart.push({ id, qty: allowed });
  saveCart();
  renderCart(true);
  if (!silent) toast(`${p.title} added to cart`);
  return true;
}

function cartTotals() {
  let total = 0, savings = 0, count = 0;
  cart.forEach((i) => {
    const p = byId(i.id);
    if (!p) return;
    total += p.price * i.qty;
    if (p.compareAt) savings += (p.compareAt - p.price) * i.qty;
    count += i.qty;
  });
  return { total, savings, count };
}

function renderCart(bump = false) {
  const { total, savings, count } = cartTotals();
  $$(".js-cart-count").forEach((badge) => {
    badge.textContent = count;
    badge.hidden = count === 0 && badge.closest(".tabbar") !== null;
    if (bump) { badge.classList.remove("bump"); void badge.offsetWidth; badge.classList.add("bump"); }
  });
  $("#cartFoot").hidden = !cart.length;
  $("#cartItems").innerHTML = cart.length ? cart.map((i) => {
    const p = byId(i.id);
    return `
    <div class="cart-item">
      <div class="cart-thumb">${thumbHTML(p)}</div>
      <div><h4>${esc(p.title)}</h4><small>${esc(p.platform || "")}</small></div>
      <div class="right">
        <strong>${money(p.price * i.qty)}</strong>
        <div class="qty"><button data-cq="-1" data-id="${esc(p.id)}">−</button><span>${i.qty}</span><button data-cq="1" data-id="${esc(p.id)}">+</button></div>
        <button class="remove" data-remove="${esc(p.id)}">Remove</button>
      </div>
    </div>`;
  }).join("") : `<div class="cart-empty">${ICON.cart}<p>Your cart is empty.</p><button class="btn ghost" data-close>Keep shopping</button></div>`;
  $("#cartTotal").innerHTML = money(total);
  $("#cartSavings").hidden = savings <= 0;
  $("#cartSavings").innerHTML = `<span>You save</span><span>${money(savings)}</span>`;
}

// ------------------------------------------------------------------ accounts
const displayName = (c) => (c ? c.name || c.email.split("@")[0] : "");

function renderAccountUI() {
  const name = displayName(ME);
  const first = name.split(/\s+/)[0] || "";
  $$(".js-account-label").forEach((el) => (el.textContent = ME ? (first.length > 12 ? first.slice(0, 11) + "…" : first) : "Sign in"));
  $$(".js-account-avatar").forEach((el) => (el.innerHTML = ME ? `<span class="ini">${esc(initials(name))}</span>` : ICON.user));
  $$(".js-tab-account").forEach((el) => (el.textContent = ME ? "Account" : "Sign in"));
  $$(".account-btn").forEach((el) => el.classList.toggle("signed-in", !!ME));
  $("#cartNote").textContent = ME ? "Secure checkout · Fast delivery" : "You'll sign in or create a free account at checkout";
}

// Run `action` now if signed in; otherwise ask them to sign up first, then run it.
function requireAccount(action, reason) {
  if (ME) return action();
  pendingAction = action;
  openAuth("signup", reason);
}

const AUTH_TEXT = {
  signup: { title: "Create your account", sub: "Sign up to buy and track your orders.", submit: "Create account", busy: "Creating account..." },
  login: { title: "Welcome back", sub: "Sign in to your account.", submit: "Sign in", busy: "Signing in..." },
  reset: { title: "Reset your password", sub: "Enter your email, your recovery key and a new password.", submit: "Reset password", busy: "Resetting..." },
};

function openAuth(mode, reason = "") {
  authReason = reason;
  $("#keyView").hidden = true;
  $('[data-modal="auth"] .modal-box').classList.remove("showing-key");
  setAuthMode(mode);
  openModal("auth");
  setTimeout(() => $("#authForm").elements.email.focus(), 250);
}

function setAuthMode(mode) {
  authMode = mode;
  const txt = AUTH_TEXT[mode];
  $$(".auth-tabs [data-auth-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.authMode === mode);
    b.setAttribute("aria-selected", b.dataset.authMode === mode);
  });
  $(".auth-tabs").hidden = mode === "reset";
  $$(".js-signup-only").forEach((el) => (el.hidden = mode !== "signup"));
  $$(".js-login-only").forEach((el) => (el.hidden = mode !== "login"));
  $$(".js-reset-only").forEach((el) => (el.hidden = mode !== "reset"));
  $("#authTitle").textContent = txt.title;
  $("#authSub").textContent = (mode !== "reset" && authReason) || txt.sub;
  $("#authSubmit").textContent = txt.submit;
  $("#pwLabel").textContent = mode === "reset" ? "New password" : "Password";
  const pw = $("#authForm").elements.password;
  pw.autocomplete = mode === "login" ? "current-password" : "new-password";
  pw.placeholder = mode === "login" ? "Your password" : "At least 8 characters";
  $("#authErr").textContent = "";
}

// After sign-up or a reset: show the recovery key once, then carry on.
let keyDone = null;
function showRecoveryKey(key, onDone) {
  $("#keyValue").textContent = key;
  $("#keySaved").checked = false;
  $("#keyContinue").disabled = true;
  $('[data-modal="auth"] .modal-box').classList.add("showing-key");
  $("#keyView").hidden = false;
  keyDone = onDone;
}
$("#keySaved").addEventListener("change", (e) => ($("#keyContinue").disabled = !e.target.checked));
$("#keyCopy").addEventListener("click", () => copy($("#keyValue").textContent));
$("#keyContinue").addEventListener("click", () => { const d = keyDone; keyDone = null; if (d) d(); });

$("#authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const el = f.elements;
  const err = $("#authErr");
  const btn = $("#authSubmit");
  const mode = authMode;
  const email = el.email.value.trim();
  const password = el.password.value;
  const recoveryKey = el.recoveryKey.value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err.textContent = "Please enter a valid email."; el.email.focus(); return; }
  if (mode === "reset" && !recoveryKey) { err.textContent = "Please enter your recovery key."; el.recoveryKey.focus(); return; }
  if (mode !== "login" && password.length < 8) { err.textContent = "Your password needs at least 8 characters."; el.password.focus(); return; }
  if (!password) { err.textContent = "Please enter your password."; el.password.focus(); return; }
  btn.disabled = true;
  btn.textContent = AUTH_TEXT[mode].busy;
  err.textContent = "";
  try {
    const d = await api("POST", `/api/account/${mode}`, { email, password, name: el.name.value.trim(), recoveryKey });
    ME = d.customer;
    renderAccountUI();
    f.reset();
    const next = pendingAction;
    pendingAction = null;
    const finish = () => {
      closeModal($('[data-modal="auth"]'));
      toast({ signup: `Welcome${ME.name ? `, ${ME.name}` : ""}! Your account is ready.`, login: `Signed in as ${ME.email}`, reset: "Password reset. You're signed in." }[mode]);
      if (next) setTimeout(next, 200);
    };
    if (d.recoveryKey) showRecoveryKey(d.recoveryKey, finish);
    else finish();
  } catch (ex) {
    if (ex.status === 409 && mode === "signup") {
      setAuthMode("login");
      err.textContent = "You already have an account with this email. Enter your password to sign in.";
      el.password.value = "";
      el.password.focus();
    } else {
      err.textContent = ex.message;
    }
  } finally {
    btn.disabled = false;
    btn.textContent = AUTH_TEXT[authMode].submit;
  }
});

$("#pwToggle").addEventListener("click", () => {
  const i = $("#authForm").elements.password;
  const show = i.type === "password";
  i.type = show ? "text" : "password";
  $("#pwToggle").textContent = show ? "Hide" : "Show";
  $("#pwToggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
});

function onAccountClick(wantsOrders) {
  if (ME) return openAccount();
  pendingAction = wantsOrders ? openAccount : null;
  openAuth("login", wantsOrders ? "Sign in to see your orders." : "");
}

async function signOut() {
  try { await api("POST", "/api/account/logout"); } catch { /* already signed out */ }
  ME = null;
  renderAccountUI();
  closeModal($('[data-modal="account"]'));
  toast("Signed out");
}

const STATUS_LABEL = { pending: "Awaiting payment", paid: "Paid", delivered: "Delivered", cancelled: "Cancelled" };

// "How to pay" box: instructions + pay button + QR code (whatever the method has)
function payBlockHTML(p) {
  if (!p.instructions && !p.link && !p.qr) return "";
  return `
  <div class="instructions">
    <strong>How to pay: ${esc(p.payment)}</strong>
    ${p.instructions ? `<div class="pay-text">${esc(p.instructions)}</div>` : ""}
    ${p.qr || p.link ? `<div class="pay-actions">
      ${p.qr ? `<img class="pay-qr" src="${esc(p.qr)}" alt="QR code to pay with ${esc(p.payment)}" width="150" height="150">` : ""}
      <div class="pay-side">
        ${p.qr ? `<small class="muted">Scan with your phone camera</small>` : ""}
        ${p.link ? `<a class="btn" href="${esc(p.link)}" target="_blank" rel="noopener">Pay with ${esc(p.payment)} ↗</a>` : ""}
      </div>
    </div>` : ""}
  </div>`;
}

function orderCardHTML(o) {
  const idx = ["pending", "paid", "delivered"].indexOf(o.status);
  return `
  <article class="order-card">
    <div class="oc-head">
      <div><strong class="mono">${esc(o.id)}</strong><small class="muted">${new Date(o.createdAt * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</small></div>
      <span class="status-pill ${esc(o.status)}">${STATUS_LABEL[o.status] || esc(o.status)}</span>
    </div>
    <div class="summary">
      ${o.items.map((i) => `<div class="ln"><span>${esc(i.title)}${i.platform ? ` · ${esc(i.platform)}` : ""} × ${i.qty}</span><span>${money(i.price * i.qty)}</span></div>`).join("")}
      <div class="ln tot"><span>Total</span><span>${money(o.total)}</span></div>
    </div>
    ${o.status === "cancelled" ? `<p class="cancelled-note">This order was cancelled.</p>` : `
    <div class="timeline">${["Order placed", "Payment confirmed", "Delivered"].map((l, i) => `<div class="${i <= idx ? "done" : ""}">${l}</div>`).join("")}</div>`}
    ${payBlockHTML(o)}
    ${o.status === "paid" ? `<p class="muted center">Payment received. Your account is being prepared.</p>` : ""}
    ${o.delivery ? `
    <div class="delivery-wrap">
      <div class="dw-head"><strong>Your account details</strong><button type="button" class="copy-btn" data-copy="${esc(o.delivery)}">Copy</button></div>
      <div class="delivery">${esc(o.delivery)}</div>
      <p class="fine">Change the password and email as soon as you log in.</p>
    </div>` : ""}
  </article>`;
}

async function openAccount() {
  if (!ME) return onAccountClick(true);
  const name = displayName(ME);
  $("#accountBody").innerHTML = `
    <div class="acct-head">
      <div class="avatar lg">${esc(initials(name))}</div>
      <div class="acct-who">
        <h2>${esc(name)}</h2>
        <p class="muted">${esc(ME.email)}</p>
        <small class="muted">Member since ${new Date(ME.createdAt * 1000).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</small>
      </div>
    </div>
    <h3 class="acct-title">My orders</h3>
    <div class="acct-orders" id="acctOrders"><div class="order-card skeleton"></div></div>
    <details class="acct-section">
      <summary>Change password</summary>
      <form class="form" id="pwForm" novalidate>
        <label>Current password<input name="current" type="password" autocomplete="current-password" maxlength="200" required></label>
        <label>New password<input name="newpw" type="password" autocomplete="new-password" maxlength="200" placeholder="At least 8 characters" required></label>
        <p class="form-err" id="pwErr" role="alert"></p>
        <button class="btn full" type="submit">Update password</button>
      </form>
    </details>
    <details class="acct-section">
      <summary>Recovery key</summary>
      <form class="form" id="rkForm" novalidate>
        <p class="muted small">Your recovery key lets you reset your password if you forget it. Lost it? Make a new one here and your old key stops working.</p>
        <label>Your password<input name="password" type="password" autocomplete="current-password" maxlength="200" required></label>
        <p class="form-err" id="rkErr" role="alert"></p>
        <div id="rkOut"></div>
        <button class="btn full" type="submit">Create new recovery key</button>
      </form>
    </details>
    <button type="button" class="btn ghost full" id="signOutBtn">Sign out</button>`;
  $("#signOutBtn").onclick = signOut;
  $("#pwForm").onsubmit = changePassword;
  $("#rkForm").onsubmit = newRecoveryKey;
  openModal("account");
  try {
    const { orders } = await api("GET", "/api/account/orders");
    $("#acctOrders").innerHTML = orders.length
      ? orders.map(orderCardHTML).join("")
      : `<div class="acct-empty">${ICON.cart}<p>No orders yet.</p><a href="#shop" class="btn ghost" data-close>Browse the shop</a></div>`;
  } catch (ex) {
    if (ex.status === 401) {
      ME = null;
      renderAccountUI();
      closeModal($('[data-modal="account"]'));
      pendingAction = openAccount;
      openAuth("login", "Please sign in again.");
      return;
    }
    $("#acctOrders").innerHTML = `<p class="form-err">${esc(ex.message)}</p>`;
  }
}

async function changePassword(e) {
  e.preventDefault();
  const f = e.target;
  const err = $("#pwErr");
  const btn = $("button[type=submit]", f);
  if (f.elements.newpw.value.length < 8) { err.textContent = "Your new password needs at least 8 characters."; return; }
  btn.disabled = true;
  err.textContent = "";
  try {
    await api("POST", "/api/account/password", { current: f.elements.current.value, new: f.elements.newpw.value });
    f.reset();
    f.closest("details").open = false;
    toast("Password updated. Other devices were signed out.");
  } catch (ex) {
    err.textContent = ex.message;
  } finally {
    btn.disabled = false;
  }
}

async function newRecoveryKey(e) {
  e.preventDefault();
  const f = e.target;
  const btn = $("button[type=submit]", f);
  btn.disabled = true;
  $("#rkErr").textContent = "";
  try {
    const { recoveryKey } = await api("POST", "/api/account/recovery-key", { password: f.elements.password.value });
    f.elements.password.value = "";
    $("#rkOut").innerHTML = `<div class="key-box"><code>${esc(recoveryKey)}</code><button type="button" class="btn sm" data-copy="${esc(recoveryKey)}">Copy</button></div>
      <p class="fine" style="text-align:left">Save this now. It won't be shown again.</p>`;
  } catch (ex) {
    $("#rkErr").textContent = ex.message;
  } finally {
    btn.disabled = false;
  }
}

// ------------------------------------------------------------------ checkout
function startCheckout() {
  if (!cart.length) return;
  closeModal($('[data-modal="cart"]'));
  requireAccount(openCheckout, "Create a free account or sign in to complete your purchase.");
}

function openCheckout() {
  if (!cart.length) return;
  if (!ME) return startCheckout();
  const { total } = cartTotals();
  const methods = S.paymentMethods || [];
  const name = displayName(ME);
  $("#checkoutBody").innerHTML = `
    <h2>Checkout</h2>
    <div class="signed-in">
      <div class="avatar">${esc(initials(name))}</div>
      <div><small class="muted">Signed in as</small><strong>${esc(ME.email)}</strong></div>
      <button type="button" class="link" id="notYou">Not you?</button>
    </div>
    <form class="form" id="checkoutForm" novalidate>
      <label><span>Telegram or Discord username <small>(optional, so we can message you about your order)</small></span>
        <input name="contact" placeholder="@username" maxlength="120" value="${esc(ME.contact || "")}"></label>
      ${methods.length ? `<div><label style="margin-bottom:.5rem">Payment method</label><div class="pay-options">${methods.map((m, i) => `
        <label class="pay-opt"><input type="radio" name="payment" value="${esc(m.name)}" ${i ? "" : "checked"}>${esc(m.name)}</label>`).join("")}</div></div>` : ""}
      <div class="summary">
        ${cart.map((i) => { const p = byId(i.id); return `<div class="ln"><span>${esc(p.title)}${p.platform ? ` · ${esc(p.platform)}` : ""} × ${i.qty}</span><span>${money(p.price * i.qty)}</span></div>`; }).join("")}
        <div class="ln tot"><span>Total</span><span>${money(total)}</span></div>
      </div>
      <p class="form-err" id="checkoutErr" role="alert"></p>
      <button class="btn btn-lg full" type="submit">Place order · ${money(total)}</button>
    </form>`;
  $("#checkoutForm").onsubmit = submitOrder;
  $("#notYou").onclick = async () => {
    try { await api("POST", "/api/account/logout"); } catch { /* ignore */ }
    ME = null;
    renderAccountUI();
    closeModal($('[data-modal="checkout"]'));
    requireAccount(openCheckout, "Sign in with your own account to continue.");
    setAuthMode("login");
  };
  closeModal($('[data-modal="cart"]'));
  openModal("checkout");
}

async function submitOrder(e) {
  e.preventDefault();
  const f = e.target;
  const err = $("#checkoutErr");
  const btn = $("button[type=submit]", f);
  btn.disabled = true;
  btn.textContent = "Placing order...";
  err.textContent = "";
  try {
    const d = await api("POST", "/api/orders", {
      contact: f.elements.contact.value.trim(),
      payment: f.elements.payment ? f.elements.payment.value : "",
      items: cart,
    });
    if (f.elements.contact.value.trim()) ME.contact = f.elements.contact.value.trim();
    cart.forEach((i) => { const p = byId(i.id); if (p && p.stock !== null && p.stock !== undefined) p.stock -= i.qty; });
    cart = [];
    saveCart();
    renderCart();
    renderGrid();
    showSuccess(d);
  } catch (ex) {
    if (ex.status === 401) {
      ME = null;
      renderAccountUI();
      closeModal($('[data-modal="checkout"]'));
      requireAccount(openCheckout, "Your session expired. Please sign in again to finish your order.");
      setAuthMode("login");
      return;
    }
    err.textContent = ex.message;
    btn.disabled = false;
    btn.textContent = "Try again";
  }
}

function showSuccess(d) {
  $("#checkoutBody").innerHTML = `
    <div class="success">
      <div class="success-icon">${ICON.check}</div>
      <h2>Order placed!</h2>
      <p class="muted">It's saved in your account. Open <strong>My orders</strong> anytime to see the status and, once delivered, your account details.</p>
      <div class="order-id"><span>${esc(d.id)}</span><button type="button" data-copy="${esc(d.id)}">Copy</button></div>
      <p>Total due: <strong>${money(d.total)}</strong></p>
      ${payBlockHTML(d)}
      <div class="hero-cta">
        ${S.telegram ? `<a class="btn" href="https://t.me/${encodeURIComponent(S.telegram)}" target="_blank" rel="noopener">${ICON.chat}Message @${esc(S.telegram)} on Telegram</a>` : ""}
        ${S.discordUrl ? `<a class="btn" href="${esc(S.discordUrl)}" target="_blank" rel="noopener">${ICON.chat}Message us on Discord</a>` : ""}
        <button type="button" class="btn ghost" id="goOrders">View my orders</button>
      </div>
    </div>`;
  $("#goOrders").onclick = () => { closeModal($('[data-modal="checkout"]')); openAccount(); };
}

function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast("Copied to clipboard"), () => toast("Couldn't copy", false));
}

// ------------------------------------------------------------------ modals / ui
function openModal(name) {
  const m = $(`[data-modal="${name}"]`);
  m.classList.add("open");
  document.body.classList.add("lock");
}

function closeModal(m) {
  if (!m || !m.classList.contains("open")) return;
  m.classList.remove("open");
  if (m.dataset.modal === "product") {
    setTimeout(() => { if (!m.classList.contains("open")) $("#productBody").innerHTML = ""; }, 300);
    history.replaceState(null, "", location.pathname + location.hash);
  }
  if (m.dataset.modal === "auth") pendingAction = null; // they backed out: don't continue to checkout later
  $$("video", m).forEach((v) => v.pause());
  if (!$(".modal.open")) document.body.classList.remove("lock");
}

let toastTimer;
function toast(msg, ok = true) {
  const t = $("#toast");
  t.innerHTML = `${ok ? ICON.check : ""}<span>${esc(msg)}</span>`;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2400);
}

function setupReveal() {
  if (!("IntersectionObserver" in window)) { $$(".reveal").forEach((el) => el.classList.add("in")); return; }
  const io = new IntersectionObserver((entries) => entries.forEach((en) => {
    if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
  }), { threshold: 0.12 });
  $$(".reveal").forEach((el) => io.observe(el));
}

document.addEventListener("click", (e) => {
  const t = e.target;
  const add = t.closest("[data-add]");
  if (add) { e.stopPropagation(); addToCart(add.dataset.add); return; }
  if (t.closest("[data-close]")) { closeModal(t.closest(".modal")); return; }
  const cp = t.closest("[data-copy]");
  if (cp) { copy(cp.dataset.copy); return; }
  const acc = t.closest("[data-account]");
  if (acc) { onAccountClick(acc.dataset.account === "orders"); return; }
  const am = t.closest("[data-auth-mode]");
  if (am) { setAuthMode(am.dataset.authMode); $("#authForm").elements.email.focus(); return; }
  const om = t.closest("[data-open-modal]");
  if (om) { openModal(om.dataset.openModal); return; }
  const chip = t.closest(".chip");
  if (chip) { state.platform = chip.dataset.platform; renderChips(); renderGrid(); return; }
  const cq = t.closest("[data-cq]");
  if (cq) {
    const line = cart.find((i) => i.id === cq.dataset.id);
    const p = byId(cq.dataset.id);
    if (line && p) {
      line.qty = Math.max(1, Math.min(maxQty(p), line.qty + +cq.dataset.cq));
      saveCart();
      renderCart();
    }
    return;
  }
  const rm = t.closest("[data-remove]");
  if (rm) { cart = cart.filter((i) => i.id !== rm.dataset.remove); saveCart(); renderCart(); return; }
  const card = t.closest("[data-open]");
  if (card) openProduct(card.dataset.open);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { const open = $$(".modal.open").pop(); if (open) closeModal(open); }
  if (e.key === "Enter" && e.target.matches(".card")) openProduct(e.target.dataset.open);
});

$("#toCheckout").addEventListener("click", startCheckout);
$("#search").addEventListener("input", (e) => {
  state.q = e.target.value;
  renderGrid();
  if (state.q && window.scrollY < $("#shop").offsetTop - 200) $("#shop").scrollIntoView({ behavior: "smooth" });
});
$("#sort").addEventListener("change", (e) => { state.sort = e.target.value; renderGrid(); });
$("#clearFilters").addEventListener("click", () => {
  state.platform = "All"; state.q = ""; $("#search").value = "";
  renderChips(); renderGrid();
});
const nav = $("#nav");
const onScroll = () => {
  nav.classList.toggle("scrolled", window.scrollY > 20);
  const inShop = window.scrollY >= $("#shop").offsetTop - window.innerHeight / 2;
  $$(".tabbar [data-tabbar]").forEach((a) => a.classList.toggle("active", (a.dataset.tabbar === "shop") === inShop));
};
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

// Phone header: search icon opens a full-width search bar
$("#searchToggle").addEventListener("click", () => {
  const open = nav.classList.toggle("search-open");
  if (open) $("#search").focus();
  else if (!$("#search").value) $("#search").blur();
});
$("#search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.target.blur(); $("#shop").scrollIntoView({ behavior: "smooth" }); }
});

init();
