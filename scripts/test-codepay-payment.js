const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const db = new DatabaseSync(path.join(root, "data", "vibeport.db"));
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
const port = 4650 + crypto.randomInt(0, 120);
const email = `codepay-${suffix}@example.test`;
let core;
let userId;
let channelId;

function assert(condition, message) { if (!condition) throw new Error(message); }

function callbackSign(params, token) {
  return crypto.createHash("md5").update(`pay_id=${params.pay_id}&money=${params.money}&price=${params.price}&param=${params.param || ""}&pay_no=${params.pay_no}&type=${params.type}&token=${token}`, "utf8").digest("hex");
}

async function request(base, pathname, options = {}) {
  return fetch(`${base}${pathname}`, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
}

function startCore() {
  core = spawn(process.execPath, ["server.js", String(port)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("码支付测试核心服务启动超时")), 8000);
    core.stdout.on("data", (chunk) => { if (String(chunk).includes(`http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(); } });
    core.stderr.on("data", (chunk) => process.stderr.write(chunk));
    core.on("error", reject);
  });
}

async function main() {
  await startCore();
  const base = `http://127.0.0.1:${port}`;
  const login = await request(base, "/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
  assert(login.status === 200, "管理员登录失败");
  const adminCookie = login.headers.get("set-cookie").split(";")[0];
  const channel = await request(base, "/api/sites/site_root_agent/payment-channels", { method: "POST", headers: { Cookie: adminCookie }, body: {
    provider: "CODEPAY", displayName: "回归码支付", merchantId: `codepay-${suffix}`, credentials: { apiUrl: "https://codepay.example.test/creat_order/", secret: `token-${suffix}` }, enabled: true
  } });
  const channelData = await channel.json();
  assert(channel.status === 201, `创建码支付渠道失败: ${JSON.stringify(channelData)}`);
  channelId = channelData.channel.id;
  const register = await request(base, "/api/user-auth/register", { method: "POST", body: { siteId: "site_root_agent", email, displayName: "码支付测试用户", password: "codepay-test-password" } });
  assert(register.status === 201, "码支付测试用户注册失败");
  const userCookie = register.headers.get("set-cookie").split(";")[0];
  userId = db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
  const packagesResponse = await request(base, "/api/account/packages", { headers: { Cookie: userCookie } });
  const packages = await packagesResponse.json();
  assert(packages.paymentMethods.some((item) => item.provider === "CODEPAY"), "用户端未返回已启用的码支付方式");
  const orderResponse = await request(base, "/api/account/package-orders", { method: "POST", headers: { Cookie: userCookie }, body: { packageId: packages.packages[0].id, provider: "CODEPAY" } });
  const order = (await orderResponse.json()).order;
  assert(orderResponse.status === 201 && order.status === "PENDING", "码支付订单创建失败");
  const checkoutResponse = await request(base, `/api/account/package-orders/${order.id}/checkout?paymentType=wxpay`, { headers: { Cookie: userCookie } });
  const checkout = await checkoutResponse.json();
  const checkoutUrl = new URL(checkout.paymentUrl);
  assert(checkoutResponse.status === 200 && checkoutUrl.searchParams.get("pay_id") === order.id && checkoutUrl.searchParams.get("type") === "3" && checkoutUrl.searchParams.get("sign"), "码支付收银台地址或签名无效");
  const callbackPayload = { pay_id: order.id, money: Number(order.amount).toFixed(2), price: Number(order.amount).toFixed(2), param: "", pay_no: `pay-${suffix}`, type: "3" };
  const callbackUrl = new URL(`${base}/api/payment/callback/codepay`);
  for (const [key, value] of Object.entries({ ...callbackPayload, sign: callbackSign(callbackPayload, `token-${suffix}`) })) callbackUrl.searchParams.set(key, value);
  const invalid = new URL(callbackUrl);
  invalid.searchParams.set("sign", "forged");
  const invalidResponse = await fetch(invalid);
  assert(invalidResponse.status === 403 && await invalidResponse.text() === "fail", "伪造码支付回调没有被拒绝");
  const callback = await fetch(`${base}/api/payment/callback/codepay`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: callbackUrl.searchParams.toString() });
  assert(callback.status === 200 && await callback.text() === "success", "合法码支付回调未成功");
  const repeated = await fetch(callbackUrl);
  assert(repeated.status === 200 && await repeated.text() === "success", "重复码支付回调没有被幂等处理");
  const after = await request(base, "/api/account/packages", { headers: { Cookie: userCookie } });
  const afterData = await after.json();
  assert(afterData.orders.some((item) => item.id === order.id && item.status === "PAID"), "回调后码支付订单没有到账");
  console.log("码支付回归通过：下单、收银台签名、伪造回调拒绝、自动到账、重复回调幂等均正常");
}

main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; }).finally(() => {
  if (channelId) { try { db.prepare("DELETE FROM payment_channels WHERE id = ?").run(channelId); } catch {} }
  if (userId) { try { db.prepare("DELETE FROM users WHERE id = ?").run(userId); } catch {} }
  db.close();
  if (core) core.kill();
});
