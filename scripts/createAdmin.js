// Creates (or promotes) the admin account. Usage: ADMIN_EMAIL=.. ADMIN_PASSWORD=.. npm run create-admin
import "dotenv/config";
import { connectDB, col } from "../src/db.js";
import { createAuth } from "../src/auth.js";

const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
if (!email || !password) { console.error("Set ADMIN_EMAIL and ADMIN_PASSWORD in .env first."); process.exit(1); }
await connectDB();
const auth = createAuth();
const existing = await col.users().findOne({ email });
if (!existing) {
  await auth.api.signUpEmail({ body: { email, password, name: "PizzaHub Admin", role: "customer" } });
  console.log("Created admin login account:", email);
} else console.log("Account exists, promoting to admin:", email);
await col.users().updateOne({ email }, { $set: { role: "admin", isBlocked: false } });
console.log("Done. Admin login:", email);
process.exit(0);
