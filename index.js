import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";
import { MongoClient, ObjectId } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";
import Stripe from "stripe";
import { v2 as cloudinary } from "cloudinary";

cloudinary.config({ secure: true }); // reads CLOUDINARY_URL from env

const app = express();
const port = process.env.PORT || 8000;
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_missing");

app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});
app.use(cors({ origin: [process.env.CLIENT_URL || "http://localhost:3000"], credentials: true }));

// ---------------- MongoDB (one shared client for the whole process) ----------------
const client = new MongoClient(process.env.MONGODB_URI || "mongodb://localhost:27017/pizzahub");
const db = client.db(process.env.MONGODB_DB || "pizzahub");
const usersCollection = db.collection("user");
const menuItemsCollection = db.collection("menuItems");
const ordersCollection = db.collection("orders");
const transactionsCollection = db.collection("transactions");

const oid = (id) => { try { return new ObjectId(id); } catch { return id; } };
const CATEGORIES = ["Classic Pizzas", "Vegetarian Pizzas", "Meat Lovers", "Specialty / Gourmet Pizzas", "Sides & Appetizers", "Beverages & Desserts"];

// ---------------- Auth middleware (JWT via JWKS on the client/auth origin) ----------------
const JWKS = createRemoteJWKSet(new URL(`${process.env.CLIENT_URL || "http://localhost:3000"}/api/auth/jwks`));

const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).send({ success: false, msg: "Unauthorized!" });
  const token = authHeader.split(" ")[1];
  if (!token) return res.status(401).send({ success: false, msg: "Unauthorized!" });
  try {
    const { payload } = await jwtVerify(token, JWKS);
    const id = payload.sub || payload.id;
    let user = null;
    if (id) user = await usersCollection.findOne({ _id: oid(id) }) || await usersCollection.findOne({ _id: id }).catch(() => null);
    if (!user && payload.email) user = await usersCollection.findOne({ email: payload.email });
    if (!user) return res.status(401).send({ success: false, msg: "Unauthorized!" });
    if (user.isBlocked) return res.status(403).send({ success: false, msg: "Your account is blocked." });
    req.user = user;
    req.userId = String(user._id);
    next();
  } catch (error) {
    return res.status(401).send({ success: false, msg: "Unauthorized!" });
  }
};

const verifyAdmin = (req, res, next) => {
  if (req.user?.role !== "admin") return res.status(403).send({ success: false, msg: "You are not an admin!" });
  next();
};
const verifyVendor = (req, res, next) => {
  if (req.user?.role !== "vendor") return res.status(403).send({ success: false, msg: "Vendor access only!" });
  next();
};
const verifyCustomer = (req, res, next) => {
  if (req.user?.role !== "customer") return res.status(403).send({ success: false, msg: "Customer access only!" });
  next();
};

// ---------------- Stripe webhook (raw body, registered BEFORE express.json()) ----------------
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    return res.status(400).json({ success: false, message: `Webhook signature verification failed: ${e.message}` });
  }
  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object;
      const userId = s.metadata?.userId;
      if (userId && s.payment_status === "paid" && !(await transactionsCollection.findOne({ stripeSessionId: s.id }))) {
        await transactionsCollection.insertOne({
          vendorId: userId, plan: "premium", amount: (s.amount_total || 0) / 100, currency: s.currency || "usd",
          stripeSessionId: s.id, stripeSubscriptionId: s.subscription || null,
          paymentIntent: s.payment_intent || null, status: "paid", createdAt: new Date(), verifiedAt: new Date(),
        });
        await usersCollection.updateOne({ _id: oid(userId) }, { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: null } });
      }
    }
    if (event.type === "customer.subscription.deleted" || event.type === "customer.subscription.expired") {
      const tx = await transactionsCollection.findOne({ stripeSubscriptionId: event.data.object.id });
      if (tx) await usersCollection.updateOne({ _id: oid(tx.vendorId) }, { $set: { subscriptionPlan: "free", subscriptionExpiresAt: null } });
    }
    if (event.type === "invoice.payment_succeeded" && event.data.object.subscription) {
      const tx = await transactionsCollection.findOne({ stripeSubscriptionId: event.data.object.subscription });
      if (tx?.status === "approved") await usersCollection.updateOne({ _id: oid(tx.vendorId) }, { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() + 30 * 864e5) } });
    }
  } catch (e) {
    console.error("[webhook]", e);
    return res.status(500).json({ success: false, message: "Webhook handler error" });
  }
  res.json({ received: true });
});

