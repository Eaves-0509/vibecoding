const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const dbPath = path.join(root, "data", "vibeport.db");
const db = new DatabaseSync(dbPath);
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const port = 4810 + crypto.randomInt(0, 120);
const base = `http://127.0.0.1:${port}`;
const childSlug = `marketing-${suffix}`;
const childEmail = `marketing-user-${suffix}@example.test`;
const inviteeEmail = `marketing-invitee-${suffix}@example.test`;
let core;
let childSiteId = "";
let originalActivities = [];
let checks = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  checks += 1;
}

function cookieFrom(response) {
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

async function request(pathname, { method = "GET", body, cookie = "" } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { response, data: await response.json().catch(() => ({})) };
}

function startCore() {
  core = spawn(process.execPath, ["server.js", String(port)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("marketing activity test server startup timed out")), 8000);
    core.stdout.on("data", (chunk) => {
      if (String(chunk).includes(`http://127.0.0.1:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    core.stderr.on("data", (chunk) => process.stderr.write(chunk));
    core.on("error", reject);
  });
}

async function main() {
  try {
    const adminPage = fs.readFileSync(path.join(root, "app", "admin", "page.js"), "utf8");
    assert(adminPage.includes("营销活动"), "the admin page should expose a marketing activities navigation entry");
    for (const label of ["注册试用", "每日签到", "首充赠送", "邀请注册"]) {
      assert(adminPage.includes(label), `the admin page should render the ${label} activity template`);
    }
    assert(adminPage.includes("上级已关闭"), "the admin page should explain when a parent site has disabled an activity");
    assert(adminPage.includes("保存活动") && adminPage.includes("/marketing-activities"), "the admin page should provide an independent marketing activity save entry");
    assert(!adminPage.includes("enabled: form.blockedByParent ? false : Boolean(form.enabled)"), "saving a parent-blocked activity must preserve its local enabled setting for when the parent restores access");
    assert(!adminPage.includes('action="/api/auth/login"'), "the admin login form must not fall back to a non-JSON native POST");
    const accountPage = fs.readFileSync(path.join(root, "app", "(portal)", "account", "page.js"), "utf8");
    const loginPage = fs.readFileSync(path.join(root, "app", "(portal)", "login", "page.js"), "utf8");
    assert(accountPage.includes("/api/account/marketing-activities"), "the account page should load public marketing activities");
    assert(accountPage.includes("referral.code") && accountPage.includes("completedCount"), "the account page should show the private referral code and progress");
    assert(accountPage.includes("navigator.clipboard"), "the account page should provide a browser-only copy action for referral codes");
    assert(loginPage.includes("referralCode"), "the registration form should preserve a referral code from the invite link");

    try { originalActivities = db.prepare("SELECT * FROM marketing_activities WHERE site_id = 'site_root_agent'").all(); } catch {}
    await startCore();

    const adminLogin = await request("/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
    const adminCookie = cookieFrom(adminLogin.response);
    assert(adminLogin.response.status === 200 && adminCookie, "ultimate admin login should issue a session cookie");

    const initial = await request("/api/sites/site_root_agent/marketing-activities", { cookie: adminCookie });
    assert(initial.response.status === 200, "an administrator should read the root marketing activity templates");
    assert(Array.isArray(initial.data.activities) && initial.data.activities.length === 4, "the root site should expose exactly four activity templates");
    assert(initial.data.activities.map((item) => item.type).sort().join(",") === "DAILY_CHECKIN,FIRST_TOPUP,REFERRAL,REGISTER_TRIAL", "the four fixed activity types should be returned");

    const invalidType = await request("/api/sites/site_root_agent/marketing-activities", {
      method: "POST", cookie: adminCookie, body: { type: "LUCKY_DRAW", enabled: true, config: {} }
    });
    assert(invalidType.response.status === 400, "unknown activity types should be rejected");

    const invalidAmount = await request("/api/sites/site_root_agent/marketing-activities", {
      method: "POST", cookie: adminCookie, body: { type: "FIRST_TOPUP", enabled: true, config: { bonusCredit: -1, expiresDays: 7 } }
    });
    assert(invalidAmount.response.status === 400, "negative activity rewards should be rejected");

    const invalidWindow = await request("/api/sites/site_root_agent/marketing-activities", {
      method: "POST", cookie: adminCookie, body: { type: "FIRST_TOPUP", enabled: true, startsAt: "2026-12-02T00:00:00.000Z", endsAt: "2026-12-01T00:00:00.000Z", config: { bonusCredit: 5, expiresDays: 7 } }
    });
    assert(invalidWindow.response.status === 400, "an activity end time before its start time should be rejected");

    const rootTrial = await request("/api/sites/site_root_agent/marketing-activities", {
      method: "POST", cookie: adminCookie, body: { type: "REGISTER_TRIAL", enabled: true, title: "Root trial", description: "root rule", config: { credit: 4, expiresHours: 24 } }
    });
    assert(rootTrial.response.status === 200 && rootTrial.data.activity.config.credit === 4, "root registration trial configuration should be saved");

    const child = await request("/api/sites", {
      method: "POST", cookie: adminCookie,
      body: { parentSiteId: "site_root_agent", nodeType: "STATION", slug: childSlug, displayName: "Marketing test station", ownerName: "Marketing owner", ownerEmail: `owner-${suffix}@example.test` }
    });
    assert(child.response.status === 201, "a child station should be created for inheritance verification");
    childSiteId = child.data.site.id;

    const childTrial = await request(`/api/sites/${childSiteId}/marketing-activities`, {
      method: "POST", cookie: adminCookie, body: { type: "REGISTER_TRIAL", enabled: true, title: "Child trial", description: "child rule", config: { credit: 8, expiresHours: 12 } }
    });
    assert(childTrial.response.status === 200 && childTrial.data.activity.config.credit === 8, "a child station should save an independent rule");

    const firstTopup = await request(`/api/sites/${childSiteId}/marketing-activities`, {
      method: "POST", cookie: adminCookie, body: { type: "FIRST_TOPUP", enabled: true, title: "First purchase", description: "first purchase bonus", config: { bonusCredit: 6, expiresDays: 30, minimumOrderAmount: 0 } }
    });
    assert(firstTopup.response.status === 200, "a child station should configure the first top-up reward");
    const referral = await request(`/api/sites/${childSiteId}/marketing-activities`, {
      method: "POST", cookie: adminCookie, body: { type: "REFERRAL", enabled: true, title: "Referral", description: "referral bonus", config: { inviterCredit: 3, newUserCredit: 2, expiresDays: 30 } }
    });
    assert(referral.response.status === 200, "a child station should configure the referral reward");

    const rootDisabled = await request("/api/sites/site_root_agent/marketing-activities", {
      method: "POST", cookie: adminCookie, body: { type: "REGISTER_TRIAL", enabled: false, title: "Root trial", description: "root rule", config: { credit: 4, expiresHours: 24 } }
    });
    assert(rootDisabled.response.status === 200, "the parent activity should be disabled");

    const childBlocked = await request(`/api/sites/${childSiteId}/marketing-activities`, { cookie: adminCookie });
    const blockedTrial = childBlocked.data.activities?.find((item) => item.type === "REGISTER_TRIAL");
    assert(blockedTrial?.blockedByParent === true && blockedTrial.effective === false, "a parent shutdown should override the child rule");

    const rootRestored = await request("/api/sites/site_root_agent/marketing-activities", {
      method: "POST", cookie: adminCookie, body: { type: "REGISTER_TRIAL", enabled: true, title: "Root trial", description: "root rule", config: { credit: 4, expiresHours: 24 } }
    });
    assert(rootRestored.response.status === 200, "the parent activity should be restored");
    const childRestored = await request(`/api/sites/${childSiteId}/marketing-activities`, { cookie: adminCookie });
    const restoredTrial = childRestored.data.activities?.find((item) => item.type === "REGISTER_TRIAL");
    assert(restoredTrial?.blockedByParent === false && restoredTrial?.effective === true && restoredTrial?.config?.credit === 8, "restoring the parent should reactivate the preserved child rule");

    const stationLogin = await request("/api/auth/login", { method: "POST", body: { username: "stationadmin", password: "vibeport-stationadmin" } });
    const stationCookie = cookieFrom(stationLogin.response);
    const forbidden = await request("/api/sites/site_root_agent/marketing-activities", { cookie: stationCookie });
    assert(forbidden.response.status === 403, "a station administrator must not inspect parent marketing rules");

    const registration = await request("/api/user-auth/register", {
      method: "POST", body: { siteId: childSiteId, email: childEmail, displayName: "Marketing user", password: "marketing-test-password" }
    });
    const userCookie = cookieFrom(registration.response);
    assert(registration.response.status === 201 && userCookie, `a child user should register for the public activity endpoint: ${JSON.stringify(registration.data)}`);
    assert(Number(registration.data.account.giftBalance) === 8, "registration should use the configured registration activity reward");
    const publicActivities = await request("/api/account/marketing-activities", { cookie: userCookie });
    assert(publicActivities.response.status === 200 && Array.isArray(publicActivities.data.activities), "a user should read only their current site's public activities");
    assert(!JSON.stringify(publicActivities.data).includes("parentSite") && !JSON.stringify(publicActivities.data).includes("cost"), "public activity responses must not expose parent configuration or cost data");

    const catalog = await request("/api/account/packages", { cookie: userCookie });
    const packageToBuy = catalog.data.packages?.[0];
    assert(catalog.response.status === 200 && packageToBuy, "the test user should have an available package for the first top-up reward");
    const firstOrder = await request("/api/account/package-orders", { method: "POST", cookie: userCookie, body: { packageId: packageToBuy.id, provider: "MANUAL" } });
    assert(firstOrder.response.status === 201, "the first package order should be created");
    const confirmed = await request(`/api/payment-orders/${firstOrder.data.order.id}/confirm`, { method: "POST", cookie: adminCookie, body: {} });
    assert(confirmed.response.status === 200, "the first package order should be confirmed");
    const afterFirstTopup = await request("/api/account/summary", { cookie: userCookie });
    assert(Number(afterFirstTopup.data.account.giftBalance) >= 14, "the first paid package should add the configured first top-up bonus exactly once");
    const repeatedConfirmation = await request(`/api/payment-orders/${firstOrder.data.order.id}/confirm`, { method: "POST", cookie: adminCookie, body: {} });
    const afterRepeatedConfirmation = await request("/api/account/summary", { cookie: userCookie });
    assert(repeatedConfirmation.data.repeated === true && Number(afterRepeatedConfirmation.data.account.giftBalance) === Number(afterFirstTopup.data.account.giftBalance), "repeating a paid order confirmation must not repeat the first top-up bonus");

    const ownerSummary = await request("/api/account/summary", { cookie: userCookie });
    const referralCode = ownerSummary.data.account.referral?.code;
    assert(typeof referralCode === "string" && referralCode.length >= 8, "a user should receive a private referral code");
    const inviteeRegistration = await request("/api/user-auth/register", {
      method: "POST", body: { siteId: childSiteId, email: inviteeEmail, displayName: "Marketing invitee", password: "marketing-invitee-password", referralCode }
    });
    assert(inviteeRegistration.response.status === 201 && Number(inviteeRegistration.data.account.giftBalance) === 10, "an invited user should receive registration and referral rewards");
    const inviterAfterReferral = await request("/api/account/summary", { cookie: userCookie });
    assert(Number(inviterAfterReferral.data.account.giftBalance) === Number(afterFirstTopup.data.account.giftBalance) + 3, "the inviter should receive the configured referral reward once");
    const selfReferral = await request("/api/user-auth/register", {
      method: "POST", body: { siteId: childSiteId, email: `marketing-self-${suffix}@example.test`, displayName: "Self referral", password: "marketing-self-password", referralCode }
    });
    assert(selfReferral.response.status === 201, "a different new user may use the referral code exactly once");

    console.log(`Marketing activity configuration test passed: ${checks} checks`);
  } finally {
    if (childSiteId) {
      try { db.prepare("DELETE FROM marketing_activities WHERE site_id = ?").run(childSiteId); } catch {}
      try { db.prepare("DELETE FROM sites WHERE id = ?").run(childSiteId); } catch {}
    }
    try {
      const user = db.prepare("SELECT id FROM users WHERE email = ?").get(childEmail);
      if (user) db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
    } catch {}
    try {
      db.prepare("DELETE FROM marketing_activities WHERE site_id = 'site_root_agent'").run();
      for (const activity of originalActivities) {
        db.prepare("INSERT INTO marketing_activities (id, site_id, activity_type, enabled, title, description, config_json, starts_at, ends_at, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(activity.id, activity.site_id, activity.activity_type, activity.enabled, activity.title, activity.description, activity.config_json, activity.starts_at, activity.ends_at, activity.sort_order, activity.created_at, activity.updated_at);
      }
    } catch {}
    db.close();
    if (core) core.kill();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
