import express from "express";
import { ObjectId } from "mongodb";
import { col } from "../db.js";

const CATEGORIES = ["Classic Pizzas", "Vegetarian Pizzas", "Meat Lovers", "Specialty / Gourmet Pizzas", "Sides & Appetizers", "Beverages & Desserts"];
const oid = (id) => { try { return new ObjectId(id); } catch { return id; } };

async function withVendor(item) {
  if (!item) return item;
  const v = await col.users().findOne({ _id: oid(item.vendorId) }).catch(() => null)
    || await col.users().findOne({ _id: item.vendorId }).catch(() => null);
  return { ...item, vendor: v ? { name: v.name, image: v.image, businessName: v.businessName || "", subscriptionPlan: v.subscriptionPlan || "free" } : null };
}

export default function menuRoutes({ requireAuth, requireRole, resolveUser }) {
  const r = express.Router();

  // GET /api/menu — public approved+active, search/filter/sort/pagination (Challenge #1)
  r.get("/", async (req, res) => {
    const { search = "", category = "", location = "", sort = "newest" } = req.query;
    const page = Math.max(1, parseInt(req.query.page || "1"));
    const limit = Math.min(24, Math.max(1, parseInt(req.query.limit || "12")));
    const q = { status: "approved", isActive: { $ne: false } };
    if (search) q.itemName = { $regex: search, $options: "i" };
    if (category) q.category = category;
    if (location) q.location = { $regex: location, $options: "i" };
    const sortMap = { price_asc: { price: 1 }, price_desc: { price: -1 }, newest: { createdAt: -1 }, oldest: { createdAt: 1 } };
    const total = await col.menuItems().countDocuments(q);
    const items = await col.menuItems().find(q).sort(sortMap[sort] || sortMap.newest).skip((page - 1) * limit).limit(limit).toArray();
    res.json({ success: true, items: await Promise.all(items.map(withVendor)), total, page, pages: Math.ceil(total / limit) });
  });

  r.get("/featured", async (req, res) => {
    const items = await col.menuItems().find({ status: "approved", isActive: { $ne: false } }).sort({ createdAt: -1, price: 1 }).limit(12).toArray();
    // Premium vendors first, then fill to at least 6
    const all = await Promise.all(items.map(withVendor));
    all.sort((a, b) => ((b.vendor?.subscriptionPlan === "premium") - (a.vendor?.subscriptionPlan === "premium")));
    res.json({ success: true, items: all.slice(0, 6) });
  });

  r.get("/locations", async (req, res) => {
    const locs = await col.menuItems().distinct("location", { status: "approved" });
    res.json({ success: true, locations: locs.filter(Boolean) });
  });

  r.get("/:id", async (req, res) => {
    const item = await col.menuItems().findOne({ _id: oid(req.params.id) });
    if (!item) return res.status(404).json({ success: false, message: "Menu item not found" });
    if (item.status !== "approved" || item.isActive === false) {
      const user = await resolveUser(req).catch(() => null);
      const isOwner = user && String(item.vendorId) === String(user._id || user.id);
      if (!isOwner && user?.role !== "admin") return res.status(404).json({ success: false, message: "Menu item not found" });
    }
    res.json({ success: true, item: await withVendor(item) });
  });

  // Vendor creates (status pending until admin approves)
  r.post("/", requireRole("vendor"), async (req, res) => {
    const { itemName, category, description, price, location, images } = req.body || {};
    if (!itemName || !category || !description || !price || !location || !images?.length)
      return res.status(400).json({ success: false, message: "All fields including at least one image are required" });
    if (!CATEGORIES.includes(category)) return res.status(400).json({ success: false, message: "Invalid category" });
    if (req.user.subscriptionPlan !== "premium") {
      const active = await col.menuItems().countDocuments({ vendorId: req.userId, status: "approved", isActive: { $ne: false } });
      if (active >= 3) return res.status(403).json({ success: false, message: "Free plan allows max 3 active items. Upgrade to Premium for unlimited items.", code: "FREE_LIMIT" });
    }
    const doc = { vendorId: req.userId, itemName, category, description, price: Number(price), location, images, status: "pending", isActive: true, createdAt: new Date(), updatedAt: new Date() };
    const out = await col.menuItems().insertOne(doc);
    res.status(201).json({ success: true, item: await withVendor({ ...doc, _id: out.insertedId }) });
  });

  r.get("/vendor/mine", requireRole("vendor"), async (req, res) => {
    const items = await col.menuItems().find({ vendorId: req.userId }).sort({ createdAt: -1 }).toArray();
    res.json({ success: true, items: await Promise.all(items.map(withVendor)) });
  });

  r.put("/vendor/:id", requireRole("vendor"), async (req, res) => {
    const item = await col.menuItems().findOne({ _id: oid(req.params.id) });
    if (!item || String(item.vendorId) !== req.userId) return res.status(404).json({ success: false, message: "Item not found" });
    const allowed = {};
    for (const k of ["itemName", "category", "description", "price", "location", "images", "isActive"])
      if (req.body[k] !== undefined) allowed[k] = k === "price" ? Number(req.body[k]) : req.body[k];
    // Content edits to an approved item need re-approval
    const contentChanged = ["itemName", "category", "description", "price", "location", "images"].some(k => allowed[k] !== undefined && String(allowed[k]) !== String(item[k]));
    if (contentChanged && item.status === "approved") allowed.status = "pending";
    allowed.updatedAt = new Date();
    await col.menuItems().updateOne({ _id: item._id }, { $set: allowed });
    res.json({ success: true, message: "Menu item updated", item: await withVendor(await col.menuItems().findOne({ _id: item._id })) });
  });

  r.delete("/vendor/:id", requireRole("vendor"), async (req, res) => {
    const item = await col.menuItems().findOne({ _id: oid(req.params.id) });
    if (!item || String(item.vendorId) !== req.userId) return res.status(404).json({ success: false, message: "Item not found" });
    await col.menuItems().deleteOne({ _id: item._id });
    res.json({ success: true, message: "Menu item deleted" });
  });

  return r;
}