app.use(express.json());

// ---------------- Helpers ----------------
async function withVendor(item) {
  if (!item) return item;
  const v = await usersCollection.findOne({ _id: oid(item.vendorId) }).catch(() => null) || await usersCollection.findOne({ _id: item.vendorId }).catch(() => null);
  return { ...item, vendor: v ? { name: v.name, image: v.image, businessName: v.businessName || "", subscriptionPlan: v.subscriptionPlan || "free" } : null };
}
async function enrichOrder(order) {
  const [item, customer, vendor] = await Promise.all([
    menuItemsCollection.findOne({ _id: oid(order.itemId) }).catch(() => null),
    usersCollection.findOne({ _id: oid(order.customerId) }).catch(() => null),
    usersCollection.findOne({ _id: oid(order.vendorId) }).catch(() => null),
  ]);
  const pick = (u) => u ? { name: u.name, email: u.email, image: u.image, businessName: u.businessName || "" } : null;
  return { ...order, item: item ? { itemName: item.itemName, images: item.images, price: item.price, location: item.location, category: item.category } : null, customer: pick(customer), vendor: pick(vendor) };
}
const cleanUser = (u) => u && ({ id: String(u._id || u.id), name: u.name, email: u.email, image: u.image, role: u.role, isBlocked: !!u.isBlocked, businessName: u.businessName || "", subscriptionPlan: u.subscriptionPlan || "free", subscriptionExpiresAt: u.subscriptionExpiresAt || null, createdAt: u.createdAt });

// ---------------- Cloudinary upload (server-side, secret stays on server) ----------------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype) ? cb(null, true) : cb(new Error("Only JPG, PNG, WebP or GIF images are allowed")),
});
app.post("/api/upload/image", verifyToken, upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: "Image file is required" });
    if (!process.env.CLOUDINARY_URL && !process.env.CLOUDINARY_CLOUD_NAME)
      return res.status(503).json({ success: false, message: "Image hosting is not configured (CLOUDINARY_URL missing)" });
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream({
        folder: "pizzahub", resource_type: "image",
        // Incoming transformation: cap size + JPEG so even large originals store small/fast
        transformation: [{ width: 1200, height: 1200, crop: "limit", format: "jpg", quality: "auto:good" }],
      }, (err, res) => err ? reject(err) : resolve(res));
      stream.end(req.file.buffer);
    });
    res.json({ success: true, url: result.secure_url, displayUrl: result.secure_url });
  } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});

// ---------------- Public APIs ----------------
app.get("/", (req, res) => res.json({ name: "PizzaHub API", status: "ok" }));
app.get("/api/health", (req, res) => res.json({ status: "ok", ts: new Date().toISOString() }));

app.get("/api/menu", async (req, res) => {
  const { search = "", category = "", location = "", sort = "newest" } = req.query;
  const page = Math.max(1, parseInt(req.query.page || "1"));
  const limit = Math.min(24, Math.max(1, parseInt(req.query.limit || "12")));
  const q = { status: "approved", isActive: { $ne: false } };
  if (search) q.itemName = { $regex: search, $options: "i" };
  if (category) q.category = category;
  if (location) q.location = { $regex: location, $options: "i" };
  const sortMap = { price_asc: { price: 1 }, price_desc: { price: -1 }, newest: { createdAt: -1 }, oldest: { createdAt: 1 } };
  const total = await menuItemsCollection.countDocuments(q);
  const items = await menuItemsCollection.find(q).sort(sortMap[sort] || sortMap.newest).skip((page - 1) * limit).limit(limit).toArray();
  res.json({ success: true, items: await Promise.all(items.map(withVendor)), total, page, pages: Math.ceil(total / limit) });
});

