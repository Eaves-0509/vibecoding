const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");

const baseUrl = process.env.VIBE_TEST_CORE_URL || "http://127.0.0.1:4178";
const siteId = "site_alpha";
const stamp = Date.now();
const users = [
  { email: `portal-a-${stamp}@example.test`, name: "账户测试甲", password: "Portal-Test-Password-A", nextPassword: "Portal-New-Password-A" },
  { email: `portal-b-${stamp}@example.test`, name: "账户测试乙", password: "Portal-Test-Password-B" }
];
const checks = [];

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
  checks.push(message);
}

async function request(pathname, { method = "GET", body, cookie = "", allowError = false } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok && !allowError) throw new Error(`${method} ${pathname}：${data.error || response.status}`);
  return { response, data };
}

function cookieFrom(response) {
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

function openDb() {
  const db = new DatabaseSync(path.join(__dirname, "..", "data", "vibeport.db"));
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

function addUsage(email, suffix) {
  const db = openDb();
  const user = db.prepare("SELECT id FROM users WHERE site_id = ? AND email = ?").get(siteId, email);
  const model = db.prepare("SELECT id FROM model_catalog WHERE enabled = 1 ORDER BY id LIMIT 1").get();
  const recordId = `usage_portal_${suffix}_${crypto.randomUUID().slice(0, 8)}`;
  db.prepare("INSERT INTO usage_records (id, site_id, user_id, model_id, input_tokens, output_tokens, user_charge_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(recordId, siteId, user.id, model.id, suffix === "a" ? 111 : 222, suffix === "a" ? 11 : 22, suffix === "a" ? 17 : 29, new Date().toISOString());
  db.close();
  return recordId;
}

function cleanup() {
  const db = openDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const userInfo of users) {
      const user = db.prepare("SELECT id FROM users WHERE site_id = ? AND email = ?").get(siteId, userInfo.email);
      if (!user) continue;
      db.prepare("DELETE FROM usage_records WHERE user_id = ?").run(user.id);
      db.prepare("DELETE FROM ledger_entries WHERE user_id = ?").run(user.id);
      db.prepare("DELETE FROM payment_orders WHERE target_user_id = ?").run(user.id);
      db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally { db.close(); }
}

async function register(user) {
  const result = await request("/api/user-auth/register", { method: "POST", body: { siteId, email: user.email, displayName: user.name, password: user.password } });
  return cookieFrom(result.response);
}

async function main() {
  try {
    const unauthorizedUsage = await request("/api/account/usage", { allowError: true });
    const unauthorizedProfile = await request("/api/account/profile", { method: "POST", body: { displayName: "未授权" }, allowError: true });
    assert(unauthorizedUsage.response.status === 401 && unauthorizedProfile.response.status === 401, "用量和资料接口均要求用户登录");

    const cookieA = await register(users[0]);
    const cookieB = await register(users[1]);
    assert(Boolean(cookieA && cookieB && cookieA !== cookieB), "两个普通用户拥有相互独立的会话");

    const emptyUsage = (await request("/api/account/usage", { cookie: cookieA })).data;
    assert(emptyUsage.totals.calls === 0 && emptyUsage.records.length === 0, "新用户数据看板使用真实空状态");

    const recordA = addUsage(users[0].email, "a");
    const recordB = addUsage(users[1].email, "b");
    const usageA = (await request("/api/account/usage", { cookie: cookieA })).data;
    const usageB = (await request("/api/account/usage", { cookie: cookieB })).data;
    assert(usageA.totals.calls === 1 && usageA.records[0].id === recordA, "用户甲只能读取自己的统计和日志");
    assert(!usageA.records.some((item) => item.id === recordB), "用户甲无法读取用户乙的调用记录");
    assert(usageB.totals.calls === 1 && usageB.records[0].id === recordB, "用户乙只能读取自己的统计和日志");
    assert(!usageB.records.some((item) => item.id === recordA), "用户乙无法读取用户甲的调用记录");

    const renamed = (await request("/api/account/profile", { method: "POST", cookie: cookieA, body: { displayName: "已修改昵称" } })).data.account;
    assert(renamed.displayName === "已修改昵称", "个人资料页可以修改昵称");

    const wrongPassword = await request("/api/account/profile", { method: "POST", cookie: cookieA, body: { displayName: "不应保存", currentPassword: "Wrong-Password", newPassword: users[0].nextPassword }, allowError: true });
    assert(!wrongPassword.response.ok, "修改密码时会拦截错误的当前密码");
    const unchanged = (await request("/api/account/summary", { cookie: cookieA })).data.account;
    assert(unchanged.displayName === "已修改昵称", "改密失败时不会部分保存资料");

    await request("/api/account/profile", { method: "POST", cookie: cookieA, body: { displayName: "安全账户", currentPassword: users[0].password, newPassword: users[0].nextPassword } });
    const oldLogin = await request("/api/user-auth/login", { method: "POST", body: { siteId, email: users[0].email, password: users[0].password }, allowError: true });
    const newLogin = await request("/api/user-auth/login", { method: "POST", body: { siteId, email: users[0].email, password: users[0].nextPassword } });
    assert(oldLogin.response.status === 401, "改密后旧密码立即失效");
    assert(newLogin.response.ok && newLogin.data.account.displayName === "安全账户", "新密码可以重新登录且资料保持一致");

    const packages = await request("/api/account/packages", { cookie: cookieA });
    assert(packages.response.ok && packages.data.packages.length > 0, "工作区充值弹窗仍能读取真实套餐");

    console.log(JSON.stringify({ ok: true, checks: checks.length, details: checks }, null, 2));
  } finally { cleanup(); }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
