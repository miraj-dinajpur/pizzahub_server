import { MongoClient } from "mongodb";

// Single shared MongoClient for the whole process (Better Auth adapter + APIs).
// Never create/close clients per request — that caused MongoTopologyClosedError.
let clientPromise = null;
let db = null;

export async function connectDB() {
  if (db) return db;
  if (!clientPromise) {
    clientPromise = (async () => {
      let uri = process.env.MONGODB_URI;
      if (!uri) {
        // Local dev fallback only: in-memory Mongo so the app runs with zero config.
        // Production (Render) must set MONGODB_URI.
        const { MongoMemoryServer } = await import("mongodb-memory-server");
        const mongod = await MongoMemoryServer.create();
        uri = mongod.getUri();
        console.warn("[db] MONGODB_URI not set — using in-memory MongoDB (data resets on restart)");
      }
      const client = new MongoClient(uri, { maxPoolSize: 10 });
      await client.connect();
      db = client.db(process.env.MONGODB_DB || "pizzahub");
      globalThis.__pizzahubDb = db;
      console.log("[db] connected:", db.databaseName);
      await Promise.all([
        db.collection("menuItems").createIndex({ status: 1, isActive: 1, category: 1 }),
        db.collection("menuItems").createIndex({ vendorId: 1, createdAt: -1 }),
        db.collection("orders").createIndex({ customerId: 1, createdAt: -1 }),
        db.collection("orders").createIndex({ vendorId: 1, status: 1 }),
        db.collection("transactions").createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }),
        db.collection("user").createIndex({ email: 1 }, { unique: true, sparse: true }),
      ]).catch((e) => console.warn("[db] index warning:", e.message));
      return db;
    })();
  }
  return clientPromise;
}

export const col = {
  users: () => db.collection("user"),
  menuItems: () => db.collection("menuItems"),
  orders: () => db.collection("orders"),
  transactions: () => db.collection("transactions"),
};
