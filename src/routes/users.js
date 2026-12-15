import express from "express";
import { col } from "../db.js";

export default function userRoutes({ requireAuth }) {
  const r = express.Router();
  const clean = (u) => u && ({ id: String(u._id || u.id), name: u.name, email: u.email, image: u.image, role: u.role, isBlocked: !!u.isBlocked, businessName: u.businessName || "", subscriptionPlan: u.subscriptionPlan || "free", subscriptionExpiresAt: u.subscriptionExpiresAt || null, createdAt: u.createdAt });

  r.get("/me", requireAuth, async (req, res) => res.json({ success: true, user: clean(req.user) }));

  // Profile update — role/subscription fields are stripped, never accepted from clients
  r.patch("/me", requireAuth, async (req, res) => {
    const allowed = {};
    if (req.body.name) allowed.name = String(req.body.name);
    if (req.body.image !== undefined) allowed.image = req.body.image;
    if (req.body.businessName !== undefined && req.user.role === "vendor") allowed.businessName = String(req.body.businessName);
    await col.users().updateOne({ _id: req.user._id }, { $set: allowed });
    res.json({ success: true, user: clean({ ...req.user, ...allowed }) });
  });

  // Dashboard stats (fresh from Mongo, per signed-in user)
  r.get("/customer-stats", requireAuth, async (req, res) => {
    const q = { customerId: req.userId };
    const [total, pending, accepted, rejected, cancelled] = await Promise.all([
      col.orders().countDocuments(q), col.orders().countDocuments({ ...q, status: "pending" }),
      col.orders().countDocuments({ ...q, status: "accepted" }), col.orders().countDocuments({ ...q, status: "rejected" }),
      col.orders().countDocuments({ ...q, status: "cancelled" }),
    ]);
    res.json({ success: true, stats: { total, pending, accepted, rejected, cancelled } });
  });

  r.get("/vendor-stats", requireAuth, async (req, res) => {
    const q = { vendorId: req.userId };
    const [totalItems, activeItems, pendingItems, totalOrders, pendingOrders, acceptedOrders] = await Promise.all([
      col.menuItems().countDocuments(q), col.menuItems().countDocuments({ ...q, status: "approved", isActive: { $ne: false } }),
      col.menuItems().countDocuments({ ...q, status: "pending" }), col.orders().countDocuments(q),
      col.orders().countDocuments({ ...q, status: "pending" }), col.orders().countDocuments({ ...q, status: "accepted" }),
    ]);
    res.json({ success: true, stats: { totalItems, activeItems, pendingItems, totalOrders, pendingOrders, acceptedOrders, subscriptionPlan: req.user.subscriptionPlan || "free" } });
  });

  return r;
}