app.get("/api/menu/featured", async (req, res) => {
  const items = await menuItemsCollection.find({ status: "approved", isActive: { $ne: false } }).sort({ createdAt: -1, price: 1 }).limit(12).toArray();
  const all = await Promise.all(items.map(withVendor));
  all.sort((a, b) => ((b.vendor?.subscriptionPlan === "premium") - (a.vendor?.subscriptionPlan === "premium")));
  res.json({ success: true, items: all.slice(0, 6) });
});

app.get("/api/menu/locations", async (req, res) => {
  const locs = await menuItemsCollection.distinct("location", { status: "approved" });
  res.json({ success: true, locations: locs.filter(Boolean) });
});

app.get("/api/menu/:id", async (req, res) => {
  const item = await menuItemsCollection.findOne({ _id: oid(req.params.id) });
  if (!item) return res.status(404).json({ success: false, message: "Menu item not found" });
  if (item.status !== "approved" || item.isActive === false) {
    // Owner (via token) or admin may preview; everyone else gets 404
    let user = null;
    const token = (req.headers.authorization || "").split(" ")[1];
    if (token) { try { const { payload } = await jwtVerify(token, JWKS); user = await usersCollection.findOne({ _id: oid(payload.sub || payload.id) }); } catch {} }
    const isOwner = user && String(item.vendorId) === String(user._id);
    if (!isOwner && user?.role !== "admin") return res.status(404).json({ success: false, message: "Menu item not found" });
  }
  res.json({ success: true, item: await withVendor(item) });
});

// ---------------- Vendor menu APIs ----------------
app.post("/api/menu", verifyToken, verifyVendor, async (req, res) => {
  const { itemName, category, description, price, location, images } = req.body || {};
  if (!itemName || !category || !description || !price || !location || !images?.length)
    return res.status(400).json({ success: false, message: "All fields including at least one image are required" });
  if (!CATEGORIES.includes(category)) return res.status(400).json({ success: false, message: "Invalid category" });
  if (req.user.subscriptionPlan !== "premium") {
    const used = await menuItemsCollection.countDocuments({ vendorId: req.userId, status: { $in: ["pending", "approved"] }, isActive: { $ne: false } });
    if (used >= 3) return res.status(403).json({ success: false, message: "Free plan allows max 3 menu items. Upgrade to Premium for unlimited items.", code: "FREE_LIMIT" });
  }
  const doc = { vendorId: req.userId, itemName, category, description, price: Number(price), location, images, status: "pending", isActive: true, createdAt: new Date(), updatedAt: new Date() };
  const out = await menuItemsCollection.insertOne(doc);
  res.status(201).json({ success: true, item: await withVendor({ ...doc, _id: out.insertedId }) });
});

app.get("/api/menu/vendor/mine", verifyToken, verifyVendor, async (req, res) => {
  const items = await menuItemsCollection.find({ vendorId: req.userId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, items: await Promise.all(items.map(withVendor)) });
});

app.put("/api/menu/vendor/:id", verifyToken, verifyVendor, async (req, res) => {
  const item = await menuItemsCollection.findOne({ _id: oid(req.params.id) });
  if (!item || String(item.vendorId) !== req.userId) return res.status(404).json({ success: false, message: "Item not found" });
  const allowed = {};
  for (const k of ["itemName", "category", "description", "price", "location", "images", "isActive"])
    if (req.body[k] !== undefined) allowed[k] = k === "price" ? Number(req.body[k]) : req.body[k];
  const contentChanged = ["itemName", "category", "description", "price", "location", "images"].some(k => allowed[k] !== undefined && String(allowed[k]) !== String(item[k]));
  if (contentChanged && item.status === "approved") allowed.status = "pending";
  allowed.updatedAt = new Date();
  await menuItemsCollection.updateOne({ _id: item._id }, { $set: allowed });
  res.json({ success: true, message: "Menu item updated", item: await withVendor(await menuItemsCollection.findOne({ _id: item._id })) });
});

