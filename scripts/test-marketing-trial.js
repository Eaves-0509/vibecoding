const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const db = new DatabaseSync(path.join(root, "data", "vibeport.db"));
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
const port = 4790 + crypto.randomInt(0, 100);
const emails = [`trial-root-${suffix}@example.test`, `trial-blocked-${suffix}@example.test`, `trial-child-${suffix}@example.test`];
let core;
let childSiteId;
let originalTrial;

function assert(condition, message) { if (!condition) throw new Error(message); }

async function request(base, pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}

function startCore() {
  core = spawn(process.execPath, ["server.js", String(port)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("营销试用测试核心服务启动超时")), 8000);
    core.stdout.on("data", (chunk) => { if (String(chunk).includes(`http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(); } });
    core.stderr.on("data", (chunk) => process.stderr.write(chunk));
    core.on("error", reject);
  });
}

async function register(base, siteId, email) {
  const result = await request(base, "/api/user-auth/register", { method: "POST", body: { siteId, email, displayName: "营销试用用户", password: "marketing-trial-password" } });
  assert(result.response.status === 201, `注册失败: ${JSON.stringify(result.data)}`);
  return result.data.account;
}

async function main() {
  originalTrial = db.prepare("SELECT trial_enabled, trial_credit_cents, trial_expires_hours FROM sites WHERE id = 'site_root_agent'").get();
  await startCore();
  const base = `http://127.0.0.1:${port}`;
  const login = await request(base, "/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
  assert(login.response.status === 200, "管理员登录失败");
  const cookie = login.response.headers.get("set-cookie").split(";")[0];
  const rootTrial = await request(base, "/api/sites/site_root_agent/trial", { method: "POST", headers: { Cookie: cookie }, body: { enabled: true, credit: 4.56, expiresHours: 36 } });
  assert(rootTrial.response.status === 200 && rootTrial.data.site.trial_credit === 4.56 && rootTrial.data.site.trial_expires_hours === 36, "试用规则保存失败");
  const rootAccount = await register(base, "site_root_agent", emails[0]);
  assert(rootAccount.giftBalance === 4.56 && rootAccount.trial.enabled && rootAccount.trial.expiresHours === 36, "根站注册没有获得正确的试用额度");
  const rootUser = db.prepare("SELECT id FROM users WHERE email = ?").get(emails[0]);
  const rootGrant = db.prepare("SELECT * FROM bonus_grants WHERE user_id = ? AND source_type = 'REGISTRATION_TRIAL'").get(rootUser.id);
  assert(rootGrant && rootGrant.original_cents === 456 && new Date(rootGrant.expires_at).getTime() > Date.now() + 30 * 60 * 1000, "试用额度记录或有效期错误");
  const site = await request(base, "/api/sites", { method: "POST", headers: { Cookie: cookie }, body: { parentSiteId: "site_root_agent", nodeType: "STATION", slug: `trial-${suffix}`, displayName: "试用测试分站", ownerName: "测试站长", ownerEmail: `owner-${suffix}@example.test` } });
  assert(site.response.status === 201, `创建试用测试分站失败: ${JSON.stringify(site.data)}`);
  childSiteId = site.data.site.id;
  const childTrial = await request(base, `/api/sites/${childSiteId}/trial`, { method: "POST", headers: { Cookie: cookie }, body: { enabled: true, credit: 8, expiresHours: 12 } });
  assert(childTrial.response.status === 200, "分站试用规则保存失败");
  await request(base, "/api/sites/site_root_agent/trial", { method: "POST", headers: { Cookie: cookie }, body: { enabled: false, credit: 4.56, expiresHours: 36 } });
  const blocked = await register(base, childSiteId, emails[1]);
  assert(blocked.giftBalance === 0, "上级关闭试用后，下级站点仍发放了试用额度");
  await request(base, "/api/sites/site_root_agent/trial", { method: "POST", headers: { Cookie: cookie }, body: { enabled: true, credit: 4.56, expiresHours: 36 } });
  const childAccount = await register(base, childSiteId, emails[2]);
  assert(childAccount.giftBalance === 8, "上级恢复试用后，分站没有按自己的规则发放试用额度");
  console.log("营销试用回归通过：配置保存、注册赠送、有效期、上级全局关闭与恢复均正常");
}

main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; }).finally(() => {
  if (childSiteId) { try { db.prepare("DELETE FROM sites WHERE id = ?").run(childSiteId); } catch {} }
  for (const email of emails) { try { db.prepare("DELETE FROM users WHERE email = ?").run(email); } catch {} }
  if (originalTrial) { try { db.prepare("UPDATE sites SET trial_enabled = ?, trial_credit_cents = ?, trial_expires_hours = ? WHERE id = 'site_root_agent'").run(originalTrial.trial_enabled, originalTrial.trial_credit_cents, originalTrial.trial_expires_hours); } catch {} }
  db.close();
  if (core) core.kill();
});
