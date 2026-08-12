const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const baseUrl = process.env.VIBE_TEST_CORE_URL || "http://127.0.0.1:4178";
const adminPassword = process.env.VIBE_TEST_ADMIN_PASSWORD || "vibeport-admin";
const siteId = "site_alpha";
const email = `vip-package-test-${Date.now()}@example.test`;
const password = "Vibeport-Test-Password-2026";
const checks = [];
let userCookie = "";
let adminCookie = "";
let originalCreditPackage = null;

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
  checks.push(message);
}

function cookieFrom(response) {
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

async function request(pathname, { method = "GET", body, cookie = "", allowError = false } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && !allowError) throw new Error(`${method} ${pathname}：${data.error || response.status}`);
  return { response, data };
}

function packagePayload(item, overrides = {}) {
  return {
    id: item.id,
    siteId: item.siteId,
    packageType: item.packageType,
    name: item.name,
    description: item.description,
    price: Number(item.price),
    vipPrice: item.vipPrice === null ? null : Number(item.vipPrice),
    credit: Number(item.credit),
    durationDays: item.durationDays,
    enabled: item.enabled,
    sortOrder: item.sortOrder,
    ...overrides
  };
}

async function restorePackage() {
  if (!adminCookie || !originalCreditPackage) return;
  await request("/api/recharge-packages", {
    method: "POST",
    cookie: adminCookie,
    body: packagePayload(originalCreditPackage)
  });
}

