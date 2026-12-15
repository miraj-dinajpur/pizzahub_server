# PizzaHub — Server (Express + Better Auth + MongoDB + Stripe)

PizzaHub is a pizza ordering & delivery platform with three roles: **customer**, **vendor** (restaurant owner) and **admin**. This repo is the complete backend: authentication, role-based APIs, menu/order management, ImgBB proxy uploads, admin operations and Stripe Checkout with **webhook-activated Premium**.

## Features
- Better Auth (email/password + Google) mounted on Express at `/api/auth/*`, JWT plugin issuing Bearer tokens verified via JWKS
- Role middleware (`customer` / `vendor` / `admin`) + blocked-user checks with fresh DB lookups — 401/403 semantics, ownership checks on every mutation
- Public menu APIs: search, category/location filters, price sort (`price_asc`/`price_desc`), featured (premium vendors first)
- Vendor menu CRUD with pending→approved workflow and free-plan limit (3 active items)
- Orders: customer place/cancel-pending, vendor accept/reject (pending-only, once)
- Stripe Checkout (`mode: "payment"`) + **webhook-only activation** of Premium; transactions collection with unique `stripeSessionId`
- Server-side ImgBB upload proxy (`POST /api/upload/image`, key never exposed to browser)
- Admin APIs: stats, users (search/filter/block), menu approvals, transactions (read-only)
- Single shared MongoDB client for Better Auth + APIs (no per-request connect/close)

## Tech stack (npm)
`express`, `better-auth` (+ MongoDB adapter, JWT plugin), `mongodb`, `cors`, `dotenv`, `jose` (JWKS verification), `stripe`, `multer` (in-memory ImgBB uploads). Dev: `mongodb-memory-server` (local fallback when `MONGODB_URI` is unset).

## Collections
Better Auth: `user`, `session`, `account`, `verification` (user has `role`, `subscriptionPlan`, `isBlocked`, `businessName`, `subscriptionExpiresAt`).
Business: `menuItems`, `orders`, `transactions` — exactly as specified in the assignment brief.

## Run locally
```bash
npm install
cp .env.example .env   # fill in values (see below)
npm run dev            # http://localhost:8000
npm run seed           # optional demo vendor + approved items (needs real MONGODB_URI)
npm run create-admin   # ADMIN_EMAIL/ADMIN_PASSWORD in .env
node scripts/smoke-test.js   # with server running
```
Without `MONGODB_URI` the server uses an in-memory MongoDB (dev only; data resets on restart). Set `SEED_DEMO=true` to auto-seed demo items on startup.

## Environment variables
| Name | Purpose |
|---|---|
| `PORT` | Server port (Render sets this) |
| `MONGODB_URI` / `MONGODB_DB` | MongoDB Atlas connection string / db name |
| `CLIENT_URL` | Frontend origin for CORS + trusted origins (Vercel URL in prod) |
| `BETTER_AUTH_URL` | This server's public URL (JWKS base) |
| `BETTER_AUTH_SECRET` | Session/JWT signing secret (32+ chars) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth (redirect: `<SERVER>/api/auth/callback/google`) |
| `STRIPE_SECRET_KEY` / `STRIPE_PRICE_ID` / `STRIPE_WEBHOOK_SECRET` | Stripe keys + Premium price + webhook signing secret |
| `IMGBB_API_KEY` | ImgBB key (server-side only) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Used only by `scripts/createAdmin.js` |
| `SEED_DEMO` | `true` to seed demo menu on boot when empty |

## Stripe flow (webhook-only, per brief)
1. Vendor clicks Upgrade → `POST /api/payments/create-checkout-session` (vendor-authenticated; email + userId taken from session, never body) creates a Checkout Session in `payment` mode.
2. Stripe redirects to `/payment-success?session_id=…` on the client, which **polls** `GET /api/payments/my-status`.
3. Stripe sends `checkout.session.completed` to `POST /api/payments/webhook` (raw body, signature-verified, registered before `express.json()`). Only then: transaction inserted (unique `stripeSessionId` = idempotent) and `subscriptionPlan` set to `premium`. Subscription deleted/expired events revert to free; invoice-paid renews expiry.
Test card: `4242 4242 4242 4242`, any future expiry/CVC.

## Challenge implementation notes
**Advanced search & sorting** — `GET /api/menu?search=&category=&location=&sort=price_asc|price_desc|newest&page=&limit=` builds a Mongo query (`status:"approved"`, regex name/location) with a sort map and pagination.
**JWT verification** — client gets a token from `GET /api/auth/token` (Better Auth JWT plugin); Express verifies it with `jose` against `<BETTER_AUTH_URL>/api/auth/jwks`, then loads the **fresh** user from Mongo for role/blocked/plan checks (`requireAuth`, `requireRole(...)` in `src/middleware/auth.js`). Cookie sessions are also accepted.

## Deployment (Render)
Root directory = this repo. Build: `npm install`. Start: `npm start`. Set all env vars above; `BETTER_AUTH_URL` and webhook URL use the Render public URL. Register webhook endpoint `https://<render-host>/api/payments/webhook` in Stripe Dashboard with events: `checkout.session.completed`, `customer.subscription.deleted`, `customer.subscription.expired`, `invoice.payment_succeeded`.

## Links
- Client repo: https://github.com/<your-username>/pizzahub-client *(update after pushing)*
- Live site: *(add Vercel URL after deployment)*

## Manual setup remaining
Create accounts & keys (MongoDB Atlas, Google OAuth, ImgBB, Stripe), fill `.env`, run `npm run create-admin`, deploy, register the Stripe webhook, then update the live-link placeholders above.

> Never commit `.env`. Both repos ship `.gitignore` + `.env.example` with variable **names only**.
