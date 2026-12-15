import express from "express";
import { ObjectId } from "mongodb";
import { col } from "../db.js";

const oid = (id) => { try { return new ObjectId(id); } catch { return id; } };
async function enrich(order) {
  const [item, customer, vendor] = await Promise.all([
    col.menuItems().findOne({ _id: oid(order.itemId) }).catch(() => null),
    col.users().findOne({ _id: oid(order.customerId) }).catch(() => null),
    col.users().findOne({ _id: oid(order.vendorId) }).catch(() => null),
  ]);
  const pick = (u) => u ? { name: u.name, email: u.email, image: u.image, businessName: u.businessName || "" } : null;
  return { ...order, item: item ? { itemName: item.itemName, images: item.images, price: item.price, location: item.location, category: item.category } : null, customer: pick(customer), vendor: pick(vendor) };
}

export default function orderRoutes({ requireRole }) {
  const r = express.Router();

  // Customer places order (price/vendor taken from DB, never from the client)
  r.post("/", requireRole("customer"), async (req, res) => {
    const { itemId, deliveryDate, deliveryAddress, message = "" } = req.body || {};
    if (!itemId || !deliveryDate || !deliveryAddress) return res.status(400).json({ success: false, message: "Item, delivery date and address are required" });
    const item = await col.menuItems().findOne({ _id: oid(itemId) });
    if (!item || item.status !== "approved" || item.isActive === false) return res.status(400).json({ success: false, message: "This item is not available to order" });
    if (String(item.vendorId) === req.userId) return res.status(403).json({ success: false, message: "You cannot order your own item" });
    const dup = await col.orders().findOne({ customerId: req.userId, itemId: String(item._id), deliveryDate, status: { $in: ["pending", "accepted"] } });
    if (dup) return res.status(409).json({ success: false, message: "You already have an active order for this item on that date" });
    const doc = { itemId: String(item._id), vendorId: String(item.vendorId), customerId: req.userId, deliveryDate, deliveryAddress, message, status: "pending", createdAt: new Date() };
    const out = await col.orders().insertOne(doc);
    res.status(201).json({ success: true, order: await enrich({ ...doc, _id: out.insertedId }) });
  });

  r.get("/my", requireRole("customer"), async (req, res) => {
    const orders = await col.orders().find({ customerId: req.userId }).sort({ createdAt: -1 }).toArray();
    res.json({ success: true, orders: await Promise.all(orders.map(enrich)) });
  });

  r.patch("/:id/cancel", requireRole("customer"), async (req, res) => {
    const o = await col.orders().findOne({ _id: oid(req.params.id) });
    if (!o || String(o.customerId) !== req.userId) return res.status(404).json({ success: false, message: "Order not found" });
    if (o.status !== "pending") return res.status(400).json({ success: false, message: "Only pending orders can be cancelled" });
    await col.orders().updateOne({ _id: o._id }, { $set: { status: "cancelled" } });
    res.json({ success: true, message: "Order cancelled" });
  });

  // Vendor incoming orders
  r.get("/vendor/incoming", requireRole("vendor"), async (req, res) => {
    const orders = await col.orders().find({ vendorId: req.userId }).sort({ createdAt: -1 }).toArray();
    res.json({ success: true, orders: await Promise.all(orders.map(enrich)) });
  });

  r.patch("/vendor/:id", requireRole("vendor"), async (req, res) => {
    const { status } = req.body || {};
    if (!["accepted", "rejected"].includes(status)) return res.status(400).json({ success: false, message: "Status must be accepted or rejected" });
    const o = await col.orders().findOne({ _id: oid(req.params.id) });
    if (!o || String(o.vendorId) !== req.userId) return res.status(404).json({ success: false, message: "Order not found" });
    if (o.status !== "pending") return res.status(400).json({ success: false, message: "Only pending orders can be accepted or rejected, and only once" });
    await col.orders().updateOne({ _id: o._id }, { $set: { status } });
    res.json({ success: true, message: `Order ${status}` });
  });

  return r;
}
