# PizzaHub — Server (Express + Better Auth + MongoDB + Stripe)

PizzaHub is a pizza ordering & delivery platform with three roles: **customer**, **vendor** (restaurant owner) and **admin**. This repo is the complete backend: authentication, role-based APIs, menu/order management, Cloudinary proxy uploads, admin operations and Stripe Checkout with verified payments pending admin approval.

## Features
- Better Auth lives in the client repo (`src/app/lib/auth.js` + `/api/auth/[...all]` route, same-origin); this server verifies its JWTs via JWKS at `<CLIENT_URL>/api/auth/jwks` (`verifyToken`/`verifyAdmin`/`verifyVendor`/`verifyCustomer` middleware in `index.js`)
- Role middleware (`customer` / `vendor` / `admin`) + blocked-user checks with fresh DB lookups — 401/403 semantics, ownership checks on every mutation
- Public menu APIs: search, category/location filters, price sort (`price_asc`/`price_desc`), featured (premium vendors first)
- Vendor menu CRUD with pending→approved workflow and free-plan limit (3 active items)
- Orders: customer place/cancel-pending, vendor accept/reject (pending-only, once)
- Stripe Checkout (`mode: "payment"`) + **webhook-only activation** of Premium; transactions collection with unique `stripeSessionId`
- Server-side Cloudinary upload proxy (`POST /api/upload/image`, key never exposed to browser)
- Admin APIs: stats, users (search/filter/block), menu approvals, transactions (read-only)
- Single shared MongoDB client for Better Auth + APIs (no per-request connect/close)

## Tech stack (npm)
`express`, `better-auth` (+ MongoDB adapter, JWT plugin), `mongodb`, `cors`, `dotenv`, `jose` (JWKS verification), `stripe`, `multer` (in-memory Cloudinary uploads).

## Collections
Better Auth: `user`, `session`, `account`, `verification` (user has `role`, `subscriptionPlan`, `isBlocked`, `businessName`, `subscriptionExpiresAt`).
Business: `menuItems`, `orders`, `transactions` — exactly as specified in the assignment brief.

## Run locally
```bash
npm install
cp .env.example .env   # fill in values (see below)
npm run dev            # http://localhost:8000
```
**Admin:** sign up normally on the site, then in MongoDB Atlas open the `user` collection, filter by your email, and set `role` to `"admin"`.

## Environment variables
| Name | Purpose |
|---|---|
| `PORT` | Server port (Render sets this) |
| `MONGODB_URI` / `MONGODB_DB` | MongoDB Atlas connection string / db name |
| `CLIENT_URL` | Client origin — CORS + JWKS base for token verification (Vercel URL in prod) |
| `STRIPE_SECRET_KEY` / `STRIPE_PRICE_ID` / `STRIPE_WEBHOOK_SECRET` | Stripe keys + Premium price + webhook signing secret |
| `CLOUDINARY_URL` | Cloudinary credentials (server-side only) |

## Stripe flow (verified checkout + webhook, per brief)
1. Vendor clicks Upgrade → the client's `POST /api/checkout_sessions` route creates the Checkout Session (email + userId from the Better Auth session, never body) in `payment` mode.
2. Stripe redirects to `/payment-success?session_id=…` on the client, which calls `POST /api/payments/checkout-verify` (re-retrieves the session from Stripe, checks paid + metadata + price + quantity) and polls `GET /api/payments/my-status`.
3. Stripe sends `checkout.session.completed` to `POST /api/payments/webhook` (raw body, signature-verified, registered before `express.json()`). Only then: transaction inserted (unique `stripeSessionId` = idempotent) and `subscriptionPlan` set to `premium`. Subscription deleted/expired events revert to free; invoice-paid renews expiry.
Test card: `4242 4242 4242 4242`, any future expiry/CVC.

## Challenge implementation notes
**Advanced search & sorting** — `GET /api/menu?search=&category=&location=&sort=price_asc|price_desc|newest&page=&limit=` builds a Mongo query (`status:"approved"`, regex name/location) with a sort map and pagination.
**JWT verification** — client gets a token via `authClient.token()` (Better Auth JWT plugin, `lib/getTokenFromClient.js`); Express verifies it with `jose` against `<CLIENT_URL>/api/auth/jwks`, then loads the **fresh** user from Mongo for role/blocked/plan checks (`verifyToken`, `verifyAdmin`, `verifyVendor`, `verifyCustomer` in `index.js`).

## Deployment (Render)
Root directory = this repo. Build: `npm install`. Start: `npm start`. Set all env vars above; `BETTER_AUTH_URL` and webhook URL use the Render public URL. Register webhook endpoint `https://<render-host>/api/payments/webhook` in Stripe Dashboard with events: `checkout.session.completed`, `customer.subscription.deleted`, `customer.subscription.expired`, `invoice.payment_succeeded`.

## Links
- Client repo: https://github.com/miraj-dinajpur/pizzahub_client
- Live site: https://pizzahub-client-one-gamma.vercel.app

## Manual setup remaining
Create accounts & keys (MongoDB Atlas, Google OAuth, Cloudinary, Stripe), fill `.env`, deploy, register the Stripe webhook, then update the live-link placeholders above.

> Never commit `.env`. Both repos ship `.gitignore` + `.env.example` with variable **names only**.
