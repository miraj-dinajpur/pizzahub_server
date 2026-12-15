import "dotenv/config";
import express from "express";
import cors from "cors";
import { connectDB } from "./db.js";
import { createAuth } from "./auth.js";
import { makeAuthMiddleware } from "./middleware/auth.js";
import menuRoutes from "./routes/menu.js";
import orderRoutes from "./routes/orders.js";
import userRoutes from "./routes/users.js";
import adminRoutes from "./routes/admin.js";
import paymentRoutes, { stripeWebhookHandler } from "./routes/payments.js";
import uploadRoutes from "./routes/upload.js";
import { seedDemoIfEmpty } from "./seedDemo.js";
import { toNodeHandler } from "better-auth/node";

const app = express();
const PORT = process.env.PORT || 8000;
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";

app.set("trust proxy", 1); // correct req.protocol/host behind Render/Vercel proxies
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(cors({
  origin: [CLIENT_URL, "http://localhost:3000"],
  credentials: true,
}));

let auth, authMw;
app.get("/", (req, res) => res.json({ name: "PizzaHub API", status: "ok" }));
app.get("/api/health", (req, res) => res.json({ status: "ok", ts: new Date().toISOString() }));

async function start() {
  await connectDB();
  if (process.env.SEED_DEMO === "true") await seedDemoIfEmpty().catch((e) => console.warn("[seed]", e.message));
  auth = createAuth();
  authMw = makeAuthMiddleware(auth);

  // Better Auth handler (mounted on Express — no Next.js API routes anywhere).
  // better-call needs an absolute URL, Express gives a relative req.url.
  app.all("/api/auth/*", toNodeHandler(auth));

  // Stripe webhook FIRST, with raw body, before the JSON parser consumes it
  app.post("/api/payments/webhook", express.raw({ type: "application/json" }), stripeWebhookHandler);

  app.use(express.json());
  // Webhook needs the raw body — registered inside paymentRoutes before json parsing there.
  app.use("/api/upload", authMw.requireAuth, uploadRoutes);
  app.use("/api/menu", menuRoutes(authMw));
  app.use("/api/orders", orderRoutes(authMw));
  app.use("/api/users", userRoutes(authMw));
  app.use("/api/admin", adminRoutes(authMw));
  app.use("/api/payments", paymentRoutes(authMw));

  app.use((req, res) => res.status(404).json({ success: false, message: "Route not found" }));
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({ success: false, message: err.message || "Server error" });
  });

  app.listen(PORT, () => console.log(`[server] PizzaHub API on http://localhost:${PORT}`));
}
start().catch((e) => { console.error(e); process.exit(1); });
