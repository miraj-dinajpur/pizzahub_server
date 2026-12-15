import { createRemoteJWKSet, jwtVerify } from "jose";
import { col } from "../db.js";

// JWT verification via Better Auth JWKS (jwt plugin). JWKS lives on THIS server
// (BETTER_AUTH_URL), not on the client — auth is mounted on Express.
let jwks = null;
function getJWKS() {
  const base = process.env.BETTER_AUTH_URL || `http://localhost:${process.env.PORT || 8000}`;
  jwks ??= createRemoteJWKSet(new URL(`${base}/api/auth/jwks`));
  return jwks;
}

async function userFromSession(auth, req) {
  try {
    const session = await auth.api.getSession({ headers: req.headers });
    if (session?.user?.id) return session.user;
  } catch {}
  return null;
}

async function userFromBearer(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getJWKS());
    const id = payload.sub || payload.id;
    if (!id) return null;
    const user = await col.users().findOne({ _id: id }).catch(() => null)
      || await col.users().findOne({ _id: await import("mongodb").then(m => { try { return new m.ObjectId(id); } catch { return id; } }) }).catch(() => null);
    return user;
  } catch {
    return null;
  }
}

export function makeAuthMiddleware(auth) {
  // Resolve the *fresh* user document from Mongo (JWT/session claims can be stale
  // for role / isBlocked / subscriptionPlan).
  async function resolveUser(req) {
    const fromSession = await userFromSession(auth, req);
    let user = null;
    if (fromSession) {
      user = await col.users().findOne({ email: fromSession.email }).catch(() => null) || fromSession;
    }
    if (!user) user = await userFromBearer(req);
    return user;
  }

  const requireAuth = async (req, res, next) => {
    const user = await resolveUser(req);
    if (!user) return res.status(401).json({ success: false, message: "Unauthorized. Please sign in." });
    if (user.isBlocked) return res.status(403).json({ success: false, message: "Your account is blocked." });
    req.user = user;
    req.userId = String(user._id || user.id);
    next();
  };

  const requireRole = (...roles) => async (req, res, next) => {
    if (!req.user) {
      const user = await resolveUser(req);
      if (!user) return res.status(401).json({ success: false, message: "Unauthorized. Please sign in." });
      req.user = user; req.userId = String(user._id || user.id);
    }
    if (req.user.isBlocked) return res.status(403).json({ success: false, message: "Your account is blocked." });
    if (!roles.includes(req.user.role)) return res.status(403).json({ success: false, message: `Forbidden. ${roles.join(" or ")} role required.` });
    next();
  };

  return { requireAuth, requireRole, resolveUser };
}
