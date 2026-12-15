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

  return r;
}