app.delete("/api/menu/vendor/:id", verifyToken, verifyVendor, async (req, res) => {
  const item = await menuItemsCollection.findOne({ _id: oid(req.params.id) });
  if (!item || String(item.vendorId) !== req.userId) return res.status(404).json({ success: false, message: "Item not found" });
  await menuItemsCollection.deleteOne({ _id: item._id });
  res.json({ success: true, message: "Menu item deleted" });
});

// ---------------- Orders ----------------
app.post("/api/orders", verifyToken, verifyCustomer, async (req, res) => {
  const { itemId, deliveryDate, deliveryAddress, message = "" } = req.body || {};
  if (!itemId || !deliveryDate || !deliveryAddress) return res.status(400).json({ success: false, message: "Item, delivery date and address are required" });
  const item = await menuItemsCollection.findOne({ _id: oid(itemId) });
  if (!item || item.status !== "approved" || item.isActive === false) return res.status(400).json({ success: false, message: "This item is not available to order" });
  if (String(item.vendorId) === req.userId) return res.status(403).json({ success: false, message: "You cannot order your own item" });
  const dup = await ordersCollection.findOne({ customerId: req.userId, itemId: String(item._id), deliveryDate, status: { $in: ["pending", "accepted"] } });
  if (dup) return res.status(409).json({ success: false, message: "You already have an active order for this item on that date" });
  const doc = { itemId: String(item._id), vendorId: String(item.vendorId), customerId: req.userId, deliveryDate, deliveryAddress, message, status: "pending", createdAt: new Date() };
  const out = await ordersCollection.insertOne(doc);
  res.status(201).json({ success: true, order: await enrichOrder({ ...doc, _id: out.insertedId }) });
});

app.get("/api/orders/my", verifyToken, verifyCustomer, async (req, res) => {
  const orders = await ordersCollection.find({ customerId: req.userId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, orders: await Promise.all(orders.map(enrichOrder)) });
});

app.patch("/api/orders/:id/cancel", verifyToken, verifyCustomer, async (req, res) => {
  const o = await ordersCollection.findOne({ _id: oid(req.params.id) });
  if (!o || String(o.customerId) !== req.userId) return res.status(404).json({ success: false, message: "Order not found" });
  if (o.status !== "pending") return res.status(400).json({ success: false, message: "Only pending orders can be cancelled" });
  await ordersCollection.updateOne({ _id: o._id }, { $set: { status: "cancelled" } });
  res.json({ success: true, message: "Order cancelled" });
});

app.get("/api/orders/vendor/incoming", verifyToken, verifyVendor, async (req, res) => {
  const orders = await ordersCollection.find({ vendorId: req.userId }).sort({ createdAt: -1 }).toArray();
  res.json({ success: true, orders: await Promise.all(orders.map(enrichOrder)) });
});

app.patch("/api/orders/vendor/:id", verifyToken, verifyVendor, async (req, res) => {
  const { status } = req.body || {};
  if (!["accepted", "rejected"].includes(status)) return res.status(400).json({ success: false, message: "Status must be accepted or rejected" });
  const o = await ordersCollection.findOne({ _id: oid(req.params.id) });
  if (!o || String(o.vendorId) !== req.userId) return res.status(404).json({ success: false, message: "Order not found" });
  if (o.status !== "pending") return res.status(400).json({ success: false, message: "Only pending orders can be accepted or rejected, and only once" });
  await ordersCollection.updateOne({ _id: o._id }, { $set: { status } });
  res.json({ success: true, message: `Order ${status}` });
});

