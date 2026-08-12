const http = require("node:http");
const { spawn } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "..");
const db = new DatabaseSync(path.join(root, "data", "vibeport.db"));
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
const email = `stream-${suffix}@example.test`;
const corePort = 4390 + crypto.randomInt(0, 200);
const upstreamPort = 4590 + crypto.randomInt(0, 200);
let core;
let upstream;
let channelId;
let userId;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function jsonResponse(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

async function request(base, pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  return response;
}

function startUpstream() {
  upstream = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/chat/completions") return jsonResponse(res, 404, { error: "not found" });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw);
    assert(payload.stream === true, "平台没有以 stream=true 请求上游");
    assert(payload.stream_options?.include_usage === true, "平台没有请求上游返回 usage");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const write = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
    write({ id: "upstream-1", choices: [{ delta: { role: "assistant" }, finish_reason: null }] });
    write({ id: "upstream-1", choices: [{ delta: { content: "你好" }, finish_reason: null }] });
    write({ id: "upstream-1", choices: [{ delta: { content: "，流式接口" }, finish_reason: null }] });
    write({ id: "upstream-1", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } });
    res.write("data: [DONE]\n\n");
    res.end();
  });
  return new Promise((resolve) => upstream.listen(upstreamPort, "127.0.0.1", resolve));
}

function startCore() {
  core = spawn(process.execPath, ["server.js", String(corePort)], {
    cwd: root,
    env: { ...process.env, VIBEPORT_ALLOW_PRIVATE_UPSTREAM_FOR_TESTS: "1" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("核心服务启动超时")), 8000);
    core.stdout.on("data", (chunk) => {
      if (String(chunk).includes(`http://127.0.0.1:${corePort}`)) { clearTimeout(timer); resolve(); }
    });
    core.on("error", reject);
    core.stderr.on("data", (chunk) => process.stderr.write(chunk));
  });
}

async function main() {
  await startUpstream();
  await startCore();
  const base = `http://127.0.0.1:${corePort}`;
  const login = await request(base, "/api/auth/login", { method: "POST", body: { username: "admin", password: "vibeport-admin" } });
  assert(login.status === 200, `管理员登录失败: ${login.status}`);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const channel = await request(base, "/api/ai-channels", { method: "POST", headers: { Cookie: cookie }, body: {
    siteId: "site_root_agent", name: `SSE 测试 ${suffix}`, provider: "OPENAI_COMPATIBLE", baseUrl: `http://127.0.0.1:${upstreamPort}`,
    apiKeys: ["test-key"], enabled: true, priority: 1, weight: 100, timeoutMs: 10000, upstreamFormat: "CHAT_COMPLETIONS",
    models: [{ displayName: "GPT-5.6 SSE", catalogModelId: "model_gpt56", upstreamModelId: "gpt-test", contextWindow: 4096 }]
  } });
  const channelData = await channel.json();
  assert(channel.status === 201, `创建测试渠道失败: ${JSON.stringify(channelData)}`);
  channelId = channelData.channel.id;
  const register = await request(base, "/api/user-auth/register", { method: "POST", body: { siteId: "site_root_agent", email, displayName: "SSE 测试用户", password: "stream-test-password" } });
  assert(register.status === 201, `测试用户注册失败: ${register.status}`);
  const userCookie = register.headers.get("set-cookie").split(";")[0];
  const row = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  userId = row.id;
  db.prepare("UPDATE users SET wallet_cents = 100000 WHERE id = ?").run(userId);
  const tokenResponse = await request(base, "/api/account/api-tokens", { method: "POST", headers: { Cookie: userCookie }, body: { name: "SSE regression" } });
  const tokenData = await tokenResponse.json();
  assert(tokenResponse.status === 201, `创建 API token 失败: ${JSON.stringify(tokenData)}`);
  const streamResponse = await request(base, "/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${tokenData.secret}` }, body: { model: "model_gpt56", stream: true, messages: [{ role: "user", content: "你好" }] } });
  const raw = await streamResponse.text();
  assert(streamResponse.status === 200, `流式接口状态码错误: ${streamResponse.status} ${raw}`);
  assert(streamResponse.headers.get("content-type").includes("text/event-stream"), "流式接口 Content-Type 错误");
  assert(raw.includes('"content":"你好"') && raw.includes('"content":"，流式接口"'), "流式内容没有按 chunk 返回");
  assert(raw.includes('"object":"chat.completion.chunk"') && raw.includes('"usage":{"prompt_tokens":12'), "流式 chunk 或 usage 格式错误");
  assert(raw.trimEnd().endsWith("data: [DONE]"), "流式接口没有标准 [DONE]");
  console.log("外部 API 流式 SSE 测试通过：上游请求、chunk 转换、usage 结算和 [DONE] 均正常");
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}).finally(() => {
  if (channelId) { try { db.prepare("DELETE FROM ai_channels WHERE id = ?").run(channelId); } catch {} }
  if (userId) { try { db.prepare("DELETE FROM users WHERE id = ?").run(userId); } catch {} }
  db.close();
  if (upstream) upstream.close();
  if (core) core.kill();
});
