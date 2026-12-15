import express from "express";
import Stripe from "stripe";
import { col } from "../db.js";

const stripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) throw Object.assign(new Error("Stripe is not configured (STRIPE_SECRET_KEY missing)"), { status: 503 });
  return new Stripe(process.env.STRIPE_SECRET_KEY);
};
const CLIENT_URL = () => process.env.CLIENT_URL || "http://localhost:3000";

export default function paymentRoutes({ requireAuth, requireRole }) {
  const r = express.Router();

  // Webhook MUST receive the raw body — register before express.json() in this router.
  // Mounted at /api/payments, but the path here is /webhook.
  r.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    let event;
    try {
      event = stripe().webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
    } catch (e) {
      return res.status(400).json({ success: false, message: `Webhook signature verification failed: ${e.message}` });
    }
    try {
      if (event.type === "checkout.session.completed") {
        const s = event.data.object;
        const userId = s.metadata?.userId;
        if (userId && s.payment_status === "paid") {
          const existing = await col.transactions().findOne({ stripeSessionId: s.id });
          if (!existing) {
            await col.transactions().insertOne({
              vendorId: userId, plan: "premium", amount: (s.amount_total || 0) / 100,
              currency: s.currency || "usd", stripeSessionId: s.id,
              stripeSubscriptionId: s.subscription || null, status: "paid", createdAt: new Date(),
            });
            await col.users().updateOne(
              { $or: [{ _id: userId }, { email: s.customer_details?.email || s.customer_email }] },
              { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: s.subscription ? new Date(Date.now() + 30 * 864e5) : null } }
            );
          }
        }
      }
      if (event.type === "customer.subscription.deleted" || event.type === "customer.subscription.expired") {
        const sub = event.data.object;
        await col.users().updateOne({ subscriptionPlan: "premium" }, { $set: { subscriptionPlan: "free", subscriptionExpiresAt: null } }).catch(() => {});
        // Narrow by known subscription id when present
        const tx = await col.transactions().findOne({ stripeSubscriptionId: sub.id });
        if (tx) await col.users().updateOne({ _id: tx.vendorId }, { $set: { subscriptionPlan: "free", subscriptionExpiresAt: null } });
      }
      if (event.type === "invoice.payment_succeeded" && event.data.object.subscription) {
        const tx = await col.transactions().findOne({ stripeSubscriptionId: event.data.object.subscription });
        if (tx) await col.users().updateOne({ _id: tx.vendorId }, { $set: { subscriptionPlan: "premium", subscriptionExpiresAt: new Date(Date.now() + 30 * 864e5) } });
      }
    } catch (e) {
      console.error("[webhook]", e);
      return res.status(500).json({ success: false, message: "Webhook handler error" });
    }
    res.json({ received: true });
  });

  r.post("/create-checkout-session", requireRole("vendor"), async (req, res) => {
    try {
      if (req.user.subscriptionPlan === "premium") return res.status(400).json({ success: false, message: "You are already Premium" });
      if (!process.env.STRIPE_PRICE_ID) return res.status(503).json({ success: false, message: "STRIPE_PRICE_ID is not configured" });
      const session = await stripe().checkout.sessions.create({
        mode: "payment",
        line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
        customer_email: req.user.email,
        client_reference_id: req.userId,
        metadata: { userId: req.userId, email: req.user.email },
        success_url: `${CLIENT_URL()}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${CLIENT_URL()}/payment-cancel`,
      });
      res.json({ success: true, url: session.url, sessionId: session.id });
    } catch (e) { res.status(e.status || 500).json({ success: false, message: e.message }); }
  });

  // Success page polls this until the webhook has activated Premium (webhook is the source of truth)
  r.get("/my-status", requireAuth, async (req, res) => {
    const user = await col.users().findOne({ _id: req.user._id });
    res.json({ success: true, subscriptionPlan: user?.subscriptionPlan || "free" });
  });

  return r;
}
