const { spawn } = require("child_process");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const path = require("path");

const issuerPort = 4200;
const clientPort = 4201;
const licenseId = `lic_activation_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const publicPem = publicKey.export({ type: "spki", format: "pem" });
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
const payloadBytes = Buffer.from(JSON.stringify({ version: 1, licenseId, issuedTo: "激活测试", features: ["CUSTOM_UPSTREAMS", "SUBSITES"], hostnames: ["agent.example.com", "*.agent.example.com"], activationUrl: `http://127.0.0.1:${issuerPort}/api/license-service/activate` }));
const commercialKey = `${payloadBytes.toString("base64url")}.${crypto.sign(null, payloadBytes, privateKey).toString("base64url")}`;
const children = [];
let checks = 0;

function assert(condition, message) { if (!condition) throw new Error(message); checks += 1; }
function start(port, extraEnv = {}) { const child = spawn(process.execPath, ["server.js", String(port)], { cwd: path.join(__dirname, ".."), env: { ...process.env, NODE_ENV: "development", COMMERCIAL_KEY: commercialKey, COMMERCIAL_LICENSE_PUBLIC_KEY: publicPem, ...extraEnv }, stdio: "ignore", windowsHide: true }); children.push(child); return child; }
async function request(port, pathname, { method = "GET", body, cookie } = {}) { const response = await fetch(`http://127.0.0.1:${port}${pathname}`, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { response, data: await response.json().catch(() => ({})) }; }
async function ready(port) { const deadline = Date.now() + 10_000; while (Date.now() < deadline) { try { if ((await request(port, "/api/health")).response.ok) return; } catch {} await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error("授权测试服务未启动"); }

async function main() {
  start(issuerPort, { COMMERCIAL_LICENSE_PRIVATE_KEY: privatePem });
  start(clientPort);
  await Promise.all([ready(issuerPort), ready(clientPort)]);
  const login = await request(clientPort, "/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
  assert(login.response.status === 200, "客户端管理员应能登录");
  const cookie = login.response.headers.get("set-cookie").split(";")[0];
  const before = await request(clientPort, "/api/commercial-license", { cookie });
  assert(!before.data.license.valid, "在线激活前商业功能必须保持锁定");
  const activation = await request(clientPort, "/api/commercial-license/activate", { method: "POST", body: {}, cookie });
  assert(activation.response.status === 200 && activation.data.license.valid && activation.data.license.leaseExpiresAt, `首次激活应取得可验证的在线租约：${JSON.stringify(activation.data)}`);
  const copiedInstallation = crypto.generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
  const copiedActivation = await request(issuerPort, "/api/license-service/activate", { method: "POST", body: { commercialKey, hostname: "agent.example.com", installationPublicKey: copiedInstallation } });
  assert(copiedActivation.response.status === 409, "同一授权复制到另一台服务器必须被授权服务拒绝");
  console.log(`在线激活测试通过：${checks} 项`);
}

main().finally(() => {
  for (const child of children) if (!child.killed) child.kill();
  try { const db = new DatabaseSync(path.join(__dirname, "..", "data", "vibeport.db")); db.prepare("DELETE FROM commercial_license_activations WHERE license_id = ?").run(licenseId); db.prepare("DELETE FROM license_client_state WHERE id = 'local'").run(); db.close(); } catch {}
}).catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