// ---------------- Users / profile / stats ----------------
app.get("/api/users/me", verifyToken, async (req, res) => res.json({ success: true, user: cleanUser(req.user) }));

app.patch("/api/users/me", verifyToken, async (req, res) => {
  const allowed = {};
  if (req.body.name) allowed.name = String(req.body.name);
  if (req.body.image !== undefined) allowed.image = req.body.image;
  if (req.body.businessName !== undefined && req.user.role === "vendor") allowed.businessName = String(req.body.businessName);
  await usersCollection.updateOne({ _id: req.user._id }, { $set: allowed });
  res.json({ success: true, user: cleanUser({ ...req.user, ...allowed }) });
});

app.get("/api/users/customer-stats", verifyToken, verifyCustomer, async (req, res) => {
  const q = { customerId: req.userId };
  const [total, pending, accepted, rejected, cancelled] = await Promise.all([
    ordersCollection.countDocuments(q), ordersCollection.countDocuments({ ...q, status: "pending" }),
    ordersCollection.countDocuments({ ...q, status: "accepted" }), ordersCollection.countDocuments({ ...q, status: "rejected" }),
    ordersCollection.countDocuments({ ...q, status: "cancelled" }),
  ]);
  res.json({ success: true, stats: { total, pending, accepted, rejected, cancelled } });
});

app.get("/api/users/vendor-stats", verifyToken, verifyVendor, async (req, res) => {
  const q = { vendorId: req.userId };
  const [totalItems, activeItems, pendingItems, totalOrders, pendingOrders, acceptedOrders] = await Promise.all([
    menuItemsCollection.countDocuments(q), menuItemsCollection.countDocuments({ ...q, status: "approved", isActive: { $ne: false } }),
    menuItemsCollection.countDocuments({ ...q, status: "pending" }), ordersCollection.countDocuments(q),
    ordersCollection.countDocuments({ ...q, status: "pending" }), ordersCollection.countDocuments({ ...q, status: "accepted" }),
  ]);
  res.json({ success: true, stats: { totalItems, activeItems, pendingItems, totalOrders, pendingOrders, acceptedOrders, subscriptionPlan: req.user.subscriptionPlan || "free" } });
});

// ---------------- Payments: checkout-verify (mentor flow) + status ----------------
app.post("/api/payments/checkout-verify", verifyToken, verifyVendor, async (req, res) => {
  const { sessionId } = req.body || {};
  if (!sessionId) return res.status(400).json({ success: false, message: "Session ID is required" });
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["line_items"] });
    const line = session.line_items?.data?.[0];
    const priceOk = !process.env.STRIPE_PRICE_ID || line?.price?.id === process.env.STRIPE_PRICE_ID;
    const valid = session.metadata?.userId === req.userId && session.mode === "payment" &&
      session.status === "complete" && session.payment_status === "paid" && priceOk && (line?.quantity || 1) === 1;
    if (!valid) return res.status(400).json({ success: false, message: "Payment verification failed" });
    const existing = await transactionsCollection.findOne({ stripeSessionId: sessionId });
    if (existing) return res.json({ success: true, alreadyVerified: true, status: existing.status, message: "Payment already recorded" });
    await transactionsCollection.insertOne({
      vendorId: req.userId, plan: "premium", amount: (session.amount_total || 0) / 100,
      currency: session.currency || "usd", stripeSessionId: sessionId,
      stripeSubscriptionId: session.subscription || null, paymentIntent: session.payment_intent || null,
      priceId: line?.price?.id || null, status: "pending", createdAt: new Date(session.created * 1000), verifiedAt: new Date(),
    });
    // Do NOT activate yet — an admin approves/rejects verified payments from Transactions
    res.json({ success: true, status: "pending", message: "Payment verified. Waiting for admin approval." });
  } catch (e) {
    res.status(400).json({ success: false, message: e.message || "Payment verification failed" });
  }
});

