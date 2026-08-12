const { spawn } = require("child_process");

const port = 4198;
const baseUrl = `http://127.0.0.1:${port}`;
let checks = 0;
let child;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  checks += 1;
}

async function request(path, { method = "GET", body, cookie } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}

async function waitForHealth() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const result = await request("/api/health");
      if (result.response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("临时生产服务未在预期时间内启动");
}

async function main() {
  child = spawn(process.execPath, ["server.js", String(port)], {
    cwd: require("path").join(__dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "production",
      ADMIN_PASSWORD: "vibeport-admin",
      PAYMENT_CONFIG_KEY: "production-test-payment-config-key-12345",
      COMMERCIAL_KEY: "",
      COMMERCIAL_LICENSE_PUBLIC_KEY: "",
      SUPER_ADMIN_USERNAME: "",
      SUPER_ADMIN_PASSWORD: "",
      SUPER_ADMIN_SITE_ID: ""
    },
    stdio: "ignore",
    windowsHide: true
  });
  await waitForHealth();
  const login = await request("/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
  assert(login.response.status === 200, "临时生产服务应允许终极管理员登录");
  const cookie = login.response.headers.get("set-cookie").split(";")[0];
  const status = await request("/api/commercial-license", { cookie });
  assert(status.response.status === 200 && !status.data.license.valid, "无授权的生产环境必须报告商业功能未解锁");
  const channel = await request("/api/ai-channels", { method: "POST", cookie, body: { siteId: "site_root_agent", name: "未授权渠道", provider: "OPENAI_COMPATIBLE", baseUrl: "https://example.com/v1", apiKeys: ["sk-test"] } });
  assert(channel.response.status === 403, "无授权的生产环境必须拒绝新增自定义 AI 上游");
  const site = await request("/api/sites", { method: "POST", cookie, body: { parentSiteId: "site_root_agent", nodeType: "STATION", slug: "no-license", displayName: "未授权分站", ownerName: "测试", ownerEmail: "no-license@example.test" } });
  assert(site.response.status === 403, "无授权的生产环境必须拒绝创建代理或分站");
  console.log(`生产授权保护测试通过：${checks} 项`);
}

main().finally(() => {
  if (child && !child.killed) child.kill();
}).catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
