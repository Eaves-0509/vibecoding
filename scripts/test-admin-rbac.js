const { DatabaseSync } = require("node:sqlite");
const path = require("path");
const crypto = require("crypto");

const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4189";
const db = new DatabaseSync(path.join(__dirname, "..", "data", "vibeport.db"));
const fixtureSiteId = `site_rbac_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const fixtureOrderId = `ord_rbac_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
let fixtureChannelId = null;
let fixtureModelId = null;
let passed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  passed += 1;
}

async function request(pathname, { method = "GET", body, cookie } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function login(username, password) {
  const result = await request("/api/auth/login", { method: "POST", body: { username, password } });
  assert(result.response.status === 200, `${username} 登录失败：${result.data.error || result.response.status}`);
  return { cookie: result.response.headers.get("set-cookie").split(";")[0], user: result.data.user };
}

async function expectStatus(cookie, pathname, status, options = {}) {
  const result = await request(pathname, { ...options, cookie });
  assert(result.response.status === status, `${options.method || "GET"} ${pathname} 预期 ${status}，实际 ${result.response.status}：${result.data.error || ""}`);
  return result.data;
}

async function main() {
  const timestamp = new Date().toISOString();
  db.prepare("INSERT INTO sites (id, parent_site_id, root_site_id, hostname, display_name, node_type, status, service_balance_cents, service_reserved_cents, agent_slots_total, agent_slots_used, created_at, updated_at) VALUES (?, NULL, ?, ?, 'RBAC 外部根站', 'ROOT_AGENT', 'ACTIVE', 0, 0, 0, 0, ?, ?)")
    .run(fixtureSiteId, fixtureSiteId, `${fixtureSiteId}.example.test`, timestamp, timestamp);
  db.prepare("INSERT INTO payment_orders (id, order_type, target_site_id, amount_cents, credit_cents, provider, status, metadata_json, created_at) VALUES (?, 'SERVICE_TOPUP', ?, 100, 100, 'MANUAL', 'PENDING', '{}', ?)")
    .run(fixtureOrderId, fixtureSiteId, timestamp);

  const ultimate = await login("admin", "vibeport-admin");
  assert(ultimate.user.role === "ULTIMATE_ADMIN" && ultimate.user.scopeSiteId === null, "终极管理员身份信息错误");
  const ultimateSites = await expectStatus(ultimate.cookie, "/api/sites", 200);
  assert(ultimateSites.sites.some((site) => site.id === fixtureSiteId), "终极管理员应看到外部根站");

  const superAdmin = await login("superadmin", "vibeport-superadmin");
  assert(superAdmin.user.role === "SUPER_ADMIN" && superAdmin.user.scopeSiteId === "site_root_agent", "超级管理员作用域错误");
  const superSites = await expectStatus(superAdmin.cookie, "/api/sites", 200);
  assert(superSites.sites.some((site) => site.id === "site_root_agent") && superSites.sites.some((site) => site.id === "site_alpha"), "超级管理员看不到自己的根站和下级");
  assert(!superSites.sites.some((site) => site.id === fixtureSiteId), "超级管理员看到了作用域外根站");
  await expectStatus(superAdmin.cookie, `/api/dashboard?siteId=${fixtureSiteId}`, 403);
  await expectStatus(superAdmin.cookie, `/api/sites/${fixtureSiteId}/report`, 403);
  await expectStatus(superAdmin.cookie, `/api/sites/${fixtureSiteId}/users`, 403);
  await expectStatus(superAdmin.cookie, `/api/ai-channels?siteId=${fixtureSiteId}`, 403);
  await expectStatus(superAdmin.cookie, `/api/sites/${fixtureSiteId}/trial`, 403, { method: "POST", body: { enabled: false } });
  await expectStatus(superAdmin.cookie, "/api/sites", 403, { method: "POST", body: { parentSiteId: fixtureSiteId, slug: "blocked", displayName: "越权站点" } });
  await expectStatus(superAdmin.cookie, `/api/payment-orders/${fixtureOrderId}/confirm`, 403, { method: "POST", body: {} });
  await expectStatus(superAdmin.cookie, "/api/dashboard?siteId=site_root_agent", 200);
  const superReport = await expectStatus(superAdmin.cookie, "/api/sites/site_root_agent/report", 200);
  assert(superReport.report.site.id === "site_root_agent" && superReport.report.daily.length === 14, "超级管理员根站报表结构错误");
  assert(superReport.report.nodes.some((node) => node.id === "site_alpha"), "根站报表应包含旗下分站贡献");
  const channelResult = await expectStatus(superAdmin.cookie, "/api/ai-channels", 201, { method: "POST", body: {
    siteId: "site_root_agent", name: "RBAC 模型定价测试渠道", provider: "OPENAI_COMPATIBLE", baseUrl: "https://api.example.com/v1", apiKeys: ["test-rbac-key"],
    models: [{ displayName: "RBAC-Test-Model", upstreamModelId: "rbac-test-model", contextWindow: 128000, enabled: true }]
  }});
  fixtureChannelId = channelResult.channel.id;
  const mappedPrices = await expectStatus(superAdmin.cookie, "/api/sites/site_root_agent/model-prices", 200);
  const mappedPrice = mappedPrices.prices.find((price) => price.display_name === "RBAC-Test-Model");
  assert(Boolean(mappedPrice) && mappedPrice.channel_names.includes("RBAC 模型定价测试渠道"), "渠道模型应自动进入模型定价页");
  fixtureModelId = mappedPrice.model_id;
  assert(mappedPrice.retail_multiplier === 1.3 && mappedPrice.child_multiplier === 1.15 && mappedPrice.pricing_ready === false, "新渠道模型应使用默认双倍率并提示基础价待配置");
  db.prepare("UPDATE model_catalog SET official_input_cents_per_million = 100, official_output_cents_per_million = 400 WHERE id = ?").run(fixtureModelId);
  const savedPrice = await expectStatus(superAdmin.cookie, `/api/sites/site_root_agent/model-prices/${fixtureModelId}`, 200, { method: "POST", body: { retailMultiplier: 1.2, childMultiplier: 0.8 } });
  assert(savedPrice.price.retail_multiplier === 1.2 && savedPrice.price.child_multiplier === 0.8, "模型倍率保存结果错误");
  assert(savedPrice.price.retail_input === 1.2 && savedPrice.price.retail_output === 4.8 && savedPrice.price.child_input === 0.8 && savedPrice.price.child_output === 3.2, "根站价格应等于官方基础价乘以倍率");
  const stationPrices = await expectStatus(superAdmin.cookie, "/api/sites/site_alpha/model-prices", 200);
  const stationInheritedPrice = stationPrices.prices.find((price) => price.model_id === fixtureModelId);
  assert(stationInheritedPrice.base_source === "UPSTREAM" && stationInheritedPrice.base_input === 0.8 && stationInheritedPrice.base_output === 3.2, "下级站基础价应等于父站下级批发价");
  assert(stationInheritedPrice.retail_input === 1.04 && stationInheritedPrice.retail_output === 4.16, "父站倍率变化后应按下级自有倍率级联重算");
  await expectStatus(superAdmin.cookie, `/api/sites/site_root_agent/model-prices/${fixtureModelId}`, 400, { method: "POST", body: { retailMultiplier: 100.001, childMultiplier: 1 } });
  await expectStatus(superAdmin.cookie, `/api/sites/${fixtureSiteId}/model-prices/${fixtureModelId}`, 403, { method: "POST", body: { retailMultiplier: 1, childMultiplier: 1 } });

  const stationAdmin = await login("stationadmin", "vibeport-stationadmin");
  assert(stationAdmin.user.role === "ADMIN" && stationAdmin.user.scopeSiteId === "site_alpha", "分站管理员作用域错误");
  const stationSites = await expectStatus(stationAdmin.cookie, "/api/sites", 200);
  assert(stationSites.sites.length === 1 && stationSites.sites[0].id === "site_alpha", "分站管理员只能看到本站");
  await expectStatus(stationAdmin.cookie, "/api/dashboard?siteId=site_root_agent", 403);
  await expectStatus(stationAdmin.cookie, "/api/ai-channels?siteId=site_alpha", 403);
  await expectStatus(stationAdmin.cookie, "/api/sites", 403, { method: "POST", body: { parentSiteId: "site_alpha", slug: "blocked", displayName: "越权站点" } });
  const stationSavedPrice = await expectStatus(stationAdmin.cookie, `/api/sites/site_alpha/model-prices/${fixtureModelId}`, 200, { method: "POST", body: { retailMultiplier: 0.9, childMultiplier: 0.7 } });
  assert(stationSavedPrice.price.retail_input === 0.72 && stationSavedPrice.price.retail_output === 2.88, "分站管理员应能用本站双倍率自主定价");
  await expectStatus(stationAdmin.cookie, "/api/dashboard?siteId=site_alpha", 200);
  const stationReport = await expectStatus(stationAdmin.cookie, "/api/sites/site_alpha/report", 200);
  assert(stationReport.report.site.id === "site_alpha" && stationReport.report.scope.nodeCount === 1, "分站报表只能统计本站");

  await expectStatus(superAdmin.cookie, `/api/ai-channels/${fixtureChannelId}`, 200, { method: "DELETE" });
  const afterDeletePrices = await expectStatus(superAdmin.cookie, "/api/sites/site_root_agent/model-prices", 200);
  assert(!afterDeletePrices.prices.some((price) => price.model_id === fixtureModelId), "删除渠道后模型定价页不应继续展示孤立模型");

  console.log(`管理员 RBAC 测试通过：${passed} 项`);
}

main().finally(() => {
  try { db.prepare("DELETE FROM payment_orders WHERE id = ?").run(fixtureOrderId); } catch {}
  try { if (fixtureChannelId) db.prepare("DELETE FROM ai_channels WHERE id = ?").run(fixtureChannelId); } catch {}
  try { if (fixtureModelId) db.prepare("DELETE FROM model_prices WHERE model_id = ?").run(fixtureModelId); } catch {}
  try { if (fixtureModelId) db.prepare("DELETE FROM model_catalog WHERE id = ?").run(fixtureModelId); } catch {}
  try { db.prepare("DELETE FROM sites WHERE id = ?").run(fixtureSiteId); } catch {}
  db.close();
}).catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