// Public: current Premium price from Stripe (so the subscription page can show it before checkout)
app.get("/api/payments/price", async (req, res) => {
  try {
    if (!process.env.STRIPE_PRICE_ID) return res.status(503).json({ success: false, message: "Price not configured" });
    const price = await stripe.prices.retrieve(process.env.STRIPE_PRICE_ID);
    res.json({ success: true, amount: price.unit_amount / 100, currency: price.currency, recurring: price.recurring?.interval || "one-time" });
  } catch (e) { res.status(503).json({ success: false, message: e.message }); }
});

app.get("/api/payments/my-status", verifyToken, async (req, res) => {
  const user = await usersCollection.findOne({ _id: req.user._id });
  const pending = await transactionsCollection.findOne({ vendorId: req.userId, status: "pending" }, { sort: { createdAt: -1 } });
  res.json({ success: true, subscriptionPlan: user?.subscriptionPlan || "free", pendingPayment: !!pending, pendingTransactionId: pending?._id || null });
});

// Admin approves/rejects a Stripe-verified payment. Only "pending" (verified paid)
// transactions can be approved — failed/unpaid payments can never be marked successful.
app.patch("/api/admin/transactions/:id", verifyToken, verifyAdmin, async (req, res) => {
  const { action } = req.body || {};
  if (!["approve", "reject"].includes(action)) return res.status(400).json({ success: false, message: "Action must be approve or reject" });
  const tx = await transactionsCollection.findOne({ _id: oid(req.params.id) });
  if (!tx) return res.status(404).json({ success: false, message: "Transaction not found" });
  if (tx.status !== "pending") return res.status(400).json({ success: false, message: `Transaction already ${tx.status}` });
  if (action === "approve") {
    await transactionsCollection.updateOne({ _id: tx._id }, { $set: { status: "approved", reviewedAt: new Date(), reviewedBy: req.userId } });
    await usersCollection.updateOne({ _id: oid(tx.vendorId) }, { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: null } });
    return res.json({ success: true, message: "Payment approved. Vendor is now Premium." });
  }
  await transactionsCollection.updateOne({ _id: tx._id }, { $set: { status: "rejected", reviewedAt: new Date(), reviewedBy: req.userId } });
  res.json({ success: true, message: "Payment rejected. Vendor remains on Free plan." });
});

// ---------------- Admin APIs ----------------
app.get("/api/admin/stats", verifyToken, verifyAdmin, async (req, res) => {
  const [users, vendors, customers, items, pendingItems, transactions, orders, pendingOrders] = await Promise.all([
    usersCollection.countDocuments(), usersCollection.countDocuments({ role: "vendor" }), usersCollection.countDocuments({ role: "customer" }),
    menuItemsCollection.countDocuments(), menuItemsCollection.countDocuments({ status: "pending" }),
    transactionsCollection.countDocuments(), ordersCollection.countDocuments(), ordersCollection.countDocuments({ status: "pending" }),
  ]);
  res.json({ success: true, stats: { users, vendors, customers, items, pendingItems, transactions, orders, pendingOrders } });
});

app.get("/api/admin/users", verifyToken, verifyAdmin, async (req, res) => {
  const { search = "", role = "", plan = "" } = req.query;
  const q = {};
  if (role) q.role = role;
  if (plan) q.subscriptionPlan = plan;
  if (search) q.$or = [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }];
  const users = await usersCollection.find(q).sort({ createdAt: -1 }).limit(200).toArray();
  res.json({ success: true, users: users.map(cleanUser) });
});

app.patch("/api/admin/users/:id/block", verifyToken, verifyAdmin, async (req, res) => {
  const target = await usersCollection.findOne({ _id: oid(req.params.id) });
  if (!target) return res.status(404).json({ success: false, message: "User not found" });
  if (String(target._id) === req.userId) return res.status(400).json({ success: false, message: "You cannot block yourself" });
  await usersCollection.updateOne({ _id: target._id }, { $set: { isBlocked: !!req.body.isBlocked } });
  res.json({ success: true, message: req.body.isBlocked ? "User blocked" : "User unblocked" });
});

