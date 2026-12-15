// Seeds a demo vendor + approved menu items so the homepage isn't empty.
// Usage: npm run seed   (requires MONGODB_URI in .env for persistent data)
import "dotenv/config";
import { ObjectId } from "mongodb";
import { connectDB, col } from "../src/db.js";

await connectDB();
const existing = await col.menuItems().countDocuments({ status: "approved" });
if (existing > 0) { console.log(`Already ${existing} approved items — skipping seed.`); process.exit(0); }

const vendorId = new ObjectId();
await col.users().updateOne(
  { email: "demo@pizzahub.test" },
  { $set: { name: "Demo Pizza Co.", email: "demo@pizzahub.test", image: "", role: "vendor", subscriptionPlan: "premium", isBlocked: false, businessName: "Demo Pizza Co.", emailVerified: true, createdAt: new Date(), updatedAt: new Date() } },
  { upsert: true }
);
const v = await col.users().findOne({ email: "demo@pizzahub.test" });
const vid = String(v._id);
const img = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=800&q=80`;
const items = [
  ["Margherita Classica", "Classic Pizzas", "San Marzano tomato, fior di latte mozzarella, fresh basil on a wood-fired crust.", 12.99, "Dhaka — Banani", [img("photo-1574071318508-1cdbab80d002")]],
  ["Ortolana Verde", "Vegetarian Pizzas", "Grilled zucchini, bell peppers, red onion, pesto drizzle and mozzarella.", 14.49, "Dhaka — Uttara", [img("photo-1511689660979-10d2b1aada49")]],
  ["Pepperoni Blaze", "Meat Lovers", "Double pepperoni, smoked mozzarella, chilli honey on a blistered crust.", 16.99, "Chattogram — Agrabad", [img("photo-1628840042765-356cda07504e")]],
  ["Quattro Formaggi", "Specialty / Gourmet Pizzas", "Mozzarella, gorgonzola, parmesan and goat cheese with thyme.", 18.99, "Dhaka — Gulshan", [img("photo-1571407970349-bc81e7e96d47")]],
  ["Garlic Knots Basket", "Sides & Appetizers", "Hand-knotted dough, garlic butter, parmesan snow, marinara dip.", 6.99, "Dhaka — Banani", [img("photo-1571066811602-716837d681de")]],
  ["Tiramisu Cup", "Beverages & Desserts", "Espresso-soaked ladyfingers, mascarpone cloud, cocoa dust.", 7.49, "Sylhet — Zindabazar", [img("photo-1571877227200-a0d98ea607e9")]],
  ["BBQ Chicken Feast", "Meat Lovers", "Char-grilled chicken, caramelised onion, BBQ swirl, coriander.", 17.49, "Dhaka — Mirpur", [img("photo-1565299624946-b28f40a0ae38")]],
  ["Mint Lemonade", "Beverages & Desserts", "Hand-pressed lemons, garden mint, sparkling water.", 3.99, "Chattogram — GEC Circle", [img("photo-1556679343-c7306c1976bc")]],
];
await col.menuItems().insertMany(items.map(([itemName, category, description, price, location, images]) =>
  ({ vendorId: vid, itemName, category, description, price, location, images, status: "approved", isActive: true, createdAt: new Date(), updatedAt: new Date() })));
console.log(`Seeded demo vendor ${vid} + ${items.length} approved items.`);
process.exit(0);