function cleanupUser() {
  const db = new DatabaseSync(path.join(__dirname, "..", "data", "vibeport.db"));
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  const user = db.prepare("SELECT id FROM users WHERE site_id = ? AND email = ?").get(siteId, email);
  if (!user) {
    db.close();
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE redeem_codes SET redeemed_by_user_id = NULL, redeemed_at = NULL WHERE redeemed_by_user_id = ?").run(user.id);
    db.prepare("DELETE FROM usage_records WHERE user_id = ?").run(user.id);
    db.prepare("DELETE FROM ledger_entries WHERE user_id = ?").run(user.id);
    db.prepare("DELETE FROM payment_orders WHERE target_user_id = ?").run(user.id);
    db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

async function main() {
  try {
    const adminLogin = await request("/api/auth/login", { method: "POST", body: { username: "admin", password: adminPassword } });
    adminCookie = cookieFrom(adminLogin.response);
    assert(Boolean(adminCookie), "管理员登录会签发安全会话 Cookie");

    const registration = await request("/api/user-auth/register", {
      method: "POST",
      body: { siteId, email, displayName: "套餐测试用户", password }
    });
    userCookie = cookieFrom(registration.response);
    assert(Boolean(userCookie), "临时用户注册后获得独立会话");
    assert(!registration.data.account.vip.active, "新用户默认不是 VIP");

    const initialCatalog = (await request("/api/account/packages", { cookie: userCookie })).data;
    const vipPackage = initialCatalog.packages.find((item) => item.packageType === "VIP");
    const creditPackage = initialCatalog.packages.find((item) => item.packageType === "CREDITS" && Number(item.vipPrice) < Number(item.price));
    assert(Boolean(vipPackage && creditPackage), "用户端能读取 VIP 套餐和带会员价的额度包");
    assert(Number(creditPackage.currentPrice) === Number(creditPackage.price), "普通用户购买额度包使用普通价");
    originalCreditPackage = { ...creditPackage };

    const ordinaryOrder = (await request("/api/account/package-orders", {
      method: "POST", cookie: userCookie, body: { packageId: creditPackage.id, provider: "MANUAL" }
    })).data.order;
    assert(Number(ordinaryOrder.amount) === Number(creditPackage.price), "普通用户订单锁定普通售价");

    const firstVipOrder = (await request("/api/account/package-orders", {
      method: "POST", cookie: userCookie, body: { packageId: vipPackage.id, provider: "MANUAL" }
    })).data.order;
    await request(`/api/payment-orders/${firstVipOrder.id}/confirm`, { method: "POST", cookie: adminCookie, body: {} });

    const firstVipSummary = (await request("/api/account/summary", { cookie: userCookie })).data.account;
    const firstExpiry = new Date(firstVipSummary.vip.expiresAt).getTime();
    assert(firstVipSummary.vip.active && firstVipSummary.role === "VIP", "VIP 订单确认后会员立即生效");
    assert(Number(firstVipSummary.giftBalance) === Number(vipPackage.credit), "VIP 包含额度进入独立赠送余额");

    const vipCatalog = (await request("/api/account/packages", { cookie: userCookie })).data;
    const vipCreditPackage = vipCatalog.packages.find((item) => item.id === creditPackage.id);
    assert(Number(vipCreditPackage.currentPrice) === Number(creditPackage.vipPrice), "VIP 有效期内自动使用专享价");

    const vipCreditOrder = (await request("/api/account/package-orders", {
      method: "POST", cookie: userCookie, body: { packageId: creditPackage.id, provider: "MANUAL" }
    })).data.order;
    assert(Number(vipCreditOrder.amount) === Number(creditPackage.vipPrice), "VIP 额度包订单锁定专享售价");

    const editedPrice = Number(creditPackage.price) + 10;
    const editedVipPrice = Number(creditPackage.vipPrice) + 5;
    await request("/api/recharge-packages", {
      method: "POST",
      cookie: adminCookie,
      body: packagePayload(originalCreditPackage, { price: editedPrice, vipPrice: editedVipPrice })
    });
    const lockedOrders = (await request("/api/account/packages", { cookie: userCookie })).data.orders;
    assert(Number(lockedOrders.find((order) => order.id === vipCreditOrder.id).amount) === Number(creditPackage.vipPrice), "修改套餐价格不会改写旧订单金额");

    await request(`/api/payment-orders/${vipCreditOrder.id}/confirm`, { method: "POST", cookie: adminCookie, body: {} });
    const cashAfterPack = (await request("/api/account/summary", { cookie: userCookie })).data.account;
    assert(Number(cashAfterPack.cashBalance) === Number(creditPackage.credit), "额度包确认后作为永久现金额度到账");

    const renewalOrder = (await request("/api/account/package-orders", {
      method: "POST", cookie: userCookie, body: { packageId: vipPackage.id, provider: "MANUAL" }
    })).data.order;
    await request(`/api/payment-orders/${renewalOrder.id}/confirm`, { method: "POST", cookie: adminCookie, body: {} });
    const renewalSummary = (await request("/api/account/summary", { cookie: userCookie })).data.account;
    const renewedExpiry = new Date(renewalSummary.vip.expiresAt).getTime();
    assert(renewedExpiry - firstExpiry === vipPackage.durationDays * 24 * 60 * 60 * 1000, "VIP 续费从原有效期顺延");
    assert(Number(renewalSummary.giftBalance) === Number(vipPackage.credit) * 2, "续费会延长旧赠送额度并发放新额度");

    const repeated = (await request(`/api/payment-orders/${renewalOrder.id}/confirm`, { method: "POST", cookie: adminCookie, body: {} })).data;
    const repeatedSummary = (await request("/api/account/summary", { cookie: userCookie })).data.account;
    assert(repeated.repeated === true, "重复确认已支付订单会返回幂等结果");
    assert(repeatedSummary.vip.expiresAt === renewalSummary.vip.expiresAt && Number(repeatedSummary.giftBalance) === Number(renewalSummary.giftBalance), "重复确认不会重复发放会员或额度");

    const managedUsers = (await request(`/api/sites/${siteId}/users`, { cookie: adminCookie })).data.users;
    assert(managedUsers.find((user) => user.email === email)?.vip_active === true, "客户管理按实际到期时间显示 VIP");

    await request("/api/recharge-packages", {
      method: "POST", cookie: adminCookie, body: packagePayload(originalCreditPackage, { enabled: false })
    });
    const unavailable = await request("/api/account/package-orders", {
      method: "POST", cookie: userCookie, body: { packageId: creditPackage.id, provider: "MANUAL" }, allowError: true
    });
    assert(!unavailable.response.ok, "套餐下架后不能创建新订单");

    console.log(JSON.stringify({ ok: true, checks: checks.length, details: checks }, null, 2));
  } finally {
    try { await restorePackage(); } finally { cleanupUser(); }
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
