const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const db = new DatabaseSync(path.join(root, "data", "vibeport.db"));
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
const port = 4890 + crypto.randomInt(0, 90);
const email = `notice-${suffix}@example.test`;
let core;
let userId;
let announcementId;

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
    const timer = setTimeout(() => reject(new Error("公告测试核心服务启动超时")), 8000);
    core.stdout.on("data", (chunk) => { if (String(chunk).includes(`http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(); } });
    core.stderr.on("data", (chunk) => process.stderr.write(chunk));
    core.on("error", reject);
  });
}

async function main() {
  await startCore();
  const base = `http://127.0.0.1:${port}`;
  const login = await request(base, "/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
  assert(login.response.status === 200, "终极管理员登录失败");
  const adminCookie = login.response.headers.get("set-cookie").split(";")[0];
  const created = await request(base, "/api/announcements", { method: "POST", headers: { Cookie: adminCookie }, body: { siteId: "site_root_agent", title: `管理员公告 ${suffix}`, content: "这是一条只给管理员后台看的通知。", scope: "DESCENDANTS", enabled: true } });
  assert(created.response.status === 200, `公告发布失败: ${JSON.stringify(created.data)}`);
  announcementId = created.data.announcement.id;
  const rootList = await request(base, "/api/admin/announcements?siteId=site_root_agent", { headers: { Cookie: adminCookie } });
  assert(rootList.response.status === 200 && rootList.data.announcements.some((item) => item.id === announcementId), "终极管理员看不到公告");
  const stationLogin = await request(base, "/api/auth/login", { method: "POST", body: { username: "stationadmin", password: "vibeport-stationadmin" } });
  assert(stationLogin.response.status === 200, "分站管理员登录失败");
  const stationCookie = stationLogin.response.headers.get("set-cookie").split(";")[0];
  const stationList = await request(base, "/api/admin/announcements?siteId=site_alpha", { headers: { Cookie: stationCookie } });
  assert(stationList.response.status === 200 && stationList.data.announcements.some((item) => item.id === announcementId), "下级管理员后台看不到上级下发公告");
  const register = await request(base, "/api/user-auth/register", { method: "POST", body: { siteId: "site_alpha", email, displayName: "公告测试客户", password: "announcement-test-password" } });
  assert(register.response.status === 201, "公告测试客户注册失败");
  const summary = await request(base, "/api/account/summary", { headers: { Cookie: register.response.headers.get("set-cookie").split(";")[0] } });
  assert(summary.response.status === 200 && !Object.hasOwn(summary.data.account, "announcements"), "管理员公告不应泄露给普通客户");
  console.log("公告回归通过：上级下发、下级管理员可见、普通客户不可见均正常");
}

main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; }).finally(() => {
  if (announcementId) { try { db.prepare("DELETE FROM announcements WHERE id = ?").run(announcementId); } catch {} }
  if (userId) { try { db.prepare("DELETE FROM users WHERE id = ?").run(userId); } catch {} }
  try { db.prepare("DELETE FROM users WHERE email = ?").run(email); } catch {}
  db.close();
  if (core) core.kill();
});
