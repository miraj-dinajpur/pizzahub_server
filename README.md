<div align="center">

# 🍕 PizzaHub — Server

### Express API · Better Auth JWT · MongoDB · Stripe · Cloudinary

The backend for the PizzaHub pizza ordering platform: role-based APIs for
customers, vendors and admins, verified Stripe payments with admin approval,
and server-side image uploads.

[![Express](https://img.shields.io/badge/Express-4-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com)
[![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com)
[![Stripe](https://img.shields.io/badge/Stripe-635BFF?style=for-the-badge&logo=stripe&logoColor=white)](https://stripe.com)
[![Cloudinary](https://img.shields.io/badge/Cloudinary-3448C5?style=for-the-badge&logo=cloudinary&logoColor=white)](https://cloudinary.com)
[![JWT](https://img.shields.io/badge/JWT-JWKS-16130E?style=for-the-badge)](https://www.better-auth.com)

**[🔴 Live API](https://pizzahub-server-glz0.onrender.com/api/health)** · **[Client Repository](https://github.com/miraj-dinajpur/pizzahub_client)** · **[Live Site](https://pizzahub-client-one-gamma.vercel.app)**

<img src="https://raw.githubusercontent.com/miraj-dinajpur/pizzahub_client/main/docs/screenshots/browse-menu.jpg" alt="PizzaHub browse menu" width="920">

</div>

---

## ✨ What it does

| Area | Highlights |
|---|---|
| **Auth** | Better Auth lives in the client (Next.js route handler); this server verifies its JWTs via JWKS — `verifyToken` / `verifyAdmin` / `verifyVendor` / `verifyCustomer` |
| **Menu** | Public search + category/location filters + price sorting + pagination; featured items (Premium vendors first); vendor CRUD with admin approval workflow |
| **Free-plan rule** | Free vendors capped at 3 items (enforced on create *and* on admin approve); Premium = unlimited |
| **Orders** | Server-computed vendor from DB item, duplicate-active guard, cancel-pending-only, vendor accept/reject once |
| **Payments** | Stripe Checkout verified on the server (`checkout-verify` + webhook) → transaction **pending** → admin approves → Premium activates. Failed/unpaid can never be approved. Idempotent via unique `stripeSessionId` |
| **Images** | Cloudinary upload proxy (`POST /api/upload/image`) with incoming 1200px JPEG transformation; secrets never reach the browser |
| **Admin** | Platform stats, user search/filter/block, item approvals, read-only verified transactions |
| **Safety** | Fresh DB user on every request (role/blocked/plan always current), ownership checks, 401/403 semantics, one shared MongoClient (no per-request connect/close) |

---

## 🛠️ Tech Stack

`express` · `mongodb` (native driver, singleton client) · `jose` (JWKS verification) ·
`stripe` · `cloudinary` · `multer` · `cors` · `dotenv` — plain JavaScript (ES modules).

## 🗄️ Collections

Better Auth: `user`, `session`, `account`, `verification`
(user adds `role`, `subscriptionPlan`, `isBlocked`, `businessName`, `subscriptionExpiresAt`).

Business (exactly as specified): **`menuItems`**, **`orders`**, **`transactions`**.

---

## 🔌 API Overview

| Group | Endpoints |
|---|---|
| Public | `GET /api/menu` (search/filter/sort/page) · `/featured` · `/locations` · `/:id` |
| Vendor | `POST /api/menu` · `GET /api/menu/vendor/mine` · `PUT`/`DELETE /api/menu/vendor/:id` · `GET /api/orders/vendor/incoming` · `PATCH /api/orders/vendor/:id` |
| Customer | `POST /api/orders` · `GET /api/orders/my` · `PATCH /api/orders/:id/cancel` |
| User | `GET`/`PATCH /api/users/me` · `/customer-stats` · `/vendor-stats` |
| Payments | `GET /api/payments/price` · `POST /api/payments/checkout-verify` · `GET /api/payments/my-status` · `POST /api/payments/webhook` |
| Images | `POST /api/upload/image` (authenticated, multipart) |
| Admin | `GET /api/admin/stats` · `/users` (+ block) · `/menu-items` (+ status/delete) · `/transactions` (+ approve/reject) · `/orders` |

All private routes: `401` without/with invalid token · `403` for wrong role, blocked users, or non-owners. The client sends the Better Auth JWT as `Authorization: Bearer …`; the server verifies it against `<CLIENT_URL>/api/auth/jwks` and then loads the **fresh** user document.

---

## 🚀 Run Locally

```bash
git clone https://github.com/miraj-dinajpur/pizzahub_server.git
cd pizzahub_server
cp .env.example .env     # fill the values below
npm install
npm run dev              # http://localhost:8000
```

### 🔐 Environment Variables

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | MongoDB Atlas connection string |
| `CLIENT_URL` | Client origin — CORS + JWKS base for token verification |
| `STRIPE_SECRET_KEY` | Stripe secret key (server only) |
| `STRIPE_PRICE_ID` | Premium one-time price ID |
| `STRIPE_WEBHOOK_SECRET` | Webhook signing secret (set after creating the endpoint) |
| `CLOUDINARY_URL` | Cloudinary credentials (server-side only) |
| `PORT` | Server port (Render sets this automatically) |

> **JWT note:** no separate `JWT_SECRET` is needed — Better Auth signs tokens with
> `BETTER_AUTH_SECRET` (client env), and this server verifies them through the
> public JWKS keys, so no shared secret lives here.

## 💳 Payment Flow

1. Client checkout route creates the Stripe session (email + userId from the session)
2. `POST /api/payments/checkout-verify` re-retrieves the session from Stripe and checks: owner metadata matches the caller, `mode: payment`, `payment_status: paid`, expected price + quantity — then records a **pending** transaction
3. The Stripe webhook does the same recording when configured (unique `stripeSessionId` makes both paths idempotent — never double-activated)
4. **Admin approves** the verified transaction in the dashboard → vendor becomes Premium; rejecting keeps them on Free. Failed/unpaid payments have no approve path.

Test card: `4242 4242 4242 4242`.

## 🛡️ Challenge Implementation

1. **Advanced search & sorting** — `GET /api/menu?search=&category=&location=&sort=price_asc|price_desc|newest&page=&limit=` builds the Mongo query server-side
2. **JWT verification** — `verifyToken` middleware (`jose` + remote JWKS) on every protected route; fresh DB lookup for role/blocked/plan; invalid/expired → 401, wrong role → 403

## 🌐 Deployment (Render)

1. New Web Service from this repo — Build: `npm install`, Start: `npm start`, Region: Singapore
2. Add every env var above; `CLIENT_URL` = your Vercel URL (redeploy after setting)
3. Stripe Dashboard → Webhooks → endpoint `https://<render-domain>/api/payments/webhook`
   (events: `checkout.session.completed`, `customer.subscription.deleted`, `customer.subscription.expired`, `invoice.payment_succeeded`) → put its secret in `STRIPE_WEBHOOK_SECRET`
4. Admin: sign up on the site, then set `role: "admin"` on your `user` document in MongoDB Atlas

<div align="center">

**PizzaHub Server — verified payments, approved menus, fresh pizza. 🍕**

</div>
