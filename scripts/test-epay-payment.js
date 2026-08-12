const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const db = new DatabaseSync(path.join(root, "data", "vibeport.db"));
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
const port = 4490 + crypto.randomInt(0, 150);
const email = `epay-${suffix}@example.test`;
let core;
let userId;
let channelId;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sign(params, secret) {
  const query = Object.entries(params).filter(([key, value]) => key !== "sign" && key !== "sign_type" && value !== "" && value !== undefined && value !== null)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join("&");
  return crypto.createHash("md5").update(`${query}&key=${secret}`, "utf8").digest("hex");
}

async function request(base, pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  return response;
}

function startCore() {
  core = spawn(process.execPath, ["server.js", String(port)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("支付测试核心服务启动超时")), 8000);
    core.stdout.on("data", (chunk) => {
      if (String(chunk).includes(`http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(); }
    });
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
    provider: "EPAY", displayName: "回归易支付", merchantId: `merchant-${suffix}`, credentials: { apiUrl: "https://pay.example.test/submit.php", secret: `secret-${suffix}` }, enabled: true
  } });
  const channelData = await channel.json();
  assert(channel.status === 201, `创建易支付渠道失败: ${JSON.stringify(channelData)}`);
  channelId = channelData.channel.id;
  const register = await request(base, "/api/user-auth/register", { method: "POST", body: { siteId: "site_root_agent", email, displayName: "支付测试用户", password: "payment-test-password" } });
  assert(register.status === 201, "支付测试用户注册失败");
  const userCookie = register.headers.get("set-cookie").split(";")[0];
  userId = db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
  const packages = await request(base, "/api/account/packages", { headers: { Cookie: userCookie } });
  const packageData = await packages.json();
  assert(packages.status === 200 && packageData.paymentMethods.some((item) => item.provider === "EPAY"), "用户端未返回已启用的易支付方式");
  const orderResponse = await request(base, "/api/account/package-orders", { method: "POST", headers: { Cookie: userCookie }, body: { packageId: packageData.packages[0].id, provider: "EPAY" } });
  const orderData = await orderResponse.json();
  assert(orderResponse.status === 201 && orderData.order.status === "PENDING", "易支付套餐订单创建失败");
  const checkout = await request(base, `/api/account/package-orders/${orderData.order.id}/checkout?paymentType=alipay`, { headers: { Cookie: userCookie } });
  const checkoutData = await checkout.json();
  assert(checkout.status === 200 && checkoutData.paymentUrl, "未生成易支付收银台链接");
  const payUrl = new URL(checkoutData.paymentUrl);
  assert(payUrl.searchParams.get("out_trade_no") === orderData.order.id && payUrl.searchParams.get("sign"), "收银台链接缺少订单号或签名");
  const callbackPayload = { pid: `merchant-${suffix}`, out_trade_no: orderData.order.id, money: Number(orderData.order.amount).toFixed(2), trade_no: `trade-${suffix}`, trade_status: "TRADE_SUCCESS" };
  const callbackUrl = new URL(`${base}/api/payment/callback/epay`);
  for (const [key, value] of Object.entries({ ...callbackPayload, sign: sign(callbackPayload, `secret-${suffix}`), sign_type: "MD5" })) callbackUrl.searchParams.set(key, value);
  const invalidCallbackUrl = new URL(callbackUrl);
  invalidCallbackUrl.searchParams.set("sign", "invalid-signature");
  const invalidCallback = await fetch(invalidCallbackUrl);
  assert(invalidCallback.status === 403 && await invalidCallback.text() === "fail", "无效签名回调没有被拒绝");
  const callback = await fetch(`${base}/api/payment/callback/epay`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: callbackUrl.searchParams.toString() });
  assert(callback.status === 200 && await callback.text() === "success", "合法易支付回调未成功");
  const repeated = await fetch(callbackUrl);
  assert(repeated.status === 200 && await repeated.text() === "success", "重复易支付回调没有被幂等处理");
  const after = await request(base, "/api/account/packages", { headers: { Cookie: userCookie } });
  const afterData = await after.json();
  assert(afterData.orders.some((order) => order.id === orderData.order.id && order.status === "PAID"), "回调后订单没有变为已支付");
  console.log("易支付回归通过：下单、收银台签名、无效回调拒绝、自动到账、重复回调幂等均正常");
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}).finally(() => {
  if (channelId) { try { db.prepare("DELETE FROM payment_channels WHERE id = ?").run(channelId); } catch {} }
  if (userId) { try { db.prepare("DELETE FROM users WHERE id = ?").run(userId); } catch {} }
  db.close();
  if (core) core.kill();
});