app.get("/api/admin/menu-items", verifyToken, verifyAdmin, async (req, res) => {
  const { search = "", status = "" } = req.query;
  const q = {};
  if (status) q.status = status;
  if (search) q.itemName = { $regex: search, $options: "i" };
  const items = await menuItemsCollection.find(q).sort({ createdAt: -1 }).limit(200).toArray();
  const enriched = await Promise.all(items.map(async (i) => {
    const v = await usersCollection.findOne({ _id: oid(i.vendorId) }).catch(() => null);
    return { ...i, vendor: v ? { name: v.name, email: v.email, businessName: v.businessName || "" } : null };
  }));
  res.json({ success: true, items: enriched });
});

app.patch("/api/admin/menu-items/:id/status", verifyToken, verifyAdmin, async (req, res) => {
  const { status } = req.body || {};
  if (!["pending", "approved", "rejected", "inactive"].includes(status)) return res.status(400).json({ success: false, message: "Invalid status" });
  const item = await menuItemsCollection.findOne({ _id: oid(req.params.id) });
  if (!item) return res.status(404).json({ success: false, message: "Item not found" });
  if (status === "approved" && item.isActive !== false && item.status !== "approved") {
    const vendor = await usersCollection.findOne({ _id: oid(item.vendorId) });
    if (vendor && vendor.subscriptionPlan !== "premium") {
      const active = await menuItemsCollection.countDocuments({ vendorId: String(vendor._id), status: "approved", isActive: { $ne: false } });
      if (active >= 3) return res.status(403).json({ success: false, message: "This free vendor already has 3 active items. Upgrade required." });
    }
  }
  await menuItemsCollection.updateOne({ _id: item._id }, { $set: { status, isActive: status === "inactive" ? false : item.isActive !== false, updatedAt: new Date() } });
  res.json({ success: true, message: `Item ${status}` });
});

app.delete("/api/admin/menu-items/:id", verifyToken, verifyAdmin, async (req, res) => {
  await menuItemsCollection.deleteOne({ _id: oid(req.params.id) });
  res.json({ success: true, message: "Item deleted" });
});

app.get("/api/admin/transactions", verifyToken, verifyAdmin, async (req, res) => {
  const txs = await transactionsCollection.find({}).sort({ createdAt: -1 }).limit(200).toArray();
  const enriched = await Promise.all(txs.map(async (t) => {
    const v = await usersCollection.findOne({ _id: oid(t.vendorId) }).catch(() => null);
    return { ...t, vendor: v ? { name: v.name, email: v.email } : null };
  }));
  res.json({ success: true, transactions: enriched });
});

app.get("/api/admin/orders", verifyToken, verifyAdmin, async (req, res) => {
  const orders = await ordersCollection.find({}).sort({ createdAt: -1 }).limit(200).toArray();
  res.json({ success: true, orders });
});

// ---------------- Start ----------------
async function run() {
  await client.connect();
  await Promise.all([
    menuItemsCollection.createIndex({ status: 1, isActive: 1, category: 1 }),
    menuItemsCollection.createIndex({ vendorId: 1, createdAt: -1 }),
    ordersCollection.createIndex({ customerId: 1, createdAt: -1 }),
    ordersCollection.createIndex({ vendorId: 1, status: 1 }),
    transactionsCollection.createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }),
    usersCollection.createIndex({ email: 1 }, { unique: true, sparse: true }),
  ]).catch((e) => console.warn("[db] index warning:", e.message));
  console.log("[db] connected:", db.databaseName);
  app.listen(port, () => console.log(`PizzaHub server listening on port ${port}`));
}
run().catch(console.dir);

app.use((req, res) => res.status(404).json({ success: false, message: "Route not found" }));
