import express from "express";
import { ObjectId } from "mongodb";
import { col } from "../db.js";

const oid = (id) => { try { return new ObjectId(id); } catch { return id; } };
const cleanUser = (u) => ({ id: String(u._id || u.id), name: u.name, email: u.email, image: u.image, role: u.role, isBlocked: !!u.isBlocked, businessName: u.businessName || "", subscriptionPlan: u.subscriptionPlan || "free", createdAt: u.createdAt });

export default function adminRoutes({ requireRole }) {
  const r = express.Router();
  r.use(requireRole("admin"));

  r.get("/stats", async (req, res) => {
    const [users, vendors, customers, items, pendingItems, transactions, orders, pendingOrders] = await Promise.all([
      col.users().countDocuments(), col.users().countDocuments({ role: "vendor" }), col.users().countDocuments({ role: "customer" }),
      col.menuItems().countDocuments(), col.menuItems().countDocuments({ status: "pending" }),
      col.transactions().countDocuments(), col.orders().countDocuments(), col.orders().countDocuments({ status: "pending" }),
    ]);
    res.json({ success: true, stats: { users, vendors, customers, items, pendingItems, transactions, orders, pendingOrders } });
  });

  r.get("/users", async (req, res) => {
    const { search = "", role = "", plan = "" } = req.query;
    const q = {};
    if (role) q.role = role;
    if (plan) q.subscriptionPlan = plan;
    if (search) q.$or = [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }];
    const users = await col.users().find(q).sort({ createdAt: -1 }).limit(200).toArray();
    res.json({ success: true, users: users.map(cleanUser) });
  });

  r.patch("/users/:id/block", async (req, res) => {
    const { isBlocked } = req.body || {};
    const target = await col.users().findOne({ _id: oid(req.params.id) });
    if (!target) return res.status(404).json({ success: false, message: "User not found" });
    if (String(target._id) === req.userId) return res.status(400).json({ success: false, message: "You cannot block yourself" });
    await col.users().updateOne({ _id: target._id }, { $set: { isBlocked: !!isBlocked } });
    res.json({ success: true, message: isBlocked ? "User blocked" : "User unblocked" });
  });

  r.get("/menu-items", async (req, res) => {
    const { search = "", status = "" } = req.query;
    const q = {};
    if (status) q.status = status;
    if (search) q.itemName = { $regex: search, $options: "i" };
    const items = await col.menuItems().find(q).sort({ createdAt: -1 }).limit(200).toArray();
    const enriched = await Promise.all(items.map(async (i) => {
      const v = await col.users().findOne({ _id: oid(i.vendorId) }).catch(() => null);
      return { ...i, vendor: v ? { name: v.name, email: v.email, businessName: v.businessName || "" } : null };
    }));
    res.json({ success: true, items: enriched });
  });

  r.patch("/menu-items/:id/status", async (req, res) => {
    const { status } = req.body || {};
    if (!["pending", "approved", "rejected", "inactive"].includes(status)) return res.status(400).json({ success: false, message: "Invalid status" });
    const item = await col.menuItems().findOne({ _id: oid(req.params.id) });
    if (!item) return res.status(404).json({ success: false, message: "Item not found" });
    // Free-plan gate: approving a 4th active item for a free vendor is blocked
    if (status === "approved" && item.isActive !== false) {
      const vendor = await col.users().findOne({ _id: oid(item.vendorId) });
      if (vendor && vendor.subscriptionPlan !== "premium" && String(item._id) !== String(item._id)) {}
      if (vendor && vendor.subscriptionPlan !== "premium" && item.status !== "approved") {
        const active = await col.menuItems().countDocuments({ vendorId: String(vendor._id), status: "approved", isActive: { $ne: false } });
        if (active >= 3) return res.status(403).json({ success: false, message: "This free vendor already has 3 active items. Upgrade required." });
      }
    }
    await col.menuItems().updateOne({ _id: item._id }, { $set: { status, isActive: status === "inactive" ? false : item.isActive !== false, updatedAt: new Date() } });
    res.json({ success: true, message: `Item ${status}` });
  });

  r.delete("/menu-items/:id", async (req, res) => {
    await col.menuItems().deleteOne({ _id: oid(req.params.id) });
    res.json({ success: true, message: "Item deleted" });
  });

  r.get("/transactions", async (req, res) => {
    const txs = await col.transactions().find({}).sort({ createdAt: -1 }).limit(200).toArray();
    const enriched = await Promise.all(txs.map(async (t) => {
      const v = await col.users().findOne({ _id: oid(t.vendorId) }).catch(() => null);
      return { ...t, vendor: v ? { name: v.name, email: v.email } : null };
    }));
    res.json({ success: true, transactions: enriched });
  });

  r.get("/orders", async (req, res) => {
    const orders = await col.orders().find({}).sort({ createdAt: -1 }).limit(200).toArray();
    res.json({ success: true, orders });
  });

  return r;
}
