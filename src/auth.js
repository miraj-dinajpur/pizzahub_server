import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins";
import { connectDB } from "./db.js";

export function createAuth() {
  // db is set by connectDB() before this is called (see index.js)
  return betterAuth({
    appName: "PizzaHub",
    secret: process.env.BETTER_AUTH_SECRET || "dev-only-change-me-secret-32chars-min",
    baseURL: process.env.BETTER_AUTH_URL || "http://localhost:8000",
    database: mongodbAdapter(getRawDb()),
    emailAndPassword: { enabled: true, minPasswordLength: 6 },
    socialProviders: {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID || "",
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
        // Google users default to customer — vendor role is chosen at email signup
        mapProfileToUser: () => ({ role: "customer" }),
      },
    },
    trustedOrigins: [process.env.CLIENT_URL || "http://localhost:3000"],
    plugins: [jwt()],
    user: {
      additionalFields: {
        role: {
          type: ["customer", "vendor", "admin"],
          required: true,
          defaultValue: "customer",
          input: true, // signup may pick customer/vendor only (enforced by hook below)
        },
        subscriptionPlan: {
          type: ["free", "premium"],
          required: false,
          defaultValue: "free",
          input: false, // security: clients can never set their own plan
        },
        isBlocked: { type: "boolean", required: false, defaultValue: false, input: false },
        businessName: { type: "string", required: false, input: true },
        subscriptionExpiresAt: { type: "date", required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Admin accounts must never be created through public registration
            if (user.role === "admin") throw new Error("Admin role cannot be self-registered");
            if (!["customer", "vendor"].includes(user.role)) user.role = "customer";
            return { data: user };
          },
        },
      },
    },
    ...(process.env.NODE_ENV === "production"
      ? { advanced: { defaultCookieAttributes: { sameSite: "none", secure: true } } }
      : {}),
  });
}

// mongodbAdapter needs the raw Db handle; connectDB() caches it synchronously after connect.
import { col } from "./db.js";
function getRawDb() {
  // connectDB stores the db in module scope; reach it via a sync getter we set there is
  // not available, so we re-derive: the adapter accepts the promise-resolved db through
  // the cached client. We expose it via globalThis set in connectDB wrapper below.
  return globalThis.__pizzahubDb;
}
