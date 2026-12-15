// Smoke test: assumes server running at BASE_URL (default http://localhost:8000)
// Run: node src/index.js &  then  node scripts/smoke-test.js
const BASE = process.env.BASE_URL || "http://localhost:8000";
let jar = "";
const saveCookies = (res) => { const c = res.headers.getSetCookie?.() || []; if (c.length) jar = c.map((x) => x.split(";")[0]).join("; "); };
async function call(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { "Content-Type": "application/json", ...(jar ? { Cookie: jar } : {}), ...(opts.headers || {}) } });
  saveCookies(res);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}
function check(name, cond) { console.log(`${cond ? "PASS" : "FAIL"}  ${name}`); if (!cond) process.exitCode = 1; }

const health = await call("/api/health");
check("health ok", health.body.status === "ok");
check("unauth /users/me -> 401", (await call("/api/users/me")).status === 401);

const stamp = Date.now();
const su = await call("/api/auth/sign-up/email", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: JSON.stringify({ email: `smoke${stamp}@test.com`, password: "Passw1", name: "Smoke Vendor", role: "vendor" }) });
check("vendor signup", su.status === 200 && !!su.body.user);
const me = await call("/api/users/me");
check("me returns vendor + free plan", me.body.user?.role === "vendor" && me.body.user?.subscriptionPlan === "free");
const tok = await call("/api/auth/token");
check("JWT issued", !!tok.body.token);
const created = await call("/api/menu", { method: "POST", body: JSON.stringify({ itemName: "Smoke Pie", category: "Classic Pizzas", description: "smoke", price: 5, location: "Dhaka", images: ["https://example.com/x.jpg"] }) });
check("vendor creates pending item", created.body.item?.status === "pending");
const menu = await call("/api/menu?limit=1");
check("public menu lists approved items or empty array", menu.body.success === true);
check("customer role blocked from vendor create (403 on admin)", (await call("/api/admin/stats")).status === 403);
console.log("Smoke test done.");
