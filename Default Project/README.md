# Q8Milli Store

Storefront + customer accounts + private admin panel, built to run on **Netlify**.

- The website (`public/`) is served by Netlify's CDN.
- The backend is one Netlify Function (`netlify/functions/api.mjs` → `lib/app.mjs`).
- Orders, customers, settings and your uploaded images/videos are saved in **Netlify Blobs** (built in, nothing to set up).
- The first time the site runs, it loads your current products, settings and Cash App QR code from `lib/seed-data.mjs`.

## Put it on Netlify

1. Push this folder to a GitHub repository (everything except what `.gitignore` lists).
2. In Netlify: **Add new project → Import an existing project → GitHub** → pick the repo.
   Netlify reads `netlify.toml`, so leave the build settings as they are.
3. **Project configuration → Environment variables → Add a variable**:
   `ADMIN_PASSWORD` = a strong password, 8+ characters. This is your admin login.
4. **Deploys → Trigger deploy** so the variable takes effect.
5. Open `https://<your-site>.netlify.app/admin` and sign in.
   You can change the password later in Admin → Settings. After that, the variable is no longer used.

Every time you push changes to GitHub, Netlify redeploys automatically. Your orders and customers are **kept** across deploys.

## How buying works

1. Customers browse and add to cart freely. At **Checkout** they must **sign up or sign in**.
2. On sign-up they get a **recovery key**, which lets them reset a forgotten password on their own ("Forgot your password?").
3. After ordering they see how to pay: **Cash App button + QR code**, or your other methods.
4. You confirm payment in **Admin → Orders**: open the order and set it to **Paid**.
5. Paste the login details into *Delivery details* and set it to **Delivered**. The customer sees them in **My account → My orders**.

Lost recovery key and password: **Admin → Customers** → open them → **Reset password**, then send them the temporary password.

## Admin cheat sheet

| Tab | What you do there |
|---|---|
| Products | Add/edit listings. Drag in screenshots (up to 15 MB) and videos (up to 500 MB). The first item is the cover |
| Orders | Confirm payments, deliver accounts, cancel (stock is restored) |
| Customers | See sign-ups, reset passwords, disable or delete accounts |
| Settings | Name, colors, hero text/video, stats, payment methods (link + QR), Telegram, reviews, FAQ, admin password |
| Preview | See the store as a phone, tablet and computer |

## Run it on your own computer (optional)

Needs Node.js 22.12+:
```bash
npm install
ADMIN_PASSWORD=yourpassword node local-server.mjs
```
Store: http://localhost:8888 · Admin: http://localhost:8888/admin · Data goes into `.local-data/`.

## Files

| Path | What it is |
|---|---|
| `public/` | the website (store + admin pages) |
| `lib/app.mjs` | all backend logic: accounts, orders, uploads, security |
| `lib/seed-data.mjs` | starting data, used once on a brand-new site |
| `netlify/functions/api.mjs` | connects the backend to Netlify |
| `netlify.toml` | Netlify settings: publish folder, `/admin` route, security headers |
| `local-server.mjs`, `lib/fs-store.mjs` | for running locally only |
