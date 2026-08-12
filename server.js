const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");
const tls = require("tls");
const { DatabaseSync } = require("node:sqlite");
const { verifyCommercialLicense, verifyActivationLease, signActivationLease, licenseAllows } = require("./lib/commercial-license");

const root = __dirname;
const dbDir = path.join(root, "data");
fs.mkdirSync(dbDir, { recursive: true });
const db = new DatabaseSync(path.join(dbDir, "vibeport.db"));
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA busy_timeout = 5000");

const isProduction = process.env.NODE_ENV === "production";
const commercialKey = String(process.env.COMMERCIAL_KEY || "").trim();
const commercialPublicKey = String(process.env.COMMERCIAL_LICENSE_PUBLIC_KEY || "").trim();
const commercialIssuerPrivateKey = String(process.env.COMMERCIAL_LICENSE_PRIVATE_KEY || "").trim().replaceAll("\\n", "\n");
const commercialLeaseDays = Math.min(Math.max(Math.trunc(Number(process.env.COMMERCIAL_LEASE_DAYS || 14)), 1), 30);
const commercialLicense = !isProduction && !commercialKey && !commercialPublicKey
  ? { valid: true, development: true, licenseId: "development", issuedTo: "本地开发环境", expiresAt: null, features: ["CUSTOM_UPSTREAMS", "SUBSITES"], hostnames: [] }
  : verifyCommercialLicense({ key: commercialKey, publicKey: commercialPublicKey });
const adminPassword = process.env.ADMIN_PASSWORD || (isProduction ? "" : "vibeport-admin");
const superAdminUsername = String(process.env.SUPER_ADMIN_USERNAME || (isProduction ? "" : "superadmin")).trim();
const superAdminPassword = process.env.SUPER_ADMIN_PASSWORD || (isProduction ? "" : "vibeport-superadmin");
const superAdminSiteId = String(process.env.SUPER_ADMIN_SITE_ID || (isProduction ? "" : "site_root_agent")).trim();
const paymentConfigSecret = process.env.PAYMENT_CONFIG_KEY || (isProduction ? "" : "vibeport-local-development-key");
if (!adminPassword || adminPassword.length < 12) throw new Error("生产环境 ADMIN_PASSWORD 必须至少 12 位");
if (!paymentConfigSecret || paymentConfigSecret.length < 24) throw new Error("生产环境 PAYMENT_CONFIG_KEY 必须至少 24 位");
const configKey = crypto.createHash("sha256").update(paymentConfigSecret).digest();
const sessions = new Map();
const oauthStates = new Map();
const requestWindows = new Map();
const SESSION_TTL = 12 * 60 * 60 * 1000;
const invalidUserPasswordHash = passwordHash("vibeport-invalid-user-password");
const AI_PROVIDER_TYPES = new Set([
  "OPENAI", "OPENAI_COMPATIBLE", "ANTHROPIC", "GEMINI", "AZURE_OPENAI",
  "DEEPSEEK", "MOONSHOT", "QWEN", "ZHIPU", "MINIMAX", "SILICONFLOW",
  "OPENROUTER", "DOUBAO"
]);
const AI_UPSTREAM_FORMATS = new Set(["RESPONSES", "CHAT_COMPLETIONS", "ANTHROPIC_MESSAGES"]);
const DEFAULT_AI_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const BUSINESS_TIME_OFFSET_MINUTES = 8 * 60;

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

function id(prefix) {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 18)}`;
}

function canonicalRedeemCode(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function redeemCodeHash(value) {
  return crypto.createHmac("sha256", configKey).update(canonicalRedeemCode(value)).digest("hex");
}

function newRedeemCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let body = "";
  for (let index = 0; index < 16; index += 1) body += alphabet[crypto.randomInt(0, alphabet.length)];
  return `VP-${body.match(/.{1,4}/g).join("-")}`;
}

function now() {
  return new Date().toISOString();
}

function money(cents) {
  return Number((cents / 100).toFixed(2));
}

function toCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error("金额必须是非负数字");
  return Math.round(number * 100);
}

function checkInClock(date = new Date()) {
  const offsetMs = BUSINESS_TIME_OFFSET_MINUTES * 60_000;
  const local = new Date(date.getTime() + offsetMs);
  const localDate = local.toISOString().slice(0, 10);
  const [year, month, day] = localDate.split("-").map(Number);
  return {
    localDate,
    previousDate: new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10),
    nextAvailableAt: new Date(Date.UTC(year, month - 1, day + 1) - offsetMs).toISOString()
  };
}

function encryptConfig(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", configKey, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${encrypted.toString("base64")}`;
}

function decryptConfig(value) {
  const [ivText, tagText, encryptedText] = String(value || "").split(".");
  if (!ivText || !tagText || !encryptedText) throw new Error("渠道密钥数据无效");
  const decipher = crypto.createDecipheriv("aes-256-gcm", configKey, Buffer.from(ivText, "base64"));
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64")), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

function normalizedBaseUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || "").trim()); } catch { throw new Error("Base URL 格式无效"); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("Base URL 必须是有效的 HTTP(S) 地址");
  if (isProduction && parsed.protocol !== "https:") throw new Error("生产环境的 AI 渠道必须使用 HTTPS");
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function normalizedUserAgent(value) {
  const userAgent = String(value || DEFAULT_AI_USER_AGENT).trim();
  if (!userAgent || userAgent.length > 300 || /[\r\n]/.test(userAgent)) throw new Error("User-Agent 格式无效");
  return userAgent;
}

function normalizedEmailAllowlist(value) {
  const entries = String(value || "").split(/[\s,;]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  const domains = [...new Set(entries.map((entry) => entry.replace(/^@/, "")))];
  if (domains.some((domain) => !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))) throw new Error("邮箱白名单必须填写有效域名，例如 qq.com");
  if (domains.length > 50) throw new Error("邮箱白名单最多 50 个域名");
  return domains.join("\n");
}

function sanitizeFooterHtml(value) {
  const source = String(value || "").trim().slice(0, 1200);
  if (!source) return "";
  const withoutDangerousBlocks = source
    .replace(/<!--[^]*?-->/g, "")
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)[^>]*>[^]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)[^>]*\/?\s*>/gi, "");
  return withoutDangerousBlocks.replace(/<[^>]*>/g, (tag) => {
    const closing = /^<\s*\//.test(tag);
    const name = (tag.match(/^<\s*\/?\s*([a-z0-9]+)/i) || [])[1]?.toLowerCase();
    if (!name || !["a", "br", "strong", "b", "em", "i", "span"].includes(name)) return "";
    if (closing) return name === "br" ? "" : `</${name}>`;
    if (name !== "a") return `<${name}>`;
    const href = (tag.match(/\bhref\s*=\s*(["'])(.*?)\1/i) || [])[2] || "";
    const targetBlank = /\btarget\s*=\s*(["'])_blank\1/i.test(tag);
    if (!/^(https?:\/\/|mailto:)/i.test(href) || /[\s"'<>]/.test(href)) return "<a>";
    return `<a href="${href}"${targetBlank ? " target=\"_blank\" rel=\"noopener noreferrer\"" : ""}>`;
  });
}

function smtpConfigForSite(site) {
  if (!site?.smtp_config_ciphertext) return null;
  try { return decryptConfig(site.smtp_config_ciphertext); } catch { return null; }
}

function emailDomainAllowed(site, email) {
  const allowlist = String(site.email_allowlist || "").split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
  return !allowlist.length || allowlist.includes(String(email).split("@").pop().toLowerCase());
}

function verificationToken() { return crypto.randomBytes(32).toString("base64url"); }
function verificationTokenHash(token) { return crypto.createHmac("sha256", configKey).update(String(token)).digest("hex"); }

function oauthConfigForSite(site, provider) {
  const column = provider === "github" ? "oauth_github_ciphertext" : provider === "google" ? "oauth_google_ciphertext" : "";
  if (!column || !site?.[column]) return null;
  try { return decryptConfig(site[column]); } catch { return null; }
}

function oauthProviderEnabled(site, provider) {
  return provider === "github" ? Boolean(site.oauth_github_enabled && oauthConfigForSite(site, provider)) : provider === "google" ? Boolean(site.oauth_google_enabled && oauthConfigForSite(site, provider)) : false;
}

function oauthRedirect(res, location) {
  res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
  res.end();
}

function oauthErrorRedirect(req, message) {
  return `${publicOrigin(req).replace(/\/$/, "")}/login?oauth_error=${encodeURIComponent(String(message).slice(0, 180))}`;
}

function smtpResponseReader(socket) {
  const state = { socket, buffer: "", responses: [], waiters: [], closed: false };
  const flush = () => {
    while (true) {
      const newline = state.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = state.buffer.slice(0, newline).replace(/\r$/, "");
      state.buffer = state.buffer.slice(newline + 1);
      if (!/^\d{3}[ -]/.test(line)) continue;
      const code = Number(line.slice(0, 3));
      if (line[3] === " ") {
        const response = { code, text: line.slice(4) };
        const waiter = state.waiters.shift();
        if (waiter) waiter(response); else state.responses.push(response);
      }
    }
  };
  socket.on("data", (chunk) => { state.buffer += chunk.toString("utf8"); flush(); });
  socket.on("close", () => { state.closed = true; while (state.waiters.length) state.waiters.shift()({ code: 0, text: "连接已关闭" }); });
  state.read = () => state.responses.length ? Promise.resolve(state.responses.shift()) : new Promise((resolve) => state.waiters.push(resolve));
  return state;
}

async function smtpCommand(state, command, accepted = []) {
  state.socket.write(`${command}\r\n`);
  const response = await Promise.race([state.read(), new Promise((_, reject) => setTimeout(() => reject(new Error("SMTP 响应超时")), 15_000))]);
  if (accepted.length && !accepted.includes(response.code)) throw new Error(`SMTP 返回 ${response.code}：${response.text}`);
  return response;
}

async function sendSmtpMail(site, { to, subject, text }) {
  const config = smtpConfigForSite(site);
  if (!config?.host || !config.username || !config.password) throw new Error("请先完整配置 SMTP 服务器、账号和授权码");
  const port = Math.trunc(Number(config.port || 587));
  const implicitTls = config.security === "SSL" || port === 465;
  const plain = implicitTls ? null : net.createConnection({ host: config.host, port });
  const socket = implicitTls ? tls.connect({ host: config.host, port, servername: config.host }) : plain;
  const connectPromise = new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  await connectPromise;
  let state = smtpResponseReader(socket);
  const greeting = await state.read();
  if (greeting.code !== 220) throw new Error(`SMTP 返回 ${greeting.code}：${greeting.text}`);
  await smtpCommand(state, `EHLO ${config.helo || "vibeport.local"}`, [250]);
  if (!implicitTls && config.security === "STARTTLS") {
    await smtpCommand(state, "STARTTLS", [220]);
    state.socket.removeAllListeners("data");
    const secureSocket = tls.connect({ socket: state.socket, servername: config.host });
    await new Promise((resolve, reject) => { secureSocket.once("secureConnect", resolve); secureSocket.once("error", reject); });
    state = smtpResponseReader(secureSocket);
    await smtpCommand(state, `EHLO ${config.helo || "vibeport.local"}`, [250]);
  }
  const auth = Buffer.from(`\0${config.username}\0${config.password}`).toString("base64");
  try {
    await smtpCommand(state, `AUTH PLAIN ${auth}`, [235, 250]);
  } catch {
    await smtpCommand(state, "AUTH LOGIN", [334]);
    await smtpCommand(state, Buffer.from(config.username).toString("base64"), [334]);
    await smtpCommand(state, Buffer.from(config.password).toString("base64"), [235, 250]);
  }
  const sender = config.from || config.username;
  await smtpCommand(state, `MAIL FROM:<${sender}>`, [250]);
  await smtpCommand(state, `RCPT TO:<${to}>`, [250, 251]);
  const encodedSubject = `=?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`;
  const message = `From: ${config.fromName || "Vibeport"} <${sender}>\r\nTo: <${to}>\r\nSubject: ${encodedSubject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${String(text).replace(/^\./gm, ".." )}\r\n.`;
  await smtpCommand(state, "DATA", [354]);
  state.socket.write(`${message}\r\n`);
  const queued = await state.read();
  if (queued.code !== 250) throw new Error(`SMTP 返回 ${queued.code}：${queued.text}`);
  await smtpCommand(state, "QUIT", [221, 250]).catch(() => null);
  state.socket.end();
}

async function oauthProfile(provider, config, code, redirectUri) {
  const form = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, code, redirect_uri: redirectUri });
  if (provider === "google") form.set("grant_type", "authorization_code");
  const tokenUrl = provider === "github" ? "https://github.com/login/oauth/access_token" : "https://oauth2.googleapis.com/token";
  const tokenResponse = await fetch(tokenUrl, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }, body: form, redirect: "error" });
  const tokenData = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokenData.access_token) throw new Error("第三方授权令牌获取失败");
  if (provider === "github") {
    const headers = { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "Vibeport OAuth" };
    const profileResponse = await fetch("https://api.github.com/user", { headers, redirect: "error" });
    const profile = await profileResponse.json().catch(() => ({}));
    if (!profileResponse.ok || !profile.id) throw new Error("GitHub 用户资料读取失败");
    let email = profile.email;
    if (!email) {
      const emailsResponse = await fetch("https://api.github.com/user/emails", { headers, redirect: "error" });
      const emails = await emailsResponse.json().catch(() => []);
      email = Array.isArray(emails) ? (emails.find((item) => item.primary && item.verified)?.email || emails.find((item) => item.verified)?.email) : "";
    }
    if (!email) throw new Error("GitHub 未提供已验证邮箱，请在 GitHub 中设置公开或可读取的已验证邮箱");
    return { subject: String(profile.id), email: String(email).toLowerCase(), displayName: String(profile.name || profile.login || "GitHub 用户").trim().slice(0, 30), avatarUrl: String(profile.avatar_url || "").slice(0, 500) };
  }
  const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${tokenData.access_token}` }, redirect: "error" });
  const profile = await profileResponse.json().catch(() => ({}));
  if (!profileResponse.ok || !profile.sub || !profile.email || profile.email_verified === false) throw new Error("Google 未提供已验证邮箱");
  return { subject: String(profile.sub), email: String(profile.email).toLowerCase(), displayName: String(profile.name || profile.email.split("@")[0] || "Google 用户").trim().slice(0, 30), avatarUrl: String(profile.picture || "").slice(0, 500) };
}

function oauthUserForProfile(site, provider, profile) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email) || !emailDomainAllowed(site, profile.email)) throw new Error("当前站点不允许此邮箱注册");
  const identity = one("SELECT * FROM oauth_identities WHERE site_id = ? AND provider = ? AND provider_subject = ?", site.id, provider, profile.subject);
  if (identity) {
    const user = one("SELECT * FROM users WHERE id = ? AND site_id = ?", identity.user_id, site.id);
    if (!user || user.status !== "ACTIVE") throw new Error("该第三方账户当前不可用");
    return user;
  }
  return transaction(() => {
    let user = one("SELECT * FROM users WHERE site_id = ? AND email = ?", site.id, profile.email);
    if (!user) {
      const timestamp = now();
      const userId = id("usr");
      run("INSERT INTO users (id, site_id, email, display_name, avatar_url, role, wallet_cents, status, email_verified_at, created_at) VALUES (?, ?, ?, ?, ?, 'USER', 0, 'ACTIVE', ?, ?)", userId, site.id, profile.email, profile.displayName.length >= 2 ? profile.displayName : "新用户", profile.avatarUrl || null, timestamp, timestamp);
      user = one("SELECT * FROM users WHERE id = ?", userId);
      registrationTrial(site, user);
    }
    run("INSERT INTO oauth_identities (id, site_id, user_id, provider, provider_subject, created_at) VALUES (?, ?, ?, ?, ?, ?)", id("oid"), site.id, user.id, provider, profile.subject, now());
    return user;
  });
}

function privateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 198 && b >= 18 && b <= 19) || a >= 224;
  }
  const normalized = String(address).toLowerCase();
  return normalized === "::1" || normalized === "::" || normalized.startsWith("fc") || normalized.startsWith("fd") ||
    /^fe[89ab]/.test(normalized) || normalized.startsWith("::ffff:127.") || normalized.startsWith("::ffff:10.") ||
    normalized.startsWith("::ffff:192.168.");
}

async function assertSafeUpstream(baseUrl) {
  // Only the isolated local regression harness may use a loopback mock upstream.
  if (!isProduction && process.env.VIBEPORT_ALLOW_PRIVATE_UPSTREAM_FOR_TESTS === "1") return;
  const parsed = new URL(baseUrl);
  if (["localhost", "metadata.google.internal"].includes(parsed.hostname.toLowerCase()) || parsed.hostname.toLowerCase().endsWith(".local")) {
    throw new Error("健康检查禁止访问本机或内网地址");
  }
  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((item) => privateAddress(item.address))) throw new Error("健康检查禁止访问本机或内网地址");
}

async function discoverAiModels({ channelId, provider: requestedProvider, baseUrl: requestedBaseUrl, apiKey: requestedApiKey, timeoutMs: requestedTimeout, userAgent: requestedUserAgent }) {
  const channel = channelId ? one("SELECT * FROM ai_channels WHERE id = ?", channelId) : null;
  if (channelId && !channel) throw new Error("AI 渠道不存在");
  let apiKey = String(requestedApiKey || "").trim();
  const usesSavedKey = !apiKey && Boolean(channel);
  if (usesSavedKey) apiKey = String(decryptConfig(channel.credentials_ciphertext).apiKeys?.[0] || "");
  if (!apiKey) throw new Error("请先填写 API Key，或保存渠道后再获取模型");
  // A saved secret may only be sent to its persisted endpoint. Testing a changed URL requires a newly entered key.
  const provider = String(usesSavedKey ? channel.provider : requestedProvider || channel?.provider || "OPENAI_COMPATIBLE").toUpperCase();
  if (!AI_PROVIDER_TYPES.has(provider)) throw new Error("暂不支持该供应商类型");
  const baseUrl = normalizedBaseUrl(usesSavedKey ? channel.base_url : requestedBaseUrl || channel?.base_url);
  await assertSafeUpstream(baseUrl);

  const userAgent = normalizedUserAgent(usesSavedKey ? channel.user_agent : requestedUserAgent || channel?.user_agent);
  const headers = { Accept: "application/json", "User-Agent": userAgent };
  let endpoint = `${baseUrl}/models`;
  if (provider === "ANTHROPIC") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (provider === "GEMINI") {
    endpoint = `${baseUrl}/models?key=${encodeURIComponent(apiKey)}`;
  } else if (provider === "AZURE_OPENAI") {
    headers["api-key"] = apiKey;
    endpoint = `${baseUrl}/deployments?api-version=2024-10-21`;
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const timeoutMs = Math.min(Math.max(Math.trunc(Number(requestedTimeout || channel?.timeout_ms || 15_000)), 1000), 15_000);
  const candidates = [endpoint];
  const compatibleProvider = !["ANTHROPIC", "GEMINI", "AZURE_OPENAI"].includes(provider);
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, "");
  if (compatibleProvider && !/\/v\d+(?:beta\d*)?$/i.test(basePath)) candidates.push(`${baseUrl}/v1/models`);

  let lastFailure = "上游模型接口不可用";
  for (const [index, candidate] of candidates.entries()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = performance.now();
    let response;
    try {
      response = await fetch(candidate, { headers, signal: controller.signal, redirect: "error" });
    } catch (error) {
      if (error.name === "AbortError" || index === candidates.length - 1) throw error;
      lastFailure = "上游模型接口连接失败";
      continue;
    } finally { clearTimeout(timer); }

    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error("上游模型列表过大");
    if (!response.ok) {
      lastFailure = `上游模型接口返回 HTTP ${response.status}`;
      if (![404, 405].includes(response.status) || index === candidates.length - 1) throw new Error(lastFailure);
      continue;
    }

    let payload;
    try { payload = JSON.parse(raw); }
    catch {
      lastFailure = "上游模型接口没有返回有效 JSON";
      if (index === candidates.length - 1) throw new Error(`${lastFailure}，请检查 Base URL 是否需要包含 /v1`);
      continue;
    }
    const source = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
    const models = [...new Set(source.map((item) => String(item.id || item.name || "").replace(/^models\//, "").trim()).filter(Boolean))]
      .slice(0, 2000).sort((left, right) => left.localeCompare(right));
    if (!models.length) {
      lastFailure = "上游响应中没有可识别的模型";
      if (index === candidates.length - 1) throw new Error(lastFailure);
      continue;
    }
    const resolvedBaseUrl = candidate === `${baseUrl}/v1/models` ? `${baseUrl}/v1` : baseUrl;
    return { provider, baseUrl: resolvedBaseUrl, models, count: models.length, latencyMs };
  }
  throw new Error(lastFailure);
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function plain(res, status, value) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(String(value));
}

function cookieMap(req) {
  return Object.fromEntries(String(req.headers.cookie || "").split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const split = part.indexOf("=");
    return split < 0 ? [part, ""] : [part.slice(0, split), decodeURIComponent(part.slice(split + 1))];
  }));
}

function sessionFor(req) {
  const token = cookieMap(req).vibeport_admin;
  if (!token) return null;
  const key = crypto.createHash("sha256").update(token).digest("hex");
  const session = sessions.get(key);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(key);
    return null;
  }
  if (session.accountId) {
    const account = one("SELECT status, site_id, role, username, display_name FROM management_accounts WHERE id = ?", session.accountId);
    if (!account || account.status !== "ACTIVE") {
      sessions.delete(key);
      return null;
    }
    session.siteId = account.site_id;
    session.role = account.role;
    session.username = account.username;
    session.displayName = account.display_name;
  }
  session.expiresAt = Date.now() + SESSION_TTL;
  return { key, ...session };
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sameSecret(left, right) {
  const salt = "vibeport-admin-login-v1";
  const a = crypto.scryptSync(String(left), salt, 32);
  const b = crypto.scryptSync(String(right), salt, 32);
  return crypto.timingSafeEqual(a, b);
}

function passwordHash(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

function passwordMatches(password, stored) {
  const [algorithm, saltText, hashText] = String(stored || "").split("$");
  if (algorithm !== "scrypt" || !saltText || !hashText) return false;
  try {
    const expected = Buffer.from(hashText, "base64url");
    const actual = crypto.scryptSync(String(password), Buffer.from(saltText, "base64url"), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function userSessionFor(req) {
  const token = cookieMap(req).vibeport_user;
  if (!token) return null;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const session = one(`
    SELECT us.id AS session_id, us.user_id, us.site_id, us.expires_at,
      u.email, u.display_name, u.avatar_url, u.role, u.wallet_cents, u.vip_expires_at, u.status AS user_status,
      s.display_name AS site_name, s.hostname, s.status AS site_status,
      s.credit_label, s.credits_per_cny, s.trial_enabled, s.trial_credit_cents, s.trial_expires_hours, s.checkin_enabled,
      s.checkin_min_reward_cents, s.checkin_max_reward_cents, s.external_api_enabled,
      s.checkin_streak_bonus_percent, s.checkin_streak_cap_days
    FROM user_sessions us
    JOIN users u ON u.id = us.user_id
    JOIN sites s ON s.id = us.site_id
    WHERE us.token_hash = ?
  `, tokenHash);
  if (!session || session.expires_at <= now() || session.user_status !== "ACTIVE" || session.site_status !== "ACTIVE") {
    if (session) run("DELETE FROM user_sessions WHERE id = ?", session.session_id);
    return null;
  }
  run("UPDATE user_sessions SET last_seen_at = ? WHERE id = ?", now(), session.session_id);
  return session;
}

function apiTokenHash(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function newUserApiToken() {
  return `sk-vibeport-${crypto.randomBytes(30).toString("base64url")}`;
}

function publicApiToken(token) {
  return {
    id: token.id,
    name: token.name,
    prefix: token.token_prefix,
    createdAt: token.created_at,
    lastUsedAt: token.last_used_at,
    revokedAt: token.revoked_at
  };
}

function apiTokenSessionFor(req) {
  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{24,160})$/i);
  if (!match) return null;
  const session = one(`
    SELECT t.id AS token_id, t.user_id, t.site_id, u.status AS user_status, s.status AS site_status, s.external_api_enabled
    FROM api_tokens t JOIN users u ON u.id = t.user_id JOIN sites s ON s.id = t.site_id
    WHERE t.token_hash = ? AND t.revoked_at IS NULL
  `, apiTokenHash(match[1]));
  if (!session || session.user_status !== "ACTIVE" || session.site_status !== "ACTIVE") return null;
  run("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", now(), session.token_id);
  return session;
}

function requestedSite(req, siteId) {
  if (siteId) return siteOrThrow(String(siteId));
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(":")[0].toLowerCase();
  return one("SELECT * FROM sites WHERE lower(hostname) = ?", host) || one("SELECT * FROM sites WHERE id = 'site_alpha'") || one("SELECT * FROM sites WHERE node_type = 'STATION' ORDER BY created_at LIMIT 1");
}

function createUserSession(res, user) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const created = now();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  run("DELETE FROM user_sessions WHERE expires_at <= ?", created);
  run(
    "INSERT INTO user_sessions (id, token_hash, user_id, site_id, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id("ses"), tokenHash, user.id, user.site_id, expiresAt, created, created
  );
  res.setHeader("Set-Cookie", `vibeport_user=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 60 * 60}${isProduction ? "; Secure" : ""}`);
}

function registrationTrial(site, user) {
  const activity = effectiveMarketingActivity(site.id, "REGISTER_TRIAL");
  if (!activity.effective) return null;
  const creditCents = toCents(activity.config.credit);
  const expiresHours = marketingInteger(activity.config.expiresHours, "试用有效期", { max: 720 });
  if (!creditCents) return null;
  const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000).toISOString();
  return awardMarketingBonus({ activity, siteId: site.id, userId: user.id, amountCents: creditCents, sourceType: "REGISTRATION_TRIAL", eventType: "REGISTRATION_TRIAL", referenceId: `registration:${site.id}:${user.id}`, expiresAt, note: `注册试用 · ${expiresHours} 小时有效` });
}

const marketingActivityDefinitions = {
  REGISTER_TRIAL: {
    title: "注册试用",
    description: "新用户注册后获得一次性赠送额度",
    sortOrder: 10,
    defaults: (site) => ({ credit: money(site.trial_credit_cents), expiresHours: site.trial_expires_hours })
  },
  DAILY_CHECKIN: {
    title: "每日签到",
    description: "每天签到领取赠送额度，连续签到可获得加成",
    sortOrder: 20,
    defaults: (site) => ({ minReward: money(site.checkin_min_reward_cents), maxReward: money(site.checkin_max_reward_cents), streakBonusPercent: site.checkin_streak_bonus_percent, streakCapDays: site.checkin_streak_cap_days })
  },
  FIRST_TOPUP: {
    title: "首充赠送",
    description: "首次成功充值后获得额外赠送额度",
    sortOrder: 30,
    defaults: () => ({ bonusCredit: 0, expiresDays: 30, minimumOrderAmount: 0 })
  },
  REFERRAL: {
    title: "邀请注册",
    description: "邀请新用户注册，双方都可获得赠送额度",
    sortOrder: 40,
    defaults: () => ({ inviterCredit: 0, newUserCredit: 0, expiresDays: 30 })
  }
};

function marketingDefinition(type) {
  const definition = marketingActivityDefinitions[String(type || "").toUpperCase()];
  if (!definition) throw new Error("不支持的营销活动类型");
  return { ...definition, type: String(type).toUpperCase() };
}

function marketingNumber(value, field, { min = 0, max = 1_000_000 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new Error(`${field}需要在 ${min} 到 ${max} 之间`);
  return Number(number.toFixed(2));
}

function marketingInteger(value, field, { min = 1, max = 3650 } = {}) {
  const number = Math.trunc(Number(value));
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${field}需要在 ${min} 到 ${max} 之间`);
  return number;
}

function validateMarketingConfig(type, config = {}, site) {
  const definition = marketingDefinition(type);
  const values = { ...definition.defaults(site), ...(config && typeof config === "object" ? config : {}) };
  if (definition.type === "REGISTER_TRIAL") return { credit: marketingNumber(values.credit, "注册赠送额度"), expiresHours: marketingInteger(values.expiresHours, "试用有效期", { max: 720 }) };
  if (definition.type === "DAILY_CHECKIN") return {
    minReward: marketingNumber(values.minReward, "签到最低额度", { min: 0.01 }),
    maxReward: marketingNumber(values.maxReward, "签到最高额度", { min: 0.01 }),
    streakBonusPercent: marketingInteger(values.streakBonusPercent, "连续签到加成", { min: 0, max: 500 }),
    streakCapDays: marketingInteger(values.streakCapDays, "连续签到封顶天数", { max: 30 })
  };
  if (definition.type === "FIRST_TOPUP") return {
    bonusCredit: marketingNumber(values.bonusCredit, "首充赠送额度"),
    expiresDays: marketingInteger(values.expiresDays, "首充赠送有效期"),
    minimumOrderAmount: marketingNumber(values.minimumOrderAmount, "首充最低金额")
  };
  return {
    inviterCredit: marketingNumber(values.inviterCredit, "邀请人奖励额度"),
    newUserCredit: marketingNumber(values.newUserCredit, "新用户奖励额度"),
    expiresDays: marketingInteger(values.expiresDays, "邀请奖励有效期")
  };
}

function marketingTimestamp(value, field) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const timestamp = new Date(String(value));
  if (Number.isNaN(timestamp.getTime())) throw new Error(`${field}不是有效时间`);
  return timestamp.toISOString();
}

function marketingActivityWindowActive(activity, timestamp = now()) {
  return (!activity.starts_at || activity.starts_at <= timestamp) && (!activity.ends_at || activity.ends_at > timestamp);
}

function marketingActivityForSite(site, type) {
  const definition = marketingDefinition(type);
  const row = one("SELECT * FROM marketing_activities WHERE site_id = ? AND activity_type = ?", site.id, definition.type);
  if (!row) return {
    id: null,
    site_id: site.id,
    activity_type: definition.type,
    enabled: definition.type === "REGISTER_TRIAL" ? Boolean(site.trial_enabled) : definition.type === "DAILY_CHECKIN" ? Boolean(site.checkin_enabled) : false,
    title: definition.title,
    description: definition.description,
    config_json: JSON.stringify(definition.defaults(site)),
    starts_at: null,
    ends_at: null,
    sort_order: definition.sortOrder,
    created_at: null,
    updated_at: null,
    isDefault: true
  };
  return { ...row, isDefault: false };
}

function effectiveMarketingActivity(siteId, type) {
  const site = siteOrThrow(siteId);
  const local = marketingActivityForSite(site, type);
  let effective = Boolean(local.enabled) && marketingActivityWindowActive(local);
  let blockedByParent = false;
  let parent = site.parent_site_id ? siteOrThrow(site.parent_site_id) : null;
  while (parent) {
    const parentActivity = marketingActivityForSite(parent, type);
    const legacyParentDisabled = ["REGISTER_TRIAL", "DAILY_CHECKIN"].includes(String(type)) && parentActivity.isDefault && !Boolean(parentActivity.enabled);
    const explicitlyDisabled = !parentActivity.isDefault && !Boolean(parentActivity.enabled);
    if (legacyParentDisabled || explicitlyDisabled || !marketingActivityWindowActive(parentActivity)) {
      blockedByParent = true;
      effective = false;
      break;
    }
    parent = parent.parent_site_id ? siteOrThrow(parent.parent_site_id) : null;
  }
  let config = {};
  try { config = JSON.parse(local.config_json || "{}"); } catch { config = {}; }
  return { ...local, siteId: site.id, type: local.activity_type, enabled: Boolean(local.enabled), effective, blockedByParent, config };
}

function publicMarketingActivity(activity, { admin = false } = {}) {
  const result = {
    type: activity.type,
    title: activity.title,
    description: activity.description,
    config: activity.config,
    startsAt: activity.starts_at,
    endsAt: activity.ends_at,
    enabled: activity.enabled,
    effective: activity.effective
  };
  if (admin) {
    result.siteId = activity.siteId;
    result.blockedByParent = activity.blockedByParent;
    result.isDefault = activity.isDefault;
    result.sortOrder = activity.sort_order;
  }
  return result;
}

function listMarketingActivities(siteId, { admin = false } = {}) {
  return Object.keys(marketingActivityDefinitions).map((type) => publicMarketingActivity(effectiveMarketingActivity(siteId, type), { admin }));
}

function saveMarketingActivity(session, siteId, payload) {
  const site = requireManagedSite(session, siteId);
  const definition = marketingDefinition(payload.type);
  const existing = one("SELECT * FROM marketing_activities WHERE site_id = ? AND activity_type = ?", site.id, definition.type);
  const previousConfig = existing ? (() => { try { return JSON.parse(existing.config_json || "{}"); } catch { return {}; } })() : definition.defaults(site);
  const config = validateMarketingConfig(definition.type, payload.config === undefined ? previousConfig : payload.config, site);
  const startsAt = marketingTimestamp(payload.startsAt, "活动开始时间");
  const endsAt = marketingTimestamp(payload.endsAt, "活动结束时间");
  if (startsAt && endsAt && endsAt <= startsAt) throw new Error("活动结束时间必须晚于开始时间");
  const timestamp = now();
  const values = {
    title: String(payload.title === undefined ? existing?.title || definition.title : payload.title).trim().slice(0, 80) || definition.title,
    description: String(payload.description === undefined ? existing?.description || definition.description : payload.description).trim().slice(0, 240),
    enabled: payload.enabled === undefined ? Boolean(existing?.enabled) : Boolean(payload.enabled),
    sortOrder: payload.sortOrder === undefined ? existing?.sort_order || definition.sortOrder : marketingInteger(payload.sortOrder, "活动排序", { min: 0, max: 10000 }),
    configJson: JSON.stringify(config)
  };
  if (existing) run("UPDATE marketing_activities SET enabled = ?, title = ?, description = ?, config_json = ?, starts_at = ?, ends_at = ?, sort_order = ?, updated_at = ? WHERE id = ?", values.enabled ? 1 : 0, values.title, values.description, values.configJson, startsAt ?? existing.starts_at, endsAt ?? existing.ends_at, values.sortOrder, timestamp, existing.id);
  else run("INSERT INTO marketing_activities (id, site_id, activity_type, enabled, title, description, config_json, starts_at, ends_at, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id("act"), site.id, definition.type, values.enabled ? 1 : 0, values.title, values.description, values.configJson, startsAt, endsAt, values.sortOrder, timestamp, timestamp);
  return publicMarketingActivity(effectiveMarketingActivity(site.id, definition.type), { admin: true });
}

function verificationUrl(req, token) {
  return `${publicOrigin(req).replace(/\/$/, "")}/verify-email?token=${encodeURIComponent(token)}`;
}

function passwordResetUrl(req, token) {
  return `${publicOrigin(req).replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
}

async function issuePasswordReset(site, user, req) {
  const token = verificationToken();
  const createdAt = now();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  run("DELETE FROM password_reset_tokens WHERE user_id = ? OR expires_at <= ?", user.id, createdAt);
  run("INSERT INTO password_reset_tokens (id, site_id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)", id("reset"), site.id, user.id, verificationTokenHash(token), expiresAt, createdAt);
  await sendSmtpMail(site, { to: user.email, subject: "重置你的 Vibeport 密码", text: `你好，${user.display_name}\n\n请打开以下链接设置新密码（30 分钟内有效）：\n${passwordResetUrl(req, token)}\n\n如果不是你本人操作，请忽略此邮件。` });
}

function resetPasswordWithToken(token, newPassword, res) {
  if (String(newPassword).length < 10 || String(newPassword).length > 128) throw new Error("新密码长度必须为 10 到 128 位");
  const record = one("SELECT * FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL", verificationTokenHash(token));
  if (!record || record.expires_at <= now()) throw httpError(400, "重置链接无效或已过期，请重新申请");
  const user = one("SELECT * FROM users WHERE id = ? AND site_id = ?", record.user_id, record.site_id);
  if (!user || user.status !== "ACTIVE") throw httpError(400, "该账户当前不可重置密码");
  transaction(() => {
    run("UPDATE users SET password_hash = ? WHERE id = ?", passwordHash(newPassword), user.id);
    run("UPDATE password_reset_tokens SET used_at = ? WHERE id = ?", now(), record.id);
    run("DELETE FROM user_sessions WHERE user_id = ?", user.id);
  });
  createUserSession(res, user);
  const session = userSessionFor({ headers: { cookie: String(res.getHeader("Set-Cookie")).split(";")[0] } });
  return publicAccount(session);
}

async function issueEmailVerification(site, user, req) {
  const token = verificationToken();
  const createdAt = now();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  run("DELETE FROM email_verifications WHERE user_id = ? OR expires_at <= ?", user.id, createdAt);
  run("INSERT INTO email_verifications (id, site_id, user_id, email, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id("verify"), site.id, user.id, user.email, verificationTokenHash(token), expiresAt, createdAt);
  await sendSmtpMail(site, {
    to: user.email,
    subject: "验证你的 Vibeport 邮箱",
    text: `你好，${user.displayName}\n\n请点击下面的链接完成邮箱验证（30 分钟内有效）：\n${verificationUrl(req, token)}\n\n如果这不是你的操作，请忽略此邮件。`
  });
}

async function verifyEmailToken(token, res) {
  const record = one("SELECT * FROM email_verifications WHERE token_hash = ? AND used_at IS NULL", verificationTokenHash(token));
  if (!record || record.expires_at <= now()) throw httpError(400, "验证链接无效或已过期，请重新发送验证邮件");
  const user = one("SELECT * FROM users WHERE id = ? AND site_id = ?", record.user_id, record.site_id);
  if (!user) throw httpError(404, "账户不存在");
  const site = siteOrThrow(record.site_id);
  transaction(() => {
    run("UPDATE users SET status = 'ACTIVE', email_verified_at = ? WHERE id = ?", now(), user.id);
    run("UPDATE email_verifications SET used_at = ? WHERE id = ?", now(), record.id);
    registrationTrial(site, user);
    if (user.pending_referral_code) {
      bindReferral({ siteId: site.id, inviteeId: user.id, code: user.pending_referral_code });
      run("UPDATE users SET pending_referral_code = NULL WHERE id = ?", user.id);
    }
  });
  createUserSession(res, user);
  const session = userSessionFor({ headers: { cookie: String(res.getHeader("Set-Cookie")).split(";")[0] } });
  return publicAccount(session);
}

function announcementsForSite(siteId) {
  return all(`
    WITH RECURSIVE ancestors(id, parent_site_id, depth) AS (
      SELECT id, parent_site_id, 0 FROM sites WHERE id = ?
      UNION ALL
      SELECT s.id, s.parent_site_id, ancestors.depth + 1 FROM sites s JOIN ancestors ON s.id = ancestors.parent_site_id
    )
    SELECT a.id, a.site_id AS siteId, s.display_name AS siteName, a.title, a.content, a.scope, a.updated_at AS updatedAt, ancestors.depth
    FROM announcements a JOIN ancestors ON ancestors.id = a.site_id JOIN sites s ON s.id = a.site_id
    WHERE a.enabled = 1 AND (ancestors.depth = 0 OR a.scope = 'DESCENDANTS')
    ORDER BY ancestors.depth, a.updated_at DESC LIMIT 8
  `, siteId).map(({ depth, ...item }) => item);
}

function saveAnnouncement(payload, session) {
  const site = requireManagedSite(session, payload.siteId);
  const existing = payload.id ? one("SELECT * FROM announcements WHERE id = ? AND site_id = ?", payload.id, site.id) : null;
  if (payload.id && !existing) throw httpError(404, "公告不存在");
  const title = String(payload.title || "").trim().slice(0, 80);
  const content = String(payload.content || "").trim().slice(0, 1000);
  const scope = payload.scope === "DESCENDANTS" ? "DESCENDANTS" : "LOCAL";
  if (scope === "DESCENDANTS" && session.role === "ADMIN") throw httpError(403, "分站管理员不能向下级下发公告");
  if (title.length < 2 || content.length < 2) throw new Error("公告标题和内容至少需要 2 个字符");
  const announcementId = existing?.id || id("ann");
  const timestamp = now();
  if (existing) run("UPDATE announcements SET title = ?, content = ?, scope = ?, enabled = ?, updated_at = ? WHERE id = ?", title, content, scope, payload.enabled === false ? 0 : 1, timestamp, announcementId);
  else run("INSERT INTO announcements (id, site_id, title, content, scope, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", announcementId, site.id, title, content, scope, payload.enabled === false ? 0 : 1, timestamp, timestamp);
  return one("SELECT * FROM announcements WHERE id = ?", announcementId);
}

function publicAccount(session) {
  const timestamp = now();
  const clock = checkInClock();
  const currentUser = userOrThrow(session.user_id, session.site_id);
  const usage = one(`
    SELECT COUNT(*) AS calls,
      COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
      COALESCE(SUM(user_charge_cents), 0) AS spend_cents
    FROM usage_records WHERE user_id = ? AND site_id = ?
  `, session.user_id, session.site_id);
  const bonus = one(`
    SELECT
      COALESCE(SUM(CASE WHEN remaining_cents > 0 AND expires_at > ? THEN remaining_cents ELSE 0 END), 0) AS available_cents,
      COALESCE(SUM(original_cents), 0) AS granted_cents,
      COALESCE(SUM(CASE WHEN remaining_cents > 0 AND expires_at <= ? THEN remaining_cents ELSE 0 END), 0) AS expired_cents
    FROM bonus_grants WHERE user_id = ? AND site_id = ?
  `, timestamp, timestamp, session.user_id, session.site_id);
  const bonusUsed = one("SELECT COALESCE(-SUM(amount_cents), 0) AS used_cents FROM bonus_ledger_entries WHERE user_id = ? AND site_id = ? AND event_type = 'MODEL_USAGE'", session.user_id, session.site_id);
  const todayCheckIn = one("SELECT * FROM checkin_records WHERE user_id = ? AND site_id = ? AND local_date = ?", session.user_id, session.site_id, clock.localDate);
  const latestCheckIn = todayCheckIn || one("SELECT * FROM checkin_records WHERE user_id = ? AND site_id = ? ORDER BY local_date DESC LIMIT 1", session.user_id, session.site_id);
  const recentCheckIns = all("SELECT local_date AS date, streak_days AS streakDays, reward_cents AS rewardCents FROM checkin_records WHERE user_id = ? AND site_id = ? ORDER BY local_date DESC LIMIT 7", session.user_id, session.site_id).map((record) => ({ ...record, reward: money(record.rewardCents) }));
  const totalBalanceCents = currentUser.wallet_cents + bonus.available_cents;
  const vipActive = Boolean(currentUser.vip_expires_at && currentUser.vip_expires_at > timestamp);
  return {
    id: session.user_id,
    siteId: session.site_id,
    email: currentUser.email,
    displayName: currentUser.display_name,
    avatarUrl: currentUser.avatar_url || "",
    role: vipActive ? "VIP" : currentUser.role === "VIP" ? "USER" : currentUser.role,
    vip: { active: vipActive, expiresAt: currentUser.vip_expires_at },
    wallet: money(totalBalanceCents),
    totalBalance: money(totalBalanceCents),
    cashBalance: money(currentUser.wallet_cents),
    giftBalance: money(bonus.available_cents),
    giftGranted: money(bonus.granted_cents),
    giftUsed: money(bonusUsed.used_cents),
    giftExpired: money(bonus.expired_cents),
    siteName: session.site_name,
    hostname: session.hostname,
    creditLabel: session.credit_label,
    creditsPerCny: session.credits_per_cny,
    trial: {
      enabled: Boolean(session.trial_enabled),
      credit: money(session.trial_credit_cents),
      expiresHours: session.trial_expires_hours
    },
    referral: referralSummary(session.user_id, session.site_id),
    usageCalls: usage.calls,
    usageTokens: usage.tokens,
    usageSpend: money(usage.spend_cents),
    checkIn: {
      enabled: Boolean(session.checkin_enabled),
      claimedToday: Boolean(todayCheckIn),
      streakDays: latestCheckIn?.streak_days || 0,
      todayReward: money(todayCheckIn?.reward_cents || 0),
      minReward: money(session.checkin_min_reward_cents),
      maxReward: money(session.checkin_max_reward_cents),
      streakBonusPercent: session.checkin_streak_bonus_percent,
      streakCapDays: session.checkin_streak_cap_days,
      rewardExpiresAt: todayCheckIn ? checkInClock(new Date(todayCheckIn.created_at)).nextAvailableAt : null,
      nextAvailableAt: clock.nextAvailableAt,
      serverTime: timestamp,
      recent: recentCheckIns
    }
  };
}

function checkInUser(session) {
  return transaction(() => {
    const site = siteOrThrow(session.site_id);
    const activity = effectiveMarketingActivity(site.id, "DAILY_CHECKIN");
    if (!activity.effective) throw new Error("当前站点未开启每日签到");
    const timestamp = now();
    const clock = checkInClock(new Date(timestamp));
    const existing = one("SELECT * FROM checkin_records WHERE user_id = ? AND site_id = ? AND local_date = ?", session.user_id, session.site_id, clock.localDate);
    if (existing) return { repeated: true, reward: money(existing.reward_cents), account: publicAccount(session) };

    const previous = one("SELECT * FROM checkin_records WHERE user_id = ? AND site_id = ? ORDER BY local_date DESC LIMIT 1", session.user_id, session.site_id);
    const streakDays = previous?.local_date === clock.previousDate ? previous.streak_days + 1 : 1;
    const minReward = toCents(activity.config.minReward);
    const maxReward = toCents(activity.config.maxReward);
    const baseReward = minReward === maxReward ? minReward : crypto.randomInt(minReward, maxReward + 1);
    const effectiveDays = Math.min(streakDays, marketingInteger(activity.config.streakCapDays, "连续签到封顶天数", { max: 30 }));
    const multiplierPercent = 100 + (effectiveDays - 1) * marketingInteger(activity.config.streakBonusPercent, "连续签到加成", { min: 0, max: 500 });
    const rewardCents = Math.round(baseReward * multiplierPercent / 100);
    const checkInId = id("cin");
    const grantId = id("bgr");
    run(
      "INSERT INTO bonus_grants (id, site_id, user_id, source_type, source_id, original_cents, remaining_cents, expires_at, created_at) VALUES (?, ?, ?, 'CHECK_IN', ?, ?, ?, ?, ?)",
      grantId, site.id, session.user_id, checkInId, rewardCents, rewardCents, clock.nextAvailableAt, timestamp
    );
    run(
      "INSERT INTO checkin_records (id, site_id, user_id, local_date, streak_days, base_reward_cents, multiplier_percent, reward_cents, grant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      checkInId, site.id, session.user_id, clock.localDate, streakDays, baseReward, multiplierPercent, rewardCents, grantId, timestamp
    );
    addBonusLedger({ siteId: site.id, userId: session.user_id, grantId, amountCents: rewardCents, eventType: "CHECK_IN", referenceId: checkInId, note: `每日签到 · 连续 ${streakDays} 天` });
    return { repeated: false, reward: money(rewardCents), streakDays, expiresAt: clock.nextAvailableAt, account: publicAccount(session) };
  });
}

function listRedeemCodeBatches(siteId) {
  siteOrThrow(siteId);
  return all(`
    SELECT b.*,
      COALESCE(SUM(CASE WHEN c.status = 'UNUSED' THEN 1 ELSE 0 END), 0) AS unused_count,
      COALESCE(SUM(CASE WHEN c.status = 'REDEEMED' THEN 1 ELSE 0 END), 0) AS redeemed_count,
      COALESCE(SUM(CASE WHEN c.status = 'REVOKED' THEN 1 ELSE 0 END), 0) AS revoked_count
    FROM redeem_code_batches b LEFT JOIN redeem_codes c ON c.batch_id = b.id
    WHERE b.site_id = ? GROUP BY b.id ORDER BY b.created_at DESC
  `, siteId).map((batch) => ({
    id: batch.id,
    siteId: batch.site_id,
    name: batch.name,
    creditType: batch.credit_type,
    amount: money(batch.amount_cents),
    expiresInDays: batch.expires_in_days,
    codeCount: batch.code_count,
    unusedCount: batch.unused_count,
    redeemedCount: batch.redeemed_count,
    revokedCount: batch.revoked_count,
    status: batch.status,
    createdAt: batch.created_at,
    revokedAt: batch.revoked_at
  }));
}

function createRedeemCodeBatch(payload) {
  return transaction(() => {
    const site = siteOrThrow(payload.siteId);
    const name = String(payload.name || "").trim().slice(0, 60);
    const creditType = payload.creditType === "GIFT" ? "GIFT" : "CASH";
    const amountCents = toCents(payload.amount);
    const quantity = Math.trunc(Number(payload.quantity));
    const expiresInDays = creditType === "GIFT" ? Math.trunc(Number(payload.expiresInDays)) : null;
    if (name.length < 2) throw new Error("批次名称至少需要 2 个字符");
    if (amountCents < 1 || amountCents > 10_000_000) throw new Error("单码额度需为 0.01-100000");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 500) throw new Error("单批次可生成 1-500 个兑换码");
    if (creditType === "GIFT" && (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 3650)) throw new Error("赠送额度有效期需为 1-3650 天");
    const batchId = id("rcb");
    const createdAt = now();
    run("INSERT INTO redeem_code_batches (id, site_id, name, credit_type, amount_cents, expires_in_days, code_count, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)",
      batchId, site.id, name, creditType, amountCents, expiresInDays, quantity, createdAt);
    const codes = [];
    while (codes.length < quantity) {
      const code = newRedeemCode();
      const codeHash = redeemCodeHash(code);
      if (one("SELECT id FROM redeem_codes WHERE code_hash = ?", codeHash)) continue;
      run("INSERT INTO redeem_codes (id, batch_id, site_id, code_hash, code_last4, amount_cents, credit_type, expires_in_days, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'UNUSED', ?)",
        id("rcd"), batchId, site.id, codeHash, canonicalRedeemCode(code).slice(-4), amountCents, creditType, expiresInDays, createdAt);
      codes.push(code);
    }
    return { batch: listRedeemCodeBatches(site.id).find((batch) => batch.id === batchId), codes };
  });
}

function revokeRedeemCodeBatch(batchId, siteId) {
  return transaction(() => {
    const batch = one("SELECT * FROM redeem_code_batches WHERE id = ? AND site_id = ?", batchId, siteId);
    if (!batch) throw new Error("兑换码批次不存在");
    if (batch.status !== "REVOKED") {
      const revokedAt = now();
      run("UPDATE redeem_code_batches SET status = 'REVOKED', revoked_at = ? WHERE id = ?", revokedAt, batch.id);
      run("UPDATE redeem_codes SET status = 'REVOKED' WHERE batch_id = ? AND status = 'UNUSED'", batch.id);
    }
    return listRedeemCodeBatches(siteId).find((item) => item.id === batch.id);
  });
}

function redeemCodeForUser(session, rawCode) {
  return transaction(() => {
    const canonical = canonicalRedeemCode(rawCode);
    if (canonical.length !== 18 || !canonical.startsWith("VP")) throw new Error("兑换码无效或不可用");
    const code = one(`
      SELECT c.*, b.status AS batch_status, b.name AS batch_name
      FROM redeem_codes c JOIN redeem_code_batches b ON b.id = c.batch_id
      WHERE c.code_hash = ?
    `, redeemCodeHash(canonical));
    if (!code || code.site_id !== session.site_id || code.status !== "UNUSED" || code.batch_status !== "ACTIVE") throw new Error("兑换码无效或不可用");
    const redeemedAt = now();
    run("UPDATE redeem_codes SET status = 'REDEEMED', redeemed_by_user_id = ?, redeemed_at = ? WHERE id = ?", session.user_id, redeemedAt, code.id);
    if (code.credit_type === "CASH") {
      run("UPDATE users SET wallet_cents = wallet_cents + ? WHERE id = ?", code.amount_cents, session.user_id);
      addLedger({ siteId: session.site_id, userId: session.user_id, bucket: "USER_WALLET", amountCents: code.amount_cents, eventType: "REDEEM_CODE", referenceId: code.id, note: `兑换码到账 · ${code.batch_name}` });
    } else {
      const grantId = id("bgr");
      const expiresAt = new Date(Date.now() + code.expires_in_days * 24 * 60 * 60 * 1000).toISOString();
      run("INSERT INTO bonus_grants (id, site_id, user_id, source_type, source_id, original_cents, remaining_cents, expires_at, created_at) VALUES (?, ?, ?, 'REDEEM_CODE', ?, ?, ?, ?, ?)",
        grantId, session.site_id, session.user_id, code.id, code.amount_cents, code.amount_cents, expiresAt, redeemedAt);
      addBonusLedger({ siteId: session.site_id, userId: session.user_id, grantId, amountCents: code.amount_cents, eventType: "REDEEM_CODE", referenceId: code.id, note: `兑换码赠送额度 · ${code.batch_name}` });
    }
    return { amount: money(code.amount_cents), creditType: code.credit_type, account: publicAccount(session) };
  });
}

function publicRechargePackage(item, vipActive = false) {
  const vipPriceCents = item.package_type === "CREDITS" ? item.vip_price_cents : null;
  const currentPriceCents = vipActive && vipPriceCents !== null ? vipPriceCents : item.price_cents;
  return {
    id: item.id,
    siteId: item.site_id,
    packageType: item.package_type,
    name: item.name,
    description: item.description,
    price: money(item.price_cents),
    vipPrice: vipPriceCents === null ? null : money(vipPriceCents),
    currentPrice: money(currentPriceCents),
    credit: money(item.credit_cents),
    durationDays: item.duration_days,
    enabled: Boolean(item.enabled),
    sortOrder: item.sort_order,
    createdAt: item.created_at,
    updatedAt: item.updated_at
  };
}

function listRechargePackages(siteId, { enabledOnly = false, vipActive = false } = {}) {
  siteOrThrow(siteId);
  const rows = enabledOnly
    ? all("SELECT * FROM recharge_packages WHERE site_id = ? AND enabled = 1 ORDER BY sort_order, created_at", siteId)
    : all("SELECT * FROM recharge_packages WHERE site_id = ? ORDER BY sort_order, created_at", siteId);
  return rows.map((item) => publicRechargePackage(item, vipActive));
}

function saveRechargePackage(payload) {
  const site = siteOrThrow(payload.siteId);
  const existing = payload.id ? one("SELECT * FROM recharge_packages WHERE id = ? AND site_id = ?", payload.id, site.id) : null;
  if (payload.id && !existing) throw new Error("充值套餐不存在");
  const packageType = payload.packageType === "VIP" ? "VIP" : "CREDITS";
  const name = String(payload.name || "").trim().slice(0, 60);
  const description = String(payload.description || "").trim().slice(0, 180);
  const priceCents = toCents(payload.price);
  const creditCents = toCents(payload.credit);
  const vipPriceCents = packageType === "CREDITS" ? toCents(payload.vipPrice) : null;
  const durationDays = packageType === "VIP" ? Math.trunc(Number(payload.durationDays)) : null;
  const sortOrder = Math.trunc(Number(payload.sortOrder || 0));
  if (name.length < 2) throw new Error("套餐名称至少需要 2 个字符");
  if (priceCents < 1 || priceCents > 100_000_000 || creditCents < 1 || creditCents > 100_000_000) throw new Error("套餐价格与额度需为 0.01-1000000");
  if (packageType === "CREDITS" && (vipPriceCents < 1 || vipPriceCents > priceCents)) throw new Error("VIP 价格需大于 0 且不能高于普通价格");
  if (packageType === "VIP" && (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650)) throw new Error("VIP 有效期需为 1-3650 天");
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10000) throw new Error("排序值需为 0-10000");
  const timestamp = now();
  const packageId = existing?.id || id("pkg");
  if (existing) {
    run("UPDATE recharge_packages SET package_type = ?, name = ?, description = ?, price_cents = ?, vip_price_cents = ?, credit_cents = ?, duration_days = ?, enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?",
      packageType, name, description, priceCents, vipPriceCents, creditCents, durationDays, payload.enabled === false ? 0 : 1, sortOrder, timestamp, packageId);
  } else {
    run("INSERT INTO recharge_packages (id, site_id, package_type, name, description, price_cents, vip_price_cents, credit_cents, duration_days, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      packageId, site.id, packageType, name, description, priceCents, vipPriceCents, creditCents, durationDays, payload.enabled === false ? 0 : 1, sortOrder, timestamp, timestamp);
  }
  return publicRechargePackage(one("SELECT * FROM recharge_packages WHERE id = ?", packageId));
}

function createPackageOrder(session, payload) {
  return transaction(() => {
    const user = userOrThrow(session.user_id, session.site_id);
    const site = siteOrThrow(session.site_id);
    const item = one("SELECT * FROM recharge_packages WHERE id = ? AND site_id = ? AND enabled = 1", payload.packageId, site.id);
    if (!item) throw new Error("充值套餐不存在或已下架");
    const vipActive = Boolean(user.vip_expires_at && user.vip_expires_at > now());
    const amountCents = item.package_type === "CREDITS" && vipActive ? item.vip_price_cents : item.price_cents;
    const provider = String(payload.provider || "MANUAL").toUpperCase();
    if (provider !== "MANUAL" && !one("SELECT id FROM payment_channels WHERE site_id = ? AND provider = ? AND enabled = 1", site.id, provider)) throw new Error("当前站点未启用所选支付渠道");
    const orderId = id("ord");
    const orderType = item.package_type === "VIP" ? "VIP_PURCHASE" : "CREDIT_PACKAGE";
    const metadata = { packageId: item.id, packageName: item.name, packageType: item.package_type, durationDays: item.duration_days, vipPriceApplied: item.package_type === "CREDITS" && vipActive };
    run("INSERT INTO payment_orders (id, order_type, payer_site_id, target_site_id, target_user_id, amount_cents, credit_cents, provider, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      orderId, orderType, site.id, site.id, user.id, amountCents, item.credit_cents, provider, JSON.stringify(metadata), now());
    return { id: orderId, orderType, packageName: item.name, amount: money(amountCents), credit: money(item.credit_cents), provider, status: "PENDING", vipPriceApplied: metadata.vipPriceApplied };
  });
}

function rateLimit(req, limit = 180, scope = "global") {
  const trustProxy = process.env.TRUST_PROXY === "1";
  const forwarded = trustProxy ? String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() : "";
  const address = forwarded || req.socket.remoteAddress || "unknown";
  const key = `${scope}:${address}:${Math.floor(Date.now() / 60_000)}`;
  const count = (requestWindows.get(key) || 0) + 1;
  requestWindows.set(key, count);
  if (requestWindows.size > 2_000) {
    const currentWindow = String(Math.floor(Date.now() / 60_000));
    for (const item of requestWindows.keys()) if (!item.endsWith(currentWindow)) requestWindows.delete(item);
  }
  return count <= limit;
}

function requireJson(req) {
  if (req.method === "POST" && !String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    throw new Error("请求必须使用 application/json");
  }
}

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
}

function body(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) reject(new Error("请求内容过大"));
    });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error("请求 JSON 无效")); }
    });
  });
}

function formBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 100_000) reject(new Error("支付回调内容过大"));
    });
    req.on("end", () => {
      try {
        const params = new URLSearchParams(raw);
        resolve(Object.fromEntries([...params.entries()].map(([key, value]) => [key, String(value)])));
      } catch { reject(new Error("支付回调格式无效")); }
    });
  });
}

function one(sql, ...params) {
  return db.prepare(sql).get(...params);
}

function all(sql, ...params) {
  return db.prepare(sql).all(...params);
}

function run(sql, ...params) {
  return db.prepare(sql).run(...params);
}

function transaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function addLedger({ siteId, userId = null, bucket, amountCents, eventType, referenceId, note = "" }) {
  run(
    "INSERT INTO ledger_entries (id, site_id, user_id, bucket, amount_cents, event_type, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id("led"), siteId, userId, bucket, amountCents, eventType, referenceId, note, now()
  );
}

function addBonusLedger({ siteId, userId, grantId = null, amountCents, eventType, referenceId, note = "" }) {
  run(
    "INSERT INTO bonus_ledger_entries (id, site_id, user_id, grant_id, event_type, amount_cents, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id("bled"), siteId, userId, grantId, eventType, amountCents, referenceId, note, now()
  );
}

function awardMarketingBonus({ siteId, userId, amountCents, sourceType, eventType, referenceId, expiresAt, note }) {
  const existing = one("SELECT grant_id AS grantId FROM bonus_ledger_entries WHERE site_id = ? AND user_id = ? AND event_type = ? AND reference_id = ?", siteId, userId, eventType, referenceId);
  if (existing) return { repeated: true, grantId: existing.grantId, amountCents: 0, expiresAt };
  if (!Number.isInteger(amountCents) || amountCents <= 0) return { repeated: false, grantId: null, amountCents: 0, expiresAt };
  const grantId = id("bgr");
  run(
    "INSERT INTO bonus_grants (id, site_id, user_id, source_type, source_id, original_cents, remaining_cents, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    grantId, siteId, userId, sourceType, referenceId, amountCents, amountCents, expiresAt, now()
  );
  addBonusLedger({ siteId, userId, grantId, amountCents, eventType, referenceId, note });
  return { repeated: false, grantId, amountCents, expiresAt };
}

function referralCodeForUser(userId, siteId) {
  const user = userOrThrow(userId, siteId);
  if (user.referral_code) return user.referral_code;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = `VP${crypto.randomBytes(6).toString("base64url").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 10)}`;
    if (code.length < 10 || one("SELECT id FROM users WHERE referral_code = ?", code)) continue;
    run("UPDATE users SET referral_code = ? WHERE id = ? AND site_id = ?", code, user.id, siteId);
    return code;
  }
  throw new Error("邀请码生成失败，请重试");
}

function referralSummary(userId, siteId) {
  const code = referralCodeForUser(userId, siteId);
  const completed = one("SELECT COUNT(*) AS count FROM referral_bindings WHERE site_id = ? AND inviter_user_id = ?", siteId, userId).count;
  return { code, completedCount: completed };
}

function referralInviterForCode(siteId, code) {
  const normalized = String(code || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{8,24}$/.test(normalized)) throw new Error("邀请码格式无效");
  const inviter = one("SELECT * FROM users WHERE site_id = ? AND referral_code = ? AND status = 'ACTIVE'", siteId, normalized);
  if (!inviter) throw new Error("邀请码无效或已失效");
  return inviter;
}

function bindReferral({ siteId, inviteeId, code }) {
  const invitee = userOrThrow(inviteeId, siteId);
  if (one("SELECT id FROM referral_bindings WHERE site_id = ? AND invitee_user_id = ?", siteId, invitee.id)) throw new Error("该用户已经绑定过邀请码");
  const inviter = referralInviterForCode(siteId, code);
  if (inviter.id === invitee.id) throw new Error("不能使用自己的邀请码");
  const bindingId = id("ref");
  const timestamp = now();
  run("INSERT INTO referral_bindings (id, site_id, inviter_user_id, invitee_user_id, referral_code, created_at) VALUES (?, ?, ?, ?, ?, ?)", bindingId, siteId, inviter.id, invitee.id, inviter.referral_code, timestamp);
  const activity = effectiveMarketingActivity(siteId, "REFERRAL");
  if (!activity.effective) return { id: bindingId, inviterGrantId: null, inviteeGrantId: null };
  const expiresDays = marketingInteger(activity.config.expiresDays, "邀请奖励有效期");
  const expiresAt = new Date(Date.now() + expiresDays * 24 * 60 * 60 * 1000).toISOString();
  const inviterAward = awardMarketingBonus({ siteId, userId: inviter.id, amountCents: toCents(activity.config.inviterCredit), sourceType: "REFERRAL", eventType: "REFERRAL_INVITER_BONUS", referenceId: `referral:${bindingId}:inviter`, expiresAt, note: "邀请注册奖励" });
  const inviteeAward = awardMarketingBonus({ siteId, userId: invitee.id, amountCents: toCents(activity.config.newUserCredit), sourceType: "REFERRAL", eventType: "REFERRAL_NEW_USER_BONUS", referenceId: `referral:${bindingId}:invitee`, expiresAt, note: "受邀注册奖励" });
  run("UPDATE referral_bindings SET inviter_grant_id = ?, invitee_grant_id = ? WHERE id = ?", inviterAward.grantId, inviteeAward.grantId, bindingId);
  return { id: bindingId, inviterGrantId: inviterAward.grantId, inviteeGrantId: inviteeAward.grantId };
}

function applyFirstTopupBonus(order) {
  if (!order.target_user_id || !["VIP_PURCHASE", "CREDIT_PACKAGE"].includes(order.order_type)) return null;
  const previous = one("SELECT id FROM payment_orders WHERE target_user_id = ? AND target_site_id = ? AND status = 'PAID' AND order_type IN ('VIP_PURCHASE', 'CREDIT_PACKAGE') LIMIT 1", order.target_user_id, order.target_site_id);
  if (previous) return null;
  const activity = effectiveMarketingActivity(order.target_site_id, "FIRST_TOPUP");
  if (!activity.effective) return null;
  if (order.amount_cents < toCents(activity.config.minimumOrderAmount)) return null;
  const bonusCents = toCents(activity.config.bonusCredit);
  const expiresDays = marketingInteger(activity.config.expiresDays, "首充赠送有效期");
  const expiresAt = new Date(Date.now() + expiresDays * 24 * 60 * 60 * 1000).toISOString();
  return awardMarketingBonus({ siteId: order.target_site_id, userId: order.target_user_id, amountCents: bonusCents, sourceType: "FIRST_TOPUP", eventType: "FIRST_TOPUP_BONUS", referenceId: `first-topup:${order.id}`, expiresAt, note: "首充赠送额度" });
}

function availableBonusCents(userId, siteId, timestamp = now()) {
  return one("SELECT COALESCE(SUM(remaining_cents), 0) AS cents FROM bonus_grants WHERE user_id = ? AND site_id = ? AND remaining_cents > 0 AND expires_at > ?", userId, siteId, timestamp).cents;
}

function consumeBonusCredits({ userId, siteId, amountCents, referenceId, note }) {
  let remaining = amountCents;
  let consumed = 0;
  const timestamp = now();
  const grants = all("SELECT * FROM bonus_grants WHERE user_id = ? AND site_id = ? AND remaining_cents > 0 AND expires_at > ? ORDER BY expires_at, created_at", userId, siteId, timestamp);
  for (const grant of grants) {
    if (remaining <= 0) break;
    const debit = Math.min(remaining, grant.remaining_cents);
    run("UPDATE bonus_grants SET remaining_cents = remaining_cents - ? WHERE id = ?", debit, grant.id);
    addBonusLedger({ siteId, userId, grantId: grant.id, amountCents: -debit, eventType: "MODEL_USAGE", referenceId, note });
    remaining -= debit;
    consumed += debit;
  }
  return consumed;
}

function siteOrThrow(siteId) {
  const site = one("SELECT * FROM sites WHERE id = ?", siteId);
  if (!site) throw new Error("站点不存在");
  return site;
}

function userOrThrow(userId, siteId) {
  const user = one("SELECT * FROM users WHERE id = ? AND site_id = ?", userId, siteId);
  if (!user) throw new Error("用户不属于该站点");
  return user;
}

function rootSite(site) {
  return siteOrThrow(site.root_site_id);
}

function hostnameFor(parent, slug) {
  const rootNode = rootSite(parent);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(slug)) throw new Error("域名前缀只能使用小写字母、数字和连字符");
  const reserved = new Set(["www", "api", "admin", "app", "root", "mail", "status"]);
  if (reserved.has(slug)) throw new Error("该域名前缀为保留词");
  return `${slug}.${rootNode.hostname}`;
}

function priceFor(siteId, modelId) {
  const price = one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", siteId, modelId);
  if (!price || !price.enabled) throw new Error("该站点未上架此模型");
  return price;
}

const DEFAULT_RETAIL_MULTIPLIER_MILLI = 1300;
const DEFAULT_CHILD_MULTIPLIER_MILLI = 1150;

function multiplierMilli(value, label) {
  const number = Number(value);
  const milli = Math.round(number * 1000);
  if (!Number.isFinite(number) || number < 0.01 || number > 100 || Math.abs(number * 1000 - milli) > 1e-7) {
    throw new Error(`${label}必须是 0.010 到 100.000 之间、最多三位小数的数字`);
  }
  return milli;
}

function legacyMultiplierMilli(inputPrice, outputPrice, baseInput, baseOutput, fallback = 1000) {
  const ratio = baseInput > 0 ? inputPrice / baseInput : baseOutput > 0 ? outputPrice / baseOutput : null;
  if (!Number.isFinite(ratio) || ratio <= 0) return fallback;
  return Math.max(10, Math.min(100_000, Math.round(ratio * 1000)));
}

function modelPriceBase(siteId, modelId) {
  const site = siteOrThrow(siteId);
  if (site.parent_site_id) {
    const parentPrice = one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", site.parent_site_id, modelId);
    if (parentPrice) {
      return {
        inputCents: parentPrice.child_input_cents_per_million,
        outputCents: parentPrice.child_output_cents_per_million,
        source: "UPSTREAM"
      };
    }
  }
  const model = one("SELECT * FROM model_catalog WHERE id = ?", modelId);
  if (!model) throw new Error("模型目录不存在");
  return {
    inputCents: model.official_input_cents_per_million,
    outputCents: model.official_output_cents_per_million,
    source: "OFFICIAL"
  };
}

function calculatedModelPrices(base, retailMultiplierMilli, childMultiplierMilli) {
  return {
    retailInput: Math.round((base.inputCents * retailMultiplierMilli) / 1000),
    retailOutput: Math.round((base.outputCents * retailMultiplierMilli) / 1000),
    childInput: Math.round((base.inputCents * childMultiplierMilli) / 1000),
    childOutput: Math.round((base.outputCents * childMultiplierMilli) / 1000)
  };
}

function recalculateModelPrice(siteId, modelId) {
  const price = one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", siteId, modelId);
  if (!price) return null;
  const calculated = calculatedModelPrices(modelPriceBase(siteId, modelId), price.retail_multiplier_milli, price.child_multiplier_milli);
  run(`UPDATE model_prices
    SET retail_input_cents_per_million = ?, retail_output_cents_per_million = ?, child_input_cents_per_million = ?, child_output_cents_per_million = ?
    WHERE site_id = ? AND model_id = ?`,
    calculated.retailInput, calculated.retailOutput, calculated.childInput, calculated.childOutput, siteId, modelId);
  return one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", siteId, modelId);
}

function recalculateModelPriceTree(siteId, modelId) {
  const tree = all(`
    WITH RECURSIVE descendants AS (
      SELECT id, 0 AS depth FROM sites WHERE id = ?
      UNION ALL
      SELECT s.id, descendants.depth + 1 FROM sites s JOIN descendants ON s.parent_site_id = descendants.id
    ) SELECT id FROM descendants ORDER BY depth
  `, siteId);
  for (const node of tree) recalculateModelPrice(node.id, modelId);
}

function publicModelPrice(price) {
  const base = modelPriceBase(price.site_id, price.model_id);
  return {
    ...price,
    retail_multiplier: price.retail_multiplier_milli / 1000,
    child_multiplier: price.child_multiplier_milli / 1000,
    base_source: base.source,
    base_input: money(base.inputCents),
    base_output: money(base.outputCents),
    retail_input: money(price.retail_input_cents_per_million),
    retail_output: money(price.retail_output_cents_per_million),
    child_input: money(price.child_input_cents_per_million),
    child_output: money(price.child_output_cents_per_million),
    pricing_ready: base.inputCents > 0 || base.outputCents > 0
  };
}

function ensureModelPrice(siteId, modelId) {
  const existing = one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", siteId, modelId);
  if (existing) return existing;
  const calculated = calculatedModelPrices(modelPriceBase(siteId, modelId), DEFAULT_RETAIL_MULTIPLIER_MILLI, DEFAULT_CHILD_MULTIPLIER_MILLI);
  run(`INSERT INTO model_prices
    (id, site_id, model_id, retail_input_cents_per_million, retail_output_cents_per_million, child_input_cents_per_million, child_output_cents_per_million, retail_multiplier_milli, child_multiplier_milli)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id("price"), siteId, modelId, calculated.retailInput, calculated.retailOutput, calculated.childInput, calculated.childOutput,
    DEFAULT_RETAIL_MULTIPLIER_MILLI, DEFAULT_CHILD_MULTIPLIER_MILLI);
  return one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", siteId, modelId);
}

function ensureModelPricesForTree(siteId, modelId) {
  const tree = all(`
    WITH RECURSIVE descendants AS (
      SELECT id, parent_site_id, 0 AS depth FROM sites WHERE id = ?
      UNION ALL
      SELECT s.id, s.parent_site_id, descendants.depth + 1 FROM sites s JOIN descendants ON s.parent_site_id = descendants.id
    ) SELECT id FROM descendants ORDER BY depth
  `, siteId);
  for (const node of tree) ensureModelPrice(node.id, modelId);
}

function tokenCost(inputTokens, outputTokens, inputRate, outputRate) {
  return Math.ceil((inputTokens * inputRate) / 1_000_000) + Math.ceil((outputTokens * outputRate) / 1_000_000);
}

const DEFAULT_PROJECT_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>我的新项目</title>
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; color: #17201d; background: #f5f6f2; font-family: Arial, sans-serif; }
      main { display: grid; min-height: 100vh; place-content: center; padding: 48px; }
      section { max-width: 680px; }
      p { color: #54836f; font-size: 12px; font-weight: 700; letter-spacing: 1.4px; text-transform: uppercase; }
      h1 { margin: 18px 0; font: 400 clamp(42px, 8vw, 82px)/.95 Georgia, serif; letter-spacing: 0; }
      span { display: block; max-width: 430px; color: #66736d; font-size: 17px; line-height: 1.6; }
    </style>
  </head>
  <body><main><section><p>Vibeport project</p><h1>从这里开始创造。</h1><span>在左侧编辑 index.html，右侧预览会实时更新。</span></section></main></body>
</html>`;

const PROJECT_TEMPLATES = {
  blank: { id: "blank", name: "空白项目", description: "从最干净的页面开始创作", files: [{ path: "index.html", language: "html", content: DEFAULT_PROJECT_HTML }] },
  landing: { id: "landing", name: "产品落地页", description: "适合产品介绍、活动与转化页面", files: [{ path: "index.html", language: "html", content: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nova</title><style>body{margin:0;background:#0b1020;color:#f6f7fb;font:16px system-ui}main{max-width:1000px;margin:auto;padding:30px}.nav{display:flex;justify-content:space-between}.tag{color:#a99cff;font-size:12px;letter-spacing:.12em}.hero{padding:110px 0;text-align:center}.hero h1{font-size:clamp(52px,10vw,108px);line-height:.9;letter-spacing:-.08em;margin:22px 0}.hero p{max-width:520px;margin:auto;color:#b9c3d5;line-height:1.7}.cta{display:inline-block;margin-top:28px;padding:13px 19px;border-radius:10px;background:#8b7cff;color:#fff;text-decoration:none}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.card{padding:22px;border:1px solid #27314b;border-radius:14px;background:#10182a}.card p{color:#9ba8bd;font-size:14px;line-height:1.6}</style><body><main><nav class="nav"><b>NOVA</b><span class="tag">CREATE DIFFERENTLY</span></nav><section class="hero"><span class="tag">AI CREATIVE PLATFORM</span><h1>把想法，<br>变成现实。</h1><p>从第一句话开始，快速构建属于你的产品体验。</p><a class="cta" href="#features">开始探索 →</a></section><section class="grid" id="features"><article class="card"><b>极速构建</b><p>从灵感到可运行页面，只需要一次对话。</p></article><article class="card"><b>即时预览</b><p>每一次修改都能立即看到真实效果。</p></article><article class="card"><b>自由迭代</b><p>文件、版本和 AI 上下文始终在同一个空间。</p></article></section></main></body></html>` }] },
  portfolio: { id: "portfolio", name: "个人作品集", description: "展示作品、能力与个人介绍", files: [{ path: "index.html", language: "html", content: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>我的作品集</title><style>body{margin:0;background:#f5f4ef;color:#18181b;font:16px Arial}main{max-width:1040px;margin:auto;padding:32px}.top{display:flex;justify-content:space-between}.hero{padding:100px 0 60px}.hero h1{max-width:800px;font-size:clamp(48px,8vw,88px);letter-spacing:-.07em;line-height:.95;margin:0}.hero p{max-width:440px;color:#5f625e;line-height:1.7}.works{display:grid;grid-template-columns:1fr 1fr;gap:18px}.work{min-height:260px;padding:24px;display:flex;flex-direction:column;justify-content:end;border-radius:14px;background:#202720;color:#fff}.work:nth-child(2){background:#b4d8e5;color:#163039}.work:nth-child(3){background:#edbc92;color:#3a2518}.work small{opacity:.65}.work h2{margin:7px 0;font-size:28px}</style><body><main><header class="top"><b>YOUR NAME</b><span>设计 · 开发 · 创意</span></header><section class="hero"><h1>为有想法的品牌，做有温度的数字体验。</h1><p>这里替换成你的简介，继续交给 AI 调整内容、排版与交互。</p></section><section class="works"><article class="work"><small>品牌网站 / 2026</small><h2>North Studio</h2></article><article class="work"><small>产品体验 / 2026</small><h2>Focus App</h2></article><article class="work"><small>交互实验 / 2025</small><h2>Signal</h2></article></section></main></body></html>` }] },
  game: { id: "game", name: "点击小游戏", description: "带交互逻辑的可运行小游戏", files: [{ path: "index.html", language: "html", content: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>星光捕手</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at top,#30306e,#0d1027);color:#fff;font-family:system-ui}.game{text-align:center}.score{font-size:14px;letter-spacing:.12em;color:#bdb9ff}.star{width:140px;height:140px;margin:26px;border:0;border-radius:50%;background:#fff0a7;color:#503d00;font-size:58px;cursor:pointer;box-shadow:0 0 50px #fff1a7;transition:.12s}.star:active{transform:scale(.88)}button{padding:10px 14px;border:1px solid #7772cf;border-radius:8px;color:#fff;background:transparent;cursor:pointer}</style><body><main class="game"><p class="score">SCORE <b id="score">0</b></p><h1>捕捉星光</h1><p>点击星星，获得尽可能多的分数。</p><button class="star" id="star">✦</button><br><button id="restart">重新开始</button></main><script>let score=0;const out=document.querySelector('#score'),star=document.querySelector('#star');star.onclick=()=>{score++;out.textContent=score;star.style.transform='translate('+((Math.random()-.5)*120)+'px,'+((Math.random()-.5)*80)+'px)'};document.querySelector('#restart').onclick=()=>{score=0;out.textContent=0;star.style.transform=''}</script></body></html>` }] }
};

function projectTemplate(templateId) { return PROJECT_TEMPLATES[String(templateId || "blank")] || PROJECT_TEMPLATES.blank; }

function projectForUser(userSession, projectId) {
  const project = one("SELECT * FROM projects WHERE id = ? AND user_id = ? AND site_id = ?", projectId, userSession.user_id, userSession.site_id);
  if (!project) throw httpError(404, "项目不存在或无权访问");
  return project;
}

function projectPayload(project) {
  const files = all("SELECT id, path, content, language, sort_order AS sortOrder, updated_at AS updatedAt FROM project_files WHERE project_id = ? ORDER BY sort_order, path", project.id);
  const versions = all("SELECT id, label, created_at AS createdAt FROM project_versions WHERE project_id = ? ORDER BY created_at DESC LIMIT 20", project.id);
  return { id: project.id, name: project.name, description: project.description || "", coverUrl: project.cover_url || "", updatedAt: project.updated_at, isPublic: Boolean(project.is_public), publishedAt: project.published_at, remixSourceProjectId: project.remix_source_project_id, files, versions };
}

function publicProjectPayload(project, files = null) {
  return {
    id: project.id,
    name: project.name,
    description: project.description || "",
    coverUrl: project.cover_url || "",
    updatedAt: project.updated_at,
    publishedAt: project.published_at,
    author: project.author_name || "Vibeport 创作者",
    siteName: project.site_name || "Vibeport 社区",
    remixCount: Number(project.remix_count || 0),
    files: files || []
  };
}

function projectSnapshotFiles(projectId) {
  return all("SELECT path, content, language FROM project_files WHERE project_id = ? ORDER BY sort_order, path", projectId);
}

function createProjectVersion(projectId, label, timestamp = now()) {
  run("INSERT INTO project_versions (id, project_id, label, files_json, created_at) VALUES (?, ?, ?, ?, ?)", id("version"), projectId, label, JSON.stringify(projectSnapshotFiles(projectId)), timestamp);
}

function snapshotFilesForRestore(files) {
  if (!Array.isArray(files) || !files.length || files.length > 100) throw new Error("版本快照内容无效");
  const paths = new Set();
  let totalSize = 0;
  return files.map((file, index) => {
    const filePath = normalizeGeneratedPath(file?.path);
    const content = String(file?.content || "");
    if (paths.has(filePath) || content.length > 500_000) throw new Error("版本快照包含不安全的文件");
    paths.add(filePath);
    totalSize += content.length;
    if (totalSize > 1_000_000) throw new Error("版本快照内容过大");
    return { path: filePath, content, language: String(file?.language || "").slice(0, 20) || languageForPath(filePath), sortOrder: index };
  });
}

function restoreProjectVersion(project, versionId) {
  return transaction(() => {
    const version = one("SELECT * FROM project_versions WHERE id = ? AND project_id = ?", versionId, project.id);
    if (!version) throw httpError(404, "版本不存在或无权访问");
    let snapshot;
    try { snapshot = snapshotFilesForRestore(JSON.parse(version.files_json)); }
    catch (error) { throw new Error(error.message || "版本快照无法恢复"); }
    const timestamp = now();
    createProjectVersion(project.id, `回滚前快照 ${new Date().toLocaleString("zh-CN")}`, timestamp);
    run("DELETE FROM project_files WHERE project_id = ?", project.id);
    for (const file of snapshot) {
      run("INSERT INTO project_files (id, project_id, path, content, language, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id("file"), project.id, file.path, file.content, file.language, file.sortOrder, timestamp, timestamp);
    }
    run("UPDATE projects SET updated_at = ? WHERE id = ?", timestamp, project.id);
    return { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)), restoredVersion: { id: version.id, label: version.label } };
  });
}

function ensureWorkspace(userSession) {
  let project = one("SELECT * FROM projects WHERE user_id = ? AND site_id = ? ORDER BY updated_at DESC LIMIT 1", userSession.user_id, userSession.site_id);
  if (project) return project;
  const timestamp = now();
  const projectId = id("project");
  run("INSERT INTO projects (id, site_id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", projectId, userSession.site_id, userSession.user_id, "我的第一个项目", timestamp, timestamp);
  run("INSERT INTO project_files (id, project_id, path, content, language, sort_order, created_at, updated_at) VALUES (?, ?, 'index.html', ?, 'html', 0, ?, ?)", id("file"), projectId, DEFAULT_PROJECT_HTML, timestamp, timestamp);
  return one("SELECT * FROM projects WHERE id = ?", projectId);
}

function workspacePayload(userSession) {
  ensureWorkspace(userSession);
  const projects = all("SELECT * FROM projects WHERE user_id = ? AND site_id = ? ORDER BY updated_at DESC", userSession.user_id, userSession.site_id);
  return { projects: projects.map((project) => projectPayload(project)) };
}

function workspaceModelCandidates(siteId) {
  const rows = all(`
    WITH RECURSIVE ancestors(id, parent_site_id, depth) AS (
      SELECT id, parent_site_id, 0 FROM sites WHERE id = ?
      UNION ALL
      SELECT s.id, s.parent_site_id, ancestors.depth + 1 FROM sites s JOIN ancestors ON s.id = ancestors.parent_site_id
    )
    SELECT r.catalog_model_id AS model_id, m.display_name, r.context_window, c.id AS channel_id,
      c.priority, c.weight, ancestors.depth
    FROM ai_channel_model_routes r
    JOIN ai_channels c ON c.id = r.channel_id
    JOIN model_catalog m ON m.id = r.catalog_model_id
    JOIN ancestors ON ancestors.id = c.site_id
    JOIN model_prices p ON p.site_id = ? AND p.model_id = r.catalog_model_id
    WHERE r.enabled = 1 AND c.status = 'ACTIVE' AND m.enabled = 1 AND p.enabled = 1
      AND (p.retail_input_cents_per_million > 0 OR p.retail_output_cents_per_million > 0)
    ORDER BY ancestors.depth, c.priority, r.sort_order, r.display_name
  `, siteId, siteId);
  const models = new Map();
  for (const row of rows) {
    if (!models.has(row.model_id)) models.set(row.model_id, {
      id: row.model_id,
      displayName: row.display_name,
      contextWindow: row.context_window
    });
  }
  return { rows, models: [...models.values()] };
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || "").length / 4));
}

function generationContext(project) {
  const files = all("SELECT path, content, language FROM project_files WHERE project_id = ? ORDER BY sort_order, path", project.id);
  const context = files.map((file) => `FILE: ${file.path}\n${file.content}`).join("\n\n");
  if (context.length > 180_000) throw new Error("项目文件过大，请先拆分或删除不需要的文件后再生成");
  return { files, context };
}

function normalizeGeneratedPath(value) {
  const filePath = String(value || "").trim().replaceAll("\\", "/");
  if (!filePath || filePath.length > 160 || filePath.startsWith("/") || filePath.includes("..") || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(filePath)) {
    throw new Error("AI 返回了不安全的文件路径");
  }
  if (!/\.(html|css|js|json|md|txt)$/i.test(filePath)) throw new Error("AI 返回了不支持的文件类型");
  return filePath;
}

function projectCoverUrl(value) {
  const coverUrl = String(value || "").trim();
  if (!coverUrl) return "";
  if (coverUrl.length > 1000) throw new Error("项目封面地址不能超过 1000 个字符");
  try {
    const parsed = new URL(coverUrl);
    if (parsed.protocol !== "https:") throw new Error("项目封面仅支持 HTTPS 图片地址");
    return parsed.toString();
  } catch {
    throw new Error("请输入有效的 HTTPS 项目封面地址");
  }
}

function parseGeneratedFiles(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error("AI 未按要求返回可应用的文件 JSON，请重试"); }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.files) || !parsed.files.length || parsed.files.length > 8) {
    throw new Error("AI 返回的文件变更无效");
  }
  const paths = new Set();
  let totalSize = 0;
  const files = parsed.files.map((file) => {
    const filePath = normalizeGeneratedPath(file?.path);
    const content = String(file?.content || "");
    if (paths.has(filePath) || content.length > 300_000) throw new Error("AI 返回了重复或过大的文件");
    paths.add(filePath);
    totalSize += content.length;
    return { path: filePath, content, language: String(file?.language || "").slice(0, 20) || languageForPath(filePath) };
  });
  if (totalSize > 500_000) throw new Error("AI 返回的文件总量过大");
  return { summary: String(parsed.summary || "已应用文件变更").trim().slice(0, 500) || "已应用文件变更", files };
}

function languageForPath(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return extension === ".html" ? "html" : extension === ".css" ? "css" : extension === ".js" ? "javascript" : extension === ".json" ? "json" : "text";
}

function routeAttempts(siteId, modelId) {
  const candidates = workspaceModelCandidates(siteId).rows.filter((row) => row.model_id === modelId);
  if (!candidates.length) throw new Error("当前站点没有可调用的该模型渠道");
  const grouped = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.depth}:${candidate.priority}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(candidate);
  }
  const ordered = [];
  for (const group of grouped.values()) {
    const totalWeight = group.reduce((sum, item) => sum + Math.max(1, item.weight), 0);
    let pick = crypto.randomInt(totalWeight);
    let selected = group[0];
    for (const item of group) {
      pick -= Math.max(1, item.weight);
      if (pick < 0) { selected = item; break; }
    }
    ordered.push(selected, ...group.filter((item) => item !== selected));
  }
  return ordered.map((row) => ({ ...row, channel: one("SELECT * FROM ai_channels WHERE id = ?", row.channel_id), route: one("SELECT * FROM ai_channel_model_routes WHERE channel_id = ? AND catalog_model_id = ? AND enabled = 1 ORDER BY sort_order LIMIT 1", row.channel_id, modelId) }));
}

function reserveGeneration({ userSession, project, modelId, prompt }) {
  return transaction(() => {
    const site = siteOrThrow(userSession.site_id);
    if (site.status !== "ACTIVE") throw new Error("当前站点已暂停服务");
    const model = one("SELECT * FROM model_catalog WHERE id = ? AND enabled = 1", modelId);
    if (!model) throw new Error("模型不可用");
    const attempts = routeAttempts(site.id, model.id);
    const route = attempts[0];
    const context = generationContext(project);
    const inputTokens = estimateTokens(`${prompt}\n${context.context}`);
    const availableOutputTokens = Number(route.context_window || 0) - inputTokens;
    if (availableOutputTokens < 128) throw new Error("当前项目上下文已超过所选模型的可用窗口，请减少文件内容或选择更大上下文模型");
    const maxOutputTokens = Math.min(4096, availableOutputTokens);
    const retail = priceFor(site.id, model.id);
    const reservedUserCents = tokenCost(inputTokens, maxOutputTokens, retail.retail_input_cents_per_million, retail.retail_output_cents_per_million);
    if (reservedUserCents < 1) throw new Error("该模型尚未配置可用价格");
    const user = userOrThrow(userSession.user_id, site.id);
    const reservedElsewhere = one("SELECT COALESCE(SUM(reserved_user_cents), 0) AS cents FROM generation_tasks WHERE user_id = ? AND site_id = ? AND status = 'RESERVED'", user.id, site.id).cents;
    if (user.wallet_cents + availableBonusCents(user.id, site.id) - reservedElsewhere < reservedUserCents) throw new Error("可用额度不足，无法预留本次生成预算");

    const settlementReserves = [];
    let current = site;
    while (current.parent_site_id) {
      const parent = siteOrThrow(current.parent_site_id);
      if (parent.status !== "ACTIVE") throw new Error(`上级站点 ${parent.hostname} 已暂停`);
      const parentPrice = priceFor(parent.id, model.id);
      const amount = tokenCost(inputTokens, maxOutputTokens, parentPrice.child_input_cents_per_million, parentPrice.child_output_cents_per_million);
      if (current.service_balance_cents - current.service_reserved_cents < amount) throw new Error(`站点 ${current.hostname} 的上级服务余额不足`);
      settlementReserves.push({ siteId: current.id, cents: amount });
      current = parent;
    }
    const officialAmount = tokenCost(inputTokens, maxOutputTokens, model.official_input_cents_per_million, model.official_output_cents_per_million);
    if (current.service_balance_cents - current.service_reserved_cents < officialAmount) throw new Error("主代理官方服务余额不足");
    settlementReserves.push({ siteId: current.id, cents: officialAmount });
    for (const item of settlementReserves) run("UPDATE sites SET service_reserved_cents = service_reserved_cents + ?, updated_at = ? WHERE id = ?", item.cents, now(), item.siteId);
    const taskId = id("gen");
    run("INSERT INTO generation_tasks (id, project_id, site_id, user_id, model_id, channel_id, prompt, reserved_user_cents, settlement_reserves_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?)", taskId, project.id, site.id, user.id, model.id, route.channel_id, prompt, reservedUserCents, JSON.stringify(settlementReserves), now());
    return { taskId, model, attempts, context, inputTokens, maxOutputTokens, reservedUserCents, settlementReserves };
  });
}

function releaseGenerationReservation(taskId, settlementReserves, status, fields = {}) {
  return transaction(() => {
    const task = one("SELECT * FROM generation_tasks WHERE id = ?", taskId);
    if (!task || task.status !== "RESERVED") return;
    for (const item of settlementReserves) run("UPDATE sites SET service_reserved_cents = MAX(0, service_reserved_cents - ?), updated_at = ? WHERE id = ?", item.cents, now(), item.siteId);
    run("UPDATE generation_tasks SET status = ?, error_message = ?, input_tokens = ?, output_tokens = ?, usage_record_id = ?, completed_at = ? WHERE id = ?", status, fields.error || null, fields.inputTokens ?? null, fields.outputTokens ?? null, fields.usageRecordId || null, now(), taskId);
  });
}

function releaseStaleGenerationReservations() {
  const threshold = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const stale = all("SELECT id, settlement_reserves_json FROM generation_tasks WHERE status = 'RESERVED' AND created_at < ?", threshold);
  for (const task of stale) {
    let reserves = [];
    try { reserves = JSON.parse(task.settlement_reserves_json || "[]"); } catch {}
    releaseGenerationReservation(task.id, Array.isArray(reserves) ? reserves : [], "CANCELLED", { error: "服务重启后自动释放超时生成预留" });
  }
}

function upstreamHeaders(channel, apiKey) {
  const headers = { Accept: "application/json", "Content-Type": "application/json", "User-Agent": normalizedUserAgent(channel.user_agent) };
  if (channel.provider === "ANTHROPIC") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (channel.provider === "AZURE_OPENAI") headers["api-key"] = apiKey;
  else headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function generatedTextFromResponse(payload, format) {
  if (format === "CHAT_COMPLETIONS") {
    const content = payload?.choices?.[0]?.message?.content || "";
    return Array.isArray(content) ? content.map((item) => item?.text || "").join("") : content;
  }
  if (format === "ANTHROPIC_MESSAGES") return (payload?.content || []).filter((item) => item.type === "text").map((item) => item.text).join("");
  if (typeof payload?.output_text === "string") return payload.output_text;
  return (payload?.output || []).flatMap((item) => item.content || []).filter((item) => item.type === "output_text" || item.type === "text").map((item) => item.text || "").join("");
}

function externalMessages(payload) {
  if (!Array.isArray(payload.messages) || !payload.messages.length || payload.messages.length > 100) throw new Error("messages 必须是 1 到 100 条消息");
  const messages = payload.messages.map((message) => {
    const role = String(message?.role || "");
    if (!["system", "developer", "user", "assistant"].includes(role)) throw new Error("消息角色不受支持");
    const content = Array.isArray(message?.content)
      ? message.content.filter((item) => item?.type === "text" || item?.type === "input_text").map((item) => item.text || "").join("")
      : String(message?.content || "");
    if (!content || content.length > 100_000) throw new Error("消息内容无效或过大");
    return { role, content };
  });
  return messages;
}

function publicModelForRequest(siteId, requestedModel) {
  const requested = String(requestedModel || "").trim();
  const candidates = workspaceModelCandidates(siteId).models;
  const model = candidates.find((item) => item.id === requested) || candidates.find((item) => item.displayName.toLowerCase() === requested.toLowerCase());
  if (!model) throw new Error("该模型未在当前站点上架或没有可用渠道");
  return model;
}

function assertExternalUsageBudget(siteId, userId, modelId, inputTokens, outputTokens) {
  const site = siteOrThrow(siteId);
  const user = userOrThrow(userId, site.id);
  const model = one("SELECT * FROM model_catalog WHERE id = ? AND enabled = 1", modelId);
  if (!model) throw new Error("模型不可用");
  const retail = priceFor(site.id, model.id);
  const userCharge = tokenCost(inputTokens, outputTokens, retail.retail_input_cents_per_million, retail.retail_output_cents_per_million);
  if (userCharge < 1) throw new Error("该模型尚未配置可用价格");
  if (user.wallet_cents + availableBonusCents(user.id, site.id) < userCharge) throw new Error("用户额度不足");
  let current = site;
  while (current.parent_site_id) {
    const parent = siteOrThrow(current.parent_site_id);
    if (parent.status !== "ACTIVE") throw new Error(`上级站点 ${parent.hostname} 已暂停`);
    const parentPrice = priceFor(parent.id, model.id);
    const amount = tokenCost(inputTokens, outputTokens, parentPrice.child_input_cents_per_million, parentPrice.child_output_cents_per_million);
    if (current.service_balance_cents - current.service_reserved_cents < amount) throw new Error(`站点 ${current.hostname} 的上级服务余额不足`);
    current = parent;
  }
  const officialAmount = tokenCost(inputTokens, outputTokens, model.official_input_cents_per_million, model.official_output_cents_per_million);
  if (current.service_balance_cents - current.service_reserved_cents < officialAmount) throw new Error("主代理官方服务余额不足");
}

async function externalChatFromRoute({ attempt, messages, maxOutputTokens, temperature }) {
  const channel = attempt.channel;
  if (!channel || channel.status !== "ACTIVE") throw new Error("候选渠道不可用");
  await assertSafeUpstream(channel.base_url);
  const apiKey = String(decryptConfig(channel.credentials_ciphertext).apiKeys?.[0] || "");
  if (!apiKey) throw new Error("渠道未配置 API Key");
  const format = AI_UPSTREAM_FORMATS.has(channel.upstream_format) ? channel.upstream_format : "CHAT_COMPLETIONS";
  const endpoint = `${channel.base_url}/${format === "ANTHROPIC_MESSAGES" ? "messages" : format === "CHAT_COMPLETIONS" ? "chat/completions" : "responses"}`;
  const system = messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => message.content).join("\n\n");
  const dialogue = messages.filter((message) => message.role !== "system" && message.role !== "developer");
  let requestPayload;
  if (format === "ANTHROPIC_MESSAGES") requestPayload = { model: attempt.route.upstream_model_id, max_tokens: maxOutputTokens, ...(system ? { system } : {}), messages: dialogue.map((message) => ({ role: message.role === "assistant" ? "assistant" : "user", content: message.content })) };
  else if (format === "RESPONSES") requestPayload = { model: attempt.route.upstream_model_id, max_output_tokens: maxOutputTokens, temperature, input: messages.map((message) => ({ role: message.role === "developer" ? "system" : message.role, content: message.content })) };
  else requestPayload = { model: attempt.route.upstream_model_id, max_tokens: maxOutputTokens, temperature, stream: false, messages };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(Math.max(channel.timeout_ms, 1000), 60_000));
  try {
    const response = await fetch(endpoint, { method: "POST", headers: upstreamHeaders(channel, apiKey), body: JSON.stringify(requestPayload), signal: controller.signal, redirect: "error" });
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error("上游响应过大");
    if (!response.ok) throw new Error(`上游调用返回 HTTP ${response.status}`);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error("上游未返回有效 JSON"); }
    const text = generatedTextFromResponse(parsed, format);
    if (!text) throw new Error("上游未返回文本内容");
    const usage = parsed.usage || {};
    return { text, inputTokens: Math.max(1, Math.trunc(usage.input_tokens || usage.prompt_tokens || estimateTokens(JSON.stringify(messages)))), outputTokens: Math.max(1, Math.trunc(usage.output_tokens || usage.completion_tokens || estimateTokens(text))) };
  } finally { clearTimeout(timer); }
}

function externalRequestContext(tokenSession, payload) {
  const model = publicModelForRequest(tokenSession.site_id, payload.model);
  const messages = externalMessages(payload);
  const attempts = routeAttempts(tokenSession.site_id, model.id);
  const maxOutputTokens = Math.min(Math.max(Math.trunc(Number(payload.max_tokens ?? payload.max_completion_tokens ?? 1024)), 1), Math.max(1, Number(attempts[0].context_window || 4096) - estimateTokens(JSON.stringify(messages))));
  const temperature = Number(payload.temperature);
  const safeTemperature = Number.isFinite(temperature) ? Math.min(Math.max(temperature, 0), 2) : 0.7;
  const inputTokens = estimateTokens(JSON.stringify(messages));
  assertExternalUsageBudget(tokenSession.site_id, tokenSession.user_id, model.id, inputTokens, maxOutputTokens);
  return { tokenSession, payload, model, messages, attempts, maxOutputTokens, safeTemperature, inputTokens };
}

async function proxyExternalChatCompletion(tokenSession, payload) {
  const context = externalRequestContext(tokenSession, payload);
  const { model, messages, attempts, maxOutputTokens, safeTemperature } = context;
  let response;
  let lastError;
  for (const attempt of attempts) {
    try { response = await externalChatFromRoute({ attempt, messages, maxOutputTokens, temperature: safeTemperature }); break; }
    catch (error) { lastError = error; }
  }
  if (!response) throw lastError || new Error("没有可用渠道");
  const settlement = settleUsage({ siteId: tokenSession.site_id, userId: tokenSession.user_id, modelId: model.id, inputTokens: response.inputTokens, outputTokens: response.outputTokens });
  return {
    id: `chatcmpl_${crypto.randomUUID().replaceAll("-", "")}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: model.id,
    choices: [{ index: 0, message: { role: "assistant", content: response.text }, finish_reason: "stop" }],
    usage: { prompt_tokens: response.inputTokens, completion_tokens: response.outputTokens, total_tokens: response.inputTokens + response.outputTokens },
    vibeport: { usage_id: settlement.usageId }
  };
}

function streamUsage(payload, fallbackInputTokens, fallbackOutputText) {
  const usage = payload?.usage || payload?.response?.usage || {};
  const inputTokens = Math.max(1, Math.trunc(Number(usage.input_tokens || usage.prompt_tokens || usage.inputTokens)) || fallbackInputTokens);
  const outputTokens = Math.max(1, Math.trunc(Number(usage.output_tokens || usage.completion_tokens || usage.outputTokens)) || estimateTokens(fallbackOutputText));
  return { inputTokens, outputTokens };
}

function streamTextFromEvent(payload, format) {
  if (!payload || typeof payload !== "object") return "";
  if (format === "CHAT_COMPLETIONS") {
    const delta = payload.choices?.[0]?.delta;
    if (typeof delta?.content === "string") return delta.content;
    const message = payload.choices?.[0]?.message;
    return typeof message?.content === "string" ? message.content : "";
  }
  if (format === "ANTHROPIC_MESSAGES") {
    return payload.type === "content_block_delta" && typeof payload.delta?.text === "string" ? payload.delta.text : "";
  }
  if (payload.type === "response.output_text.delta" && typeof payload.delta === "string") return payload.delta;
  if (typeof payload.output_text === "string") return payload.output_text;
  return "";
}

function streamFinishReason(payload, format) {
  if (format === "CHAT_COMPLETIONS") return payload?.choices?.[0]?.finish_reason || null;
  if (format === "ANTHROPIC_MESSAGES") return payload?.type === "message_delta" ? (payload.delta?.stop_reason || null) : null;
  return payload?.type === "response.completed" || payload?.type === "response.done" ? "stop" : null;
}

function sseWrite(res, value, state) {
  if (state.closed || res.destroyed) return;
  try { res.write(`data: ${JSON.stringify(value)}\n\n`); } catch { state.closed = true; }
}

function sseDone(res, state) {
  if (state.closed || res.destroyed) return;
  try { res.write("data: [DONE]\n\n"); } catch { state.closed = true; }
}

async function externalStreamFromRoute({ attempt, messages, maxOutputTokens, temperature, fallbackInputTokens, onText }) {
  const channel = attempt.channel;
  if (!channel || channel.status !== "ACTIVE") throw new Error("鍊欓€夋笭閬撲笉鍙敤");
  await assertSafeUpstream(channel.base_url);
  const apiKey = String(decryptConfig(channel.credentials_ciphertext).apiKeys?.[0] || "");
  if (!apiKey) throw new Error("娓犻亾鏈厤缃?API Key");
  const format = AI_UPSTREAM_FORMATS.has(channel.upstream_format) ? channel.upstream_format : "CHAT_COMPLETIONS";
  const endpoint = `${channel.base_url}/${format === "ANTHROPIC_MESSAGES" ? "messages" : format === "CHAT_COMPLETIONS" ? "chat/completions" : "responses"}`;
  const system = messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => message.content).join("\n\n");
  const dialogue = messages.filter((message) => message.role !== "system" && message.role !== "developer");
  let requestPayload;
  if (format === "ANTHROPIC_MESSAGES") requestPayload = { model: attempt.route.upstream_model_id, max_tokens: maxOutputTokens, stream: true, ...(system ? { system } : {}), messages: dialogue.map((message) => ({ role: message.role === "assistant" ? "assistant" : "user", content: message.content })) };
  else if (format === "RESPONSES") requestPayload = { model: attempt.route.upstream_model_id, max_output_tokens: maxOutputTokens, temperature, stream: true, input: messages.map((message) => ({ role: message.role === "developer" ? "system" : message.role, content: message.content })) };
  else requestPayload = { model: attempt.route.upstream_model_id, max_tokens: maxOutputTokens, temperature, stream: true, stream_options: { include_usage: true }, messages };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(Math.max(channel.timeout_ms, 1000), 120_000));
  try {
    const response = await fetch(endpoint, { method: "POST", headers: { ...upstreamHeaders(channel, apiKey), Accept: "text/event-stream, application/json" }, body: JSON.stringify(requestPayload), signal: controller.signal, redirect: "error" });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`涓婃父璋冪敤杩斿洖 HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 200)}` : ""}`);
    }
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    let fullText = "";
    let usage = null;
    let finishReason = null;
    const emit = (parsed) => {
      const text = streamTextFromEvent(parsed, format);
      if (text) { fullText += text; onText(text); }
      if (parsed?.usage || parsed?.response?.usage) usage = streamUsage(parsed, fallbackInputTokens, fullText);
      finishReason = streamFinishReason(parsed, format) || finishReason;
    };
    if (!response.body || !contentType.includes("text/event-stream")) {
      const raw = await response.text();
      let parsed;
      try { parsed = JSON.parse(raw); } catch { throw new Error("涓婃父鏈繑鍥炴湁鏁堢殑 SSE 鎴?JSON"); }
      emit(parsed);
      const finalUsage = usage || { inputTokens: fallbackInputTokens, outputTokens: estimateTokens(fullText) };
      return { text: fullText, finishReason: finishReason || "stop", inputTokens: finalUsage.inputTokens, outputTokens: finalUsage.outputTokens };
    }
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      for (const event of events) {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!data || data === "[DONE]") continue;
        try { emit(JSON.parse(data)); } catch { /* Ignore malformed upstream events. */ }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const data = buffer.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data && data !== "[DONE]") { try { emit(JSON.parse(data)); } catch {} }
    }
    const finalUsage = usage || { inputTokens: fallbackInputTokens, outputTokens: estimateTokens(fullText) };
    return { text: fullText, finishReason: finishReason || "stop", inputTokens: finalUsage.inputTokens, outputTokens: finalUsage.outputTokens };
  } finally { clearTimeout(timer); }
}

async function streamExternalChatCompletion(context, res) {
  const { tokenSession, model, messages, attempts, maxOutputTokens, safeTemperature, inputTokens } = context;
  const completionId = `chatcmpl_${crypto.randomUUID().replaceAll("-", "")}`;
  const created = Math.floor(Date.now() / 1000);
  const state = { closed: false };
  let started = false;
  res.on("close", () => { state.closed = true; });
  sseWrite(res, { id: completionId, object: "chat.completion.chunk", created, model: model.id, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] }, state);
  let result;
  let lastError;
  for (const attempt of attempts) {
    try {
      result = await externalStreamFromRoute({ attempt, messages, maxOutputTokens, temperature: safeTemperature, fallbackInputTokens: inputTokens, onText: (text) => { started = true; sseWrite(res, { id: completionId, object: "chat.completion.chunk", created, model: model.id, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }, state); } });
      break;
    } catch (error) { lastError = error; if (started) break; }
  }
  if (!result || !result.text) {
    if (!state.closed) { sseWrite(res, { error: { message: lastError?.message || "娌℃湁鍙敤娓犻亾", type: "upstream_error" } }, state); sseDone(res, state); }
    return;
  }
  const actualInput = result.inputTokens || inputTokens;
  const actualOutput = result.outputTokens || estimateTokens(result.text);
  const settlement = settleUsage({ siteId: tokenSession.site_id, userId: tokenSession.user_id, modelId: model.id, inputTokens: actualInput, outputTokens: actualOutput });
  sseWrite(res, { id: completionId, object: "chat.completion.chunk", created, model: model.id, choices: [{ index: 0, delta: {}, finish_reason: result.finishReason || "stop" }], usage: { prompt_tokens: actualInput, completion_tokens: actualOutput, total_tokens: actualInput + actualOutput }, vibeport: { usage_id: settlement.usageId } }, state);
  sseDone(res, state);
}

async function generateFromRoute({ attempt, prompt, context, maxOutputTokens }) {
  const channel = attempt.channel;
  if (!channel || channel.status !== "ACTIVE") throw new Error("候选渠道不可用");
  await assertSafeUpstream(channel.base_url);
  const apiKey = String(decryptConfig(channel.credentials_ciphertext).apiKeys?.[0] || "");
  if (!apiKey) throw new Error("渠道未配置 API Key");
  const format = AI_UPSTREAM_FORMATS.has(channel.upstream_format) ? channel.upstream_format : "CHAT_COMPLETIONS";
  const instruction = "你是 Vibeport 项目生成器。根据用户需求修改项目文件。只返回合法 JSON，不要 Markdown。格式：{\\\"summary\\\":\\\"简短说明\\\",\\\"files\\\":[{\\\"path\\\":\\\"index.html\\\",\\\"language\\\":\\\"html\\\",\\\"content\\\":\\\"完整文件内容\\\"}]}。每个文件必须给出完整内容；最多 8 个文件；只能修改 html、css、js、json、md、txt 文件。";
  const userContent = `用户需求：${prompt}\n\n当前项目：\n${context}`;
  let endpoint = `${channel.base_url}/${format === "ANTHROPIC_MESSAGES" ? "messages" : format === "CHAT_COMPLETIONS" ? "chat/completions" : "responses"}`;
  let payload;
  if (format === "ANTHROPIC_MESSAGES") payload = { model: attempt.route.upstream_model_id, max_tokens: maxOutputTokens, system: instruction, messages: [{ role: "user", content: userContent }] };
  else if (format === "CHAT_COMPLETIONS") payload = { model: attempt.route.upstream_model_id, temperature: 0.2, max_tokens: maxOutputTokens, response_format: { type: "json_object" }, messages: [{ role: "system", content: instruction }, { role: "user", content: userContent }] };
  else payload = { model: attempt.route.upstream_model_id, max_output_tokens: maxOutputTokens, input: [{ role: "system", content: [{ type: "input_text", text: instruction }] }, { role: "user", content: [{ type: "input_text", text: userContent }] }] };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(Math.max(channel.timeout_ms, 1000), 60_000));
  try {
    const response = await fetch(endpoint, { method: "POST", headers: upstreamHeaders(channel, apiKey), body: JSON.stringify(payload), signal: controller.signal, redirect: "error" });
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error("上游响应过大");
    if (!response.ok) throw new Error(`上游生成请求返回 HTTP ${response.status}`);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error("上游未返回有效 JSON"); }
    const text = generatedTextFromResponse(parsed, format);
    const usage = parsed.usage || {};
    return { generated: parseGeneratedFiles(text), inputTokens: Math.max(1, Math.trunc(usage.input_tokens || usage.prompt_tokens || estimateTokens(userContent))), outputTokens: Math.max(1, Math.trunc(usage.output_tokens || usage.completion_tokens || estimateTokens(text))) };
  } finally { clearTimeout(timer); }
}

async function generateProject({ userSession, project, modelId, prompt }) {
  const reservation = reserveGeneration({ userSession, project, modelId, prompt });
  let lastError;
  let result;
  let chosen;
  try {
    for (const attempt of reservation.attempts) {
      try { result = await generateFromRoute({ attempt, prompt, context: reservation.context.context, maxOutputTokens: reservation.maxOutputTokens }); chosen = attempt; break; }
      catch (error) { lastError = error; }
    }
    if (!result) throw lastError || new Error("没有可用的生成渠道");
    const settlement = settleUsage({ siteId: userSession.site_id, userId: userSession.user_id, modelId, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    transaction(() => {
      const timestamp = now();
      for (const file of result.generated.files) {
        const existing = one("SELECT id FROM project_files WHERE project_id = ? AND path = ?", project.id, file.path);
        if (existing) run("UPDATE project_files SET content = ?, language = ?, updated_at = ? WHERE id = ?", file.content, file.language, timestamp, existing.id);
        else run("INSERT INTO project_files (id, project_id, path, content, language, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id("file"), project.id, file.path, file.content, file.language, all("SELECT id FROM project_files WHERE project_id = ?", project.id).length, timestamp, timestamp);
      }
      const snapshot = all("SELECT path, content, language FROM project_files WHERE project_id = ? ORDER BY sort_order, path", project.id);
      run("INSERT INTO project_versions (id, project_id, label, files_json, created_at) VALUES (?, ?, ?, ?, ?)", id("version"), project.id, `AI 生成：${result.generated.summary.slice(0, 40)}`, JSON.stringify(snapshot), timestamp);
      run("UPDATE projects SET updated_at = ? WHERE id = ?", timestamp, project.id);
    });
    releaseGenerationReservation(reservation.taskId, reservation.settlementReserves, "SUCCEEDED", { inputTokens: result.inputTokens, outputTokens: result.outputTokens, usageRecordId: settlement.usageId });
    return { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)), summary: result.generated.summary, settlement, model: reservation.model.display_name, channelId: chosen.channel_id };
  } catch (error) {
    releaseGenerationReservation(reservation.taskId, reservation.settlementReserves, "FAILED", { error: String(error.message || "生成失败").slice(0, 500) });
    throw error;
  }
}

function ensureDefaultRechargePackages(siteId) {
  if (one("SELECT id FROM recharge_packages WHERE site_id = ? LIMIT 1", siteId)) return;
  const timestamp = now();
  const templates = [
    ["VIP", "VIP 月卡", "30 天会员，包含当期专属额度", 29_00, null, 30_00, 30, 10],
    ["CREDITS", "50 额度包", "永久有效，VIP 购买享专属价格", 50_00, 45_00, 50_00, null, 20],
    ["CREDITS", "100 额度包", "永久有效，适合高频创作", 100_00, 88_00, 100_00, null, 30]
  ];
  for (const [type, name, description, price, vipPrice, credit, duration, sortOrder] of templates) {
    run("INSERT INTO recharge_packages (id, site_id, package_type, name, description, price_cents, vip_price_cents, credit_cents, duration_days, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
      id("pkg"), siteId, type, name, description, price, vipPrice, credit, duration, sortOrder, timestamp, timestamp);
  }
}

function init() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY,
      parent_site_id TEXT REFERENCES sites(id),
      root_site_id TEXT NOT NULL,
      hostname TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      node_type TEXT NOT NULL CHECK(node_type IN ('ROOT_AGENT', 'AGENT', 'STATION')),
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'SUSPENDED')) DEFAULT 'ACTIVE',
      trial_enabled INTEGER NOT NULL DEFAULT 1,
      trial_credit_cents INTEGER NOT NULL DEFAULT 100,
      trial_expires_hours INTEGER NOT NULL DEFAULT 24,
      checkin_enabled INTEGER NOT NULL DEFAULT 1,
      checkin_min_reward_cents INTEGER NOT NULL DEFAULT 100,
      checkin_max_reward_cents INTEGER NOT NULL DEFAULT 200,
      checkin_streak_bonus_percent INTEGER NOT NULL DEFAULT 10,
      checkin_streak_cap_days INTEGER NOT NULL DEFAULT 7,
      external_api_enabled INTEGER NOT NULL DEFAULT 1,
      email_verification_enabled INTEGER NOT NULL DEFAULT 0,
      email_allowlist TEXT NOT NULL DEFAULT '',
      smtp_config_ciphertext TEXT,
      auth_footer_html TEXT NOT NULL DEFAULT '',
      oauth_github_enabled INTEGER NOT NULL DEFAULT 0,
      oauth_github_ciphertext TEXT,
      oauth_google_enabled INTEGER NOT NULL DEFAULT 0,
      oauth_google_ciphertext TEXT,
      service_balance_cents INTEGER NOT NULL DEFAULT 0,
      service_reserved_cents INTEGER NOT NULL DEFAULT 0,
      agent_slots_total INTEGER NOT NULL DEFAULT 0,
      agent_slots_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id),
      email TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('SITE_OWNER', 'VIP', 'USER')),
      wallet_cents INTEGER NOT NULL DEFAULT 0,
      vip_expires_at TEXT,
      avatar_url TEXT,
      referral_code TEXT,
      pending_referral_code TEXT,
      email_verified_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(site_id, email)
    );
    CREATE TABLE IF NOT EXISTS marketing_activities (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      activity_type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      config_json TEXT NOT NULL DEFAULT '{}',
      starts_at TEXT,
      ends_at TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(site_id, activity_type)
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_activities_site ON marketing_activities(site_id, enabled, sort_order);
    CREATE TABLE IF NOT EXISTS referral_bindings (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      inviter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invitee_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      referral_code TEXT NOT NULL,
      inviter_grant_id TEXT REFERENCES bonus_grants(id) ON DELETE SET NULL,
      invitee_grant_id TEXT REFERENCES bonus_grants(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      UNIQUE(site_id, invitee_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_referral_bindings_inviter ON referral_bindings(site_id, inviter_user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token_prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id, site_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS management_accounts (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('SUPER_ADMIN', 'ADMIN')),
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'SUSPENDED')) DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_management_accounts_site ON management_accounts(site_id, role, status);
    CREATE TABLE IF NOT EXISTS model_catalog (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('OFFICIAL', 'AGENT')),
      official_input_cents_per_million INTEGER NOT NULL,
      official_output_cents_per_million INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS model_prices (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id),
      model_id TEXT NOT NULL REFERENCES model_catalog(id),
      retail_input_cents_per_million INTEGER NOT NULL,
      retail_output_cents_per_million INTEGER NOT NULL,
      child_input_cents_per_million INTEGER NOT NULL,
      child_output_cents_per_million INTEGER NOT NULL,
      retail_multiplier_milli INTEGER NOT NULL DEFAULT 1000,
      child_multiplier_milli INTEGER NOT NULL DEFAULT 1000,
      enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE(site_id, model_id)
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      remix_source_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      is_public INTEGER NOT NULL DEFAULT 0,
      published_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, site_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS project_files (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      content TEXT NOT NULL,
      language TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, path)
    );
    CREATE TABLE IF NOT EXISTS project_versions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      files_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      site_id TEXT NOT NULL REFERENCES sites(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      model_id TEXT NOT NULL REFERENCES model_catalog(id),
      channel_id TEXT REFERENCES ai_channels(id) ON DELETE SET NULL,
      prompt TEXT NOT NULL,
      reserved_user_cents INTEGER NOT NULL DEFAULT 0,
      settlement_reserves_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK(status IN ('RESERVED', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
      error_message TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      usage_record_id TEXT REFERENCES usage_records(id),
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_generation_tasks_user ON generation_tasks(user_id, site_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS payment_orders (
      id TEXT PRIMARY KEY,
      order_type TEXT NOT NULL CHECK(order_type IN ('USER_TOPUP', 'SERVICE_TOPUP', 'SITE_CREATION', 'AGENT_UPGRADE', 'VIP_PURCHASE', 'CREDIT_PACKAGE')),
      payer_site_id TEXT REFERENCES sites(id),
      target_site_id TEXT REFERENCES sites(id),
      target_user_id TEXT REFERENCES users(id),
      amount_cents INTEGER NOT NULL,
      credit_cents INTEGER NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'PAID', 'REFUNDED', 'CANCELLED')) DEFAULT 'PENDING',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      paid_at TEXT,
      provider_trade_id TEXT,
      callback_payload_json TEXT,
      callback_received_at TEXT
    );
    CREATE TABLE IF NOT EXISTS payment_channels (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id),
      provider TEXT NOT NULL CHECK(provider IN ('EPAY', 'CODEPAY', 'MANUAL')),
      display_name TEXT NOT NULL,
      merchant_ref TEXT NOT NULL,
      credentials_ciphertext TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(site_id, provider)
    );
    CREATE TABLE IF NOT EXISTS recharge_packages (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      package_type TEXT NOT NULL CHECK(package_type IN ('VIP', 'CREDITS')),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL,
      vip_price_cents INTEGER,
      credit_cents INTEGER NOT NULL,
      duration_days INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_recharge_packages_site ON recharge_packages(site_id, enabled, sort_order);
    CREATE TABLE IF NOT EXISTS ledger_entries (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id),
      user_id TEXT REFERENCES users(id),
      bucket TEXT NOT NULL CHECK(bucket IN ('USER_WALLET', 'SERVICE_BALANCE')),
      amount_cents INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      reference_id TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage_records (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      model_id TEXT NOT NULL REFERENCES model_catalog(id),
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      user_charge_cents INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS bonus_grants (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      original_cents INTEGER NOT NULL,
      remaining_cents INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bonus_grants_available ON bonus_grants(user_id, site_id, expires_at, remaining_cents);
    CREATE TABLE IF NOT EXISTS checkin_records (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      local_date TEXT NOT NULL,
      streak_days INTEGER NOT NULL,
      base_reward_cents INTEGER NOT NULL,
      multiplier_percent INTEGER NOT NULL,
      reward_cents INTEGER NOT NULL,
      grant_id TEXT NOT NULL REFERENCES bonus_grants(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, local_date)
    );
    CREATE INDEX IF NOT EXISTS idx_checkin_records_user ON checkin_records(user_id, local_date DESC);
    CREATE TABLE IF NOT EXISTS email_verifications (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON email_verifications(user_id, expires_at DESC);
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user ON password_reset_tokens(user_id, expires_at DESC);
    CREATE TABLE IF NOT EXISTS oauth_identities (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK(provider IN ('github', 'google')),
      provider_subject TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(site_id, provider, provider_subject)
    );
    CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities(user_id, site_id);
    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      scope TEXT NOT NULL CHECK(scope IN ('LOCAL', 'DESCENDANTS')) DEFAULT 'LOCAL',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_announcements_site ON announcements(site_id, enabled, updated_at DESC);
    CREATE TABLE IF NOT EXISTS bonus_ledger_entries (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      grant_id TEXT REFERENCES bonus_grants(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      reference_id TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bonus_ledger_user ON bonus_ledger_entries(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS redeem_code_batches (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      credit_type TEXT NOT NULL CHECK(credit_type IN ('CASH', 'GIFT')),
      amount_cents INTEGER NOT NULL,
      expires_in_days INTEGER,
      code_count INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'REVOKED')) DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_redeem_batches_site ON redeem_code_batches(site_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS redeem_codes (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL REFERENCES redeem_code_batches(id) ON DELETE CASCADE,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL UNIQUE,
      code_last4 TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      credit_type TEXT NOT NULL CHECK(credit_type IN ('CASH', 'GIFT')),
      expires_in_days INTEGER,
      status TEXT NOT NULL CHECK(status IN ('UNUSED', 'REDEEMED', 'REVOKED')) DEFAULT 'UNUSED',
      redeemed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      redeemed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_redeem_codes_batch ON redeem_codes(batch_id, status);
    CREATE INDEX IF NOT EXISTS idx_redeem_codes_site ON redeem_codes(site_id, status);
    CREATE TABLE IF NOT EXISTS ai_channels (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      base_url TEXT NOT NULL,
      credentials_ciphertext TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ACTIVE', 'DISABLED', 'DEGRADED')) DEFAULT 'DISABLED',
      priority INTEGER NOT NULL DEFAULT 10,
      weight INTEGER NOT NULL DEFAULT 100,
      timeout_ms INTEGER NOT NULL DEFAULT 60000,
      upstream_format TEXT NOT NULL DEFAULT 'RESPONSES',
      user_agent TEXT NOT NULL DEFAULT '${DEFAULT_AI_USER_AGENT}',
      discovered_models_json TEXT NOT NULL DEFAULT '[]',
      last_checked_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_channel_models (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES ai_channels(id) ON DELETE CASCADE,
      model_id TEXT NOT NULL REFERENCES model_catalog(id),
      upstream_model_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE(channel_id, model_id)
    );
    CREATE TABLE IF NOT EXISTS ai_channel_model_routes (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES ai_channels(id) ON DELETE CASCADE,
      catalog_model_id TEXT REFERENCES model_catalog(id) ON DELETE SET NULL,
      display_name TEXT NOT NULL,
      upstream_model_id TEXT NOT NULL,
      context_window INTEGER NOT NULL DEFAULT 128000,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_ai_channels_site ON ai_channels(site_id, status, priority);
    CREATE INDEX IF NOT EXISTS idx_ai_channel_routes_channel ON ai_channel_model_routes(channel_id, sort_order);
    CREATE TABLE IF NOT EXISTS license_client_state (
      id TEXT PRIMARY KEY,
      installation_public_key TEXT NOT NULL,
      installation_private_ciphertext TEXT NOT NULL,
      lease_key TEXT,
      lease_updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS commercial_license_activations (
      license_id TEXT PRIMARY KEY,
      hostname TEXT NOT NULL,
      installation_public_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
      activated_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      last_ip TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_license_activations_hostname ON commercial_license_activations(hostname, status);
  `);

  // Kept as migrations because the local prototype may already have a database file.
  const siteColumns = new Set(all("PRAGMA table_info(sites)").map((column) => column.name));
  if (!siteColumns.has("credit_label")) db.exec("ALTER TABLE sites ADD COLUMN credit_label TEXT NOT NULL DEFAULT '额度'");
  if (!siteColumns.has("credits_per_cny")) db.exec("ALTER TABLE sites ADD COLUMN credits_per_cny INTEGER NOT NULL DEFAULT 1");
  if (!siteColumns.has("trial_enabled")) db.exec("ALTER TABLE sites ADD COLUMN trial_enabled INTEGER NOT NULL DEFAULT 1");
  if (!siteColumns.has("trial_credit_cents")) db.exec("ALTER TABLE sites ADD COLUMN trial_credit_cents INTEGER NOT NULL DEFAULT 100");
  if (!siteColumns.has("trial_expires_hours")) db.exec("ALTER TABLE sites ADD COLUMN trial_expires_hours INTEGER NOT NULL DEFAULT 24");
  if (!siteColumns.has("checkin_enabled")) db.exec("ALTER TABLE sites ADD COLUMN checkin_enabled INTEGER NOT NULL DEFAULT 1");
  if (!siteColumns.has("checkin_min_reward_cents")) db.exec("ALTER TABLE sites ADD COLUMN checkin_min_reward_cents INTEGER NOT NULL DEFAULT 100");
  if (!siteColumns.has("checkin_max_reward_cents")) db.exec("ALTER TABLE sites ADD COLUMN checkin_max_reward_cents INTEGER NOT NULL DEFAULT 200");
  if (!siteColumns.has("checkin_streak_bonus_percent")) db.exec("ALTER TABLE sites ADD COLUMN checkin_streak_bonus_percent INTEGER NOT NULL DEFAULT 10");
  if (!siteColumns.has("checkin_streak_cap_days")) db.exec("ALTER TABLE sites ADD COLUMN checkin_streak_cap_days INTEGER NOT NULL DEFAULT 7");
  if (!siteColumns.has("external_api_enabled")) db.exec("ALTER TABLE sites ADD COLUMN external_api_enabled INTEGER NOT NULL DEFAULT 1");
  if (!siteColumns.has("email_verification_enabled")) db.exec("ALTER TABLE sites ADD COLUMN email_verification_enabled INTEGER NOT NULL DEFAULT 0");
  if (!siteColumns.has("email_allowlist")) db.exec("ALTER TABLE sites ADD COLUMN email_allowlist TEXT NOT NULL DEFAULT ''");
  if (!siteColumns.has("smtp_config_ciphertext")) db.exec("ALTER TABLE sites ADD COLUMN smtp_config_ciphertext TEXT");
  if (!siteColumns.has("auth_footer_html")) db.exec("ALTER TABLE sites ADD COLUMN auth_footer_html TEXT NOT NULL DEFAULT ''");
  if (!siteColumns.has("oauth_github_enabled")) db.exec("ALTER TABLE sites ADD COLUMN oauth_github_enabled INTEGER NOT NULL DEFAULT 0");
  if (!siteColumns.has("oauth_github_ciphertext")) db.exec("ALTER TABLE sites ADD COLUMN oauth_github_ciphertext TEXT");
  if (!siteColumns.has("oauth_google_enabled")) db.exec("ALTER TABLE sites ADD COLUMN oauth_google_enabled INTEGER NOT NULL DEFAULT 0");
  if (!siteColumns.has("oauth_google_ciphertext")) db.exec("ALTER TABLE sites ADD COLUMN oauth_google_ciphertext TEXT");
  const userColumns = new Set(all("PRAGMA table_info(users)").map((column) => column.name));
  if (!userColumns.has("password_hash")) db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT");
  if (!userColumns.has("status")) db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'");
  if (!userColumns.has("vip_expires_at")) db.exec("ALTER TABLE users ADD COLUMN vip_expires_at TEXT");
  if (!userColumns.has("avatar_url")) db.exec("ALTER TABLE users ADD COLUMN avatar_url TEXT");
  if (!userColumns.has("referral_code")) db.exec("ALTER TABLE users ADD COLUMN referral_code TEXT");
  if (!userColumns.has("pending_referral_code")) db.exec("ALTER TABLE users ADD COLUMN pending_referral_code TEXT");
  if (!userColumns.has("email_verified_at")) db.exec("ALTER TABLE users ADD COLUMN email_verified_at TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON users(referral_code) WHERE referral_code IS NOT NULL");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_bonus_ledger_idempotency ON bonus_ledger_entries(site_id, user_id, event_type, reference_id)");
  const projectColumns = new Set(all("PRAGMA table_info(projects)").map((column) => column.name));
  if (!projectColumns.has("remix_source_project_id")) db.exec("ALTER TABLE projects ADD COLUMN remix_source_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL");
  if (!projectColumns.has("description")) db.exec("ALTER TABLE projects ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  if (!projectColumns.has("cover_url")) db.exec("ALTER TABLE projects ADD COLUMN cover_url TEXT NOT NULL DEFAULT ''");
  if (!projectColumns.has("is_public")) db.exec("ALTER TABLE projects ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0");
  if (!projectColumns.has("published_at")) db.exec("ALTER TABLE projects ADD COLUMN published_at TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_projects_gallery ON projects(is_public, published_at DESC)");
  const modelPriceColumns = new Set(all("PRAGMA table_info(model_prices)").map((column) => column.name));
  const addRetailMultiplier = !modelPriceColumns.has("retail_multiplier_milli");
  const addChildMultiplier = !modelPriceColumns.has("child_multiplier_milli");
  if (addRetailMultiplier) db.exec("ALTER TABLE model_prices ADD COLUMN retail_multiplier_milli INTEGER NOT NULL DEFAULT 1000");
  if (addChildMultiplier) db.exec("ALTER TABLE model_prices ADD COLUMN child_multiplier_milli INTEGER NOT NULL DEFAULT 1000");
  if (addRetailMultiplier || addChildMultiplier) {
    const pricesByDepth = all(`
      WITH RECURSIVE site_depth(id, depth) AS (
        SELECT id, 0 FROM sites WHERE parent_site_id IS NULL
        UNION ALL
        SELECT s.id, site_depth.depth + 1 FROM sites s JOIN site_depth ON s.parent_site_id = site_depth.id
      )
      SELECT p.*, site_depth.depth FROM model_prices p JOIN site_depth ON site_depth.id = p.site_id ORDER BY site_depth.depth
    `);
    for (const price of pricesByDepth) {
      const base = modelPriceBase(price.site_id, price.model_id);
      const retailMultiplier = addRetailMultiplier
        ? legacyMultiplierMilli(price.retail_input_cents_per_million, price.retail_output_cents_per_million, base.inputCents, base.outputCents)
        : price.retail_multiplier_milli;
      const childMultiplier = addChildMultiplier
        ? legacyMultiplierMilli(price.child_input_cents_per_million, price.child_output_cents_per_million, base.inputCents, base.outputCents)
        : price.child_multiplier_milli;
      run("UPDATE model_prices SET retail_multiplier_milli = ?, child_multiplier_milli = ? WHERE id = ?", retailMultiplier, childMultiplier, price.id);
    }
  }
  const paymentOrdersSql = one("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payment_orders'")?.sql || "";
  if (!paymentOrdersSql.includes("VIP_PURCHASE")) {
    transaction(() => {
      db.exec(`
        CREATE TABLE payment_orders_new (
          id TEXT PRIMARY KEY,
          order_type TEXT NOT NULL CHECK(order_type IN ('USER_TOPUP', 'SERVICE_TOPUP', 'SITE_CREATION', 'AGENT_UPGRADE', 'VIP_PURCHASE', 'CREDIT_PACKAGE')),
          payer_site_id TEXT REFERENCES sites(id),
          target_site_id TEXT REFERENCES sites(id),
          target_user_id TEXT REFERENCES users(id),
          amount_cents INTEGER NOT NULL,
          credit_cents INTEGER NOT NULL,
          provider TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('PENDING', 'PAID', 'REFUNDED', 'CANCELLED')) DEFAULT 'PENDING',
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          paid_at TEXT
        );
        INSERT INTO payment_orders_new SELECT * FROM payment_orders;
        DROP TABLE payment_orders;
        ALTER TABLE payment_orders_new RENAME TO payment_orders;
      `);
    });
  }
  const paymentOrderColumns = new Set(all("PRAGMA table_info(payment_orders)").map((column) => column.name));
  if (!paymentOrderColumns.has("provider_trade_id")) db.exec("ALTER TABLE payment_orders ADD COLUMN provider_trade_id TEXT");
  if (!paymentOrderColumns.has("callback_payload_json")) db.exec("ALTER TABLE payment_orders ADD COLUMN callback_payload_json TEXT");
  if (!paymentOrderColumns.has("callback_received_at")) db.exec("ALTER TABLE payment_orders ADD COLUMN callback_received_at TEXT");
  const aiChannelColumns = new Set(all("PRAGMA table_info(ai_channels)").map((column) => column.name));
  if (!aiChannelColumns.has("upstream_format")) db.exec("ALTER TABLE ai_channels ADD COLUMN upstream_format TEXT NOT NULL DEFAULT 'RESPONSES'");
  if (!aiChannelColumns.has("user_agent")) db.exec(`ALTER TABLE ai_channels ADD COLUMN user_agent TEXT NOT NULL DEFAULT '${DEFAULT_AI_USER_AGENT}'`);
  if (!aiChannelColumns.has("discovered_models_json")) db.exec("ALTER TABLE ai_channels ADD COLUMN discovered_models_json TEXT NOT NULL DEFAULT '[]'");
  const generationTaskColumns = new Set(all("PRAGMA table_info(generation_tasks)").map((column) => column.name));
  if (!generationTaskColumns.has("settlement_reserves_json")) db.exec("ALTER TABLE generation_tasks ADD COLUMN settlement_reserves_json TEXT NOT NULL DEFAULT '[]'");

  const legacyMappings = all(`
    SELECT cm.*, m.display_name FROM ai_channel_models cm
    JOIN model_catalog m ON m.id = cm.model_id ORDER BY cm.channel_id, m.display_name
  `);
  const legacyOrder = new Map();
  for (const mapping of legacyMappings) {
    const sortOrder = legacyOrder.get(mapping.channel_id) || 0;
    if (!one("SELECT id FROM ai_channel_model_routes WHERE channel_id = ? AND catalog_model_id = ? AND upstream_model_id = ?", mapping.channel_id, mapping.model_id, mapping.upstream_model_id)) {
      run(`INSERT INTO ai_channel_model_routes (id, channel_id, catalog_model_id, display_name, upstream_model_id, context_window, enabled, sort_order)
        VALUES (?, ?, ?, ?, ?, 128000, ?, ?)`,
        id("acr"), mapping.channel_id, mapping.model_id, mapping.display_name, mapping.upstream_model_id, mapping.enabled, sortOrder);
    }
    legacyOrder.set(mapping.channel_id, sortOrder + 1);
  }
  if (legacyMappings.length) run("DELETE FROM ai_channel_models");

  if (!one("SELECT id FROM sites LIMIT 1")) {
    const created = now();
    const rootId = "site_root_agent";
    run(
      "INSERT INTO sites (id, parent_site_id, root_site_id, hostname, display_name, node_type, status, service_balance_cents, agent_slots_total, agent_slots_used, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, 'ROOT_AGENT', 'ACTIVE', ?, ?, 0, ?, ?)",
      rootId, rootId, "agent.example.com", "Demo 主代理", 100_000, 10, created, created
    );
    const stationId = "site_alpha";
    run(
      "INSERT INTO sites (id, parent_site_id, root_site_id, hostname, display_name, node_type, status, service_balance_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'STATION', 'ACTIVE', ?, ?, ?)",
      stationId, rootId, rootId, "alpha.agent.example.com", "Alpha 创作站", 10_000, created, created
    );
    run(
      "INSERT INTO users (id, site_id, email, display_name, role, wallet_cents, created_at) VALUES (?, ?, ?, ?, 'USER', ?, ?)",
      "user_alpha_demo", stationId, "demo@alpha.example", "演示用户", 5_000, created
    );
    run(
      "INSERT INTO model_catalog (id, display_name, source, official_input_cents_per_million, official_output_cents_per_million) VALUES ('model_gpt56', 'GPT-5.6', 'OFFICIAL', 60, 240), ('model_kimi3', 'Kimi-3', 'OFFICIAL', 40, 150), ('model_deepseekv4pro', 'DeepSeek-V4 Pro', 'OFFICIAL', 35, 120)"
    );
    const catalog = all("SELECT id, official_input_cents_per_million AS i, official_output_cents_per_million AS o FROM model_catalog");
    for (const model of catalog) {
      run(
        "INSERT INTO model_prices (id, site_id, model_id, retail_input_cents_per_million, retail_output_cents_per_million, child_input_cents_per_million, child_output_cents_per_million, retail_multiplier_milli, child_multiplier_milli) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id("price"), rootId, model.id, Math.round(model.i * 1.3), Math.round(model.o * 1.3), Math.round(model.i * 1.15), Math.round(model.o * 1.15), 1300, 1150
      );
      run(
        "INSERT INTO model_prices (id, site_id, model_id, retail_input_cents_per_million, retail_output_cents_per_million, child_input_cents_per_million, child_output_cents_per_million, retail_multiplier_milli, child_multiplier_milli) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id("price"), stationId, model.id, Math.round(model.i * 1.15 * 1.3), Math.round(model.o * 1.15 * 1.3), Math.round(model.i * 1.15 * 1.15), Math.round(model.o * 1.15 * 1.15), 1300, 1150
      );
    }
    run(
      "INSERT INTO payment_channels (id, site_id, provider, display_name, merchant_ref, credentials_ciphertext, enabled, created_at, updated_at) VALUES (?, ?, 'MANUAL', '本地演示支付', 'demo', ?, 1, ?, ?)",
      id("pay"), rootId, encryptConfig({ note: "仅用于本地演示" }), created, created
    );
    addLedger({ siteId: rootId, bucket: "SERVICE_BALANCE", amountCents: 100_000, eventType: "SEED", referenceId: rootId, note: "主代理初始官方服务余额" });
    addLedger({ siteId: stationId, bucket: "SERVICE_BALANCE", amountCents: 10_000, eventType: "SEED", referenceId: stationId, note: "分站初始上级服务余额" });
    addLedger({ siteId: stationId, userId: "user_alpha_demo", bucket: "USER_WALLET", amountCents: 5_000, eventType: "SEED", referenceId: "user_alpha_demo", note: "演示用户初始额度" });
  }
  for (const site of all("SELECT id FROM sites")) ensureDefaultRechargePackages(site.id);
  for (const route of all(`SELECT r.id, r.display_name, c.site_id FROM ai_channel_model_routes r JOIN ai_channels c ON c.id = r.channel_id WHERE r.catalog_model_id IS NULL`)) {
    const normalizedName = String(route.display_name || "").trim().toLowerCase();
    if (!normalizedName) continue;
    const catalogModelId = `model_${crypto.createHash("sha256").update(`${route.site_id}\0${normalizedName}`).digest("hex").slice(0, 18)}`;
    if (!one("SELECT id FROM model_catalog WHERE id = ?", catalogModelId)) {
      run("INSERT INTO model_catalog (id, display_name, source, official_input_cents_per_million, official_output_cents_per_million, enabled) VALUES (?, ?, 'AGENT', 0, 0, 1)", catalogModelId, route.display_name);
    }
    ensureModelPricesForTree(route.site_id, catalogModelId);
    run("UPDATE ai_channel_model_routes SET catalog_model_id = ? WHERE id = ?", catalogModelId, route.id);
  }
  if (superAdminUsername && superAdminPassword && superAdminSiteId && one("SELECT id FROM sites WHERE id = ?", superAdminSiteId)) {
    if (superAdminPassword.length < 12) throw new Error("SUPER_ADMIN_PASSWORD 必须至少 12 位");
    const timestamp = now();
    if (!one("SELECT id FROM management_accounts WHERE username = ?", superAdminUsername)) {
      run("INSERT INTO management_accounts (id, site_id, username, display_name, role, password_hash, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'SUPER_ADMIN', ?, 'ACTIVE', ?, ?)",
        id("mgt"), superAdminSiteId, superAdminUsername, "演示超级管理员", passwordHash(superAdminPassword), timestamp, timestamp);
    }
  }
  if (!isProduction && one("SELECT id FROM sites WHERE id = 'site_alpha'") && !one("SELECT id FROM management_accounts WHERE username = 'stationadmin'")) {
    const timestamp = now();
    run("INSERT INTO management_accounts (id, site_id, username, display_name, role, password_hash, status, created_at, updated_at) VALUES (?, 'site_alpha', 'stationadmin', 'Alpha 分站管理员', 'ADMIN', ?, 'ACTIVE', ?, ?)",
      id("mgt"), passwordHash("vibeport-stationadmin"), timestamp, timestamp);
  }
}

function publicChannel(channel) {
  return {
    id: channel.id,
    siteId: channel.site_id,
    provider: channel.provider,
    displayName: channel.display_name,
    merchantRef: channel.merchant_ref.length > 4 ? `****${channel.merchant_ref.slice(-4)}` : channel.merchant_ref,
    enabled: Boolean(channel.enabled),
    updatedAt: channel.updated_at
  };
}

function publicAiChannel(channel) {
  let keyCount = 0;
  let discoveredModels = [];
  try {
    const config = decryptConfig(channel.credentials_ciphertext);
    keyCount = Array.isArray(config.apiKeys) ? config.apiKeys.length : 0;
  } catch {}
  try {
    const parsed = JSON.parse(channel.discovered_models_json || "[]");
    if (Array.isArray(parsed)) discoveredModels = parsed;
  } catch {}
  return {
    id: channel.id,
    siteId: channel.site_id,
    name: channel.name,
    provider: channel.provider,
    baseUrl: channel.base_url,
    keyCount,
    status: channel.status,
    priority: channel.priority,
    weight: channel.weight,
    timeoutMs: channel.timeout_ms,
    upstreamFormat: channel.upstream_format,
    userAgent: channel.user_agent,
    discoveredModels,
    lastCheckedAt: channel.last_checked_at,
    lastError: channel.last_error,
    updatedAt: channel.updated_at,
    models: all(`
      SELECT id AS routeId, catalog_model_id AS catalogModelId, display_name AS displayName,
        upstream_model_id AS upstreamModelId, context_window AS contextWindow, enabled
      FROM ai_channel_model_routes WHERE channel_id = ? ORDER BY sort_order, display_name
    `, channel.id).map((model) => ({ ...model, enabled: Boolean(model.enabled) }))
  };
}

function saveAiChannel(payload) {
  return transaction(() => {
    const site = siteOrThrow(payload.siteId);
    if (site.node_type === "STATION") throw new Error("普通分站不能直接配置 AI 上游渠道");
    const existing = payload.id ? one("SELECT * FROM ai_channels WHERE id = ? AND site_id = ?", payload.id, site.id) : null;
    if (payload.id && !existing) throw new Error("AI 渠道不存在");
    const name = String(payload.name || "").trim().slice(0, 60);
    if (name.length < 2) throw new Error("渠道名称至少需要 2 个字符");
    const provider = String(payload.provider || "OPENAI_COMPATIBLE").trim().toUpperCase().slice(0, 40);
    if (!AI_PROVIDER_TYPES.has(provider)) throw new Error("暂不支持该供应商类型");
    const upstreamFormat = String(payload.upstreamFormat || "RESPONSES").trim().toUpperCase();
    if (!AI_UPSTREAM_FORMATS.has(upstreamFormat)) throw new Error("暂不支持该上游协议格式");
    const userAgent = normalizedUserAgent(payload.userAgent);
    const baseUrl = normalizedBaseUrl(payload.baseUrl);
    const priority = Math.trunc(Number(payload.priority ?? 10));
    const weight = Math.trunc(Number(payload.weight ?? 100));
    const timeoutMs = Math.trunc(Number(payload.timeoutMs ?? 60_000));
    if (priority < 0 || priority > 1000 || weight < 1 || weight > 1000) throw new Error("优先级需为 0-1000，权重需为 1-1000");
    if (timeoutMs < 1000 || timeoutMs > 120_000) throw new Error("超时时间需为 1000-120000 毫秒");
    let encrypted = existing?.credentials_ciphertext;
    if (Array.isArray(payload.apiKeys)) {
      const apiKeys = [...new Set(payload.apiKeys.map((key) => String(key).trim()).filter(Boolean))];
      if (!apiKeys.length || apiKeys.length > 100 || apiKeys.some((key) => key.length > 500)) throw new Error("请提供 1-100 个有效 API Key");
      encrypted = encryptConfig({ apiKeys });
    }
    if (!encrypted) throw new Error("新渠道至少需要一个 API Key");
    let discoveredModelsJson = existing?.discovered_models_json || "[]";
    if (Array.isArray(payload.discoveredModels)) {
      const discoveredModels = [...new Set(payload.discoveredModels.map((model) => String(model).trim()).filter(Boolean))];
      if (discoveredModels.length > 2000 || discoveredModels.some((model) => model.length > 200)) throw new Error("渠道模型列表无效");
      discoveredModelsJson = JSON.stringify(discoveredModels);
    }
    const channelId = existing?.id || id("aic");
    const timestamp = now();
    if (existing) {
      run(`UPDATE ai_channels SET name = ?, provider = ?, base_url = ?, credentials_ciphertext = ?, status = ?, priority = ?, weight = ?, timeout_ms = ?, upstream_format = ?, user_agent = ?, discovered_models_json = ?, updated_at = ? WHERE id = ?`,
        name, provider, baseUrl, encrypted, payload.enabled === false ? "DISABLED" : "ACTIVE", priority, weight, timeoutMs, upstreamFormat, userAgent, discoveredModelsJson, timestamp, channelId);
    } else {
      run(`INSERT INTO ai_channels (id, site_id, name, provider, base_url, credentials_ciphertext, status, priority, weight, timeout_ms, upstream_format, user_agent, discovered_models_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        channelId, site.id, name, provider, baseUrl, encrypted, payload.enabled === false ? "DISABLED" : "ACTIVE", priority, weight, timeoutMs, upstreamFormat, userAgent, discoveredModelsJson, timestamp, timestamp);
    }
    if (Array.isArray(payload.models)) {
      if (payload.models.length > 500) throw new Error("单条渠道最多配置 500 个模型");
      const names = new Set();
      run("DELETE FROM ai_channel_model_routes WHERE channel_id = ?", channelId);
      for (const [sortOrder, item] of payload.models.entries()) {
        const displayName = String(item.displayName || "").trim().slice(0, 80);
        const upstreamModelId = String(item.upstreamModelId || "").trim().slice(0, 200);
        const contextWindow = Math.trunc(Number(item.contextWindow || 128000));
        const normalizedName = displayName.toLowerCase();
        if (!displayName || !upstreamModelId) throw new Error("每条模型映射都需要显示名称和实际请求模型");
        if (names.has(normalizedName)) throw new Error(`模型显示名称重复：${displayName}`);
        if (contextWindow < 1 || contextWindow > 10_000_000) throw new Error("上下文窗口需为 1-10000000");
        names.add(normalizedName);
        let catalogModelId = item.catalogModelId && one("SELECT id FROM model_catalog WHERE id = ?", String(item.catalogModelId)) ? String(item.catalogModelId) : null;
        if (!catalogModelId) {
          catalogModelId = `model_${crypto.createHash("sha256").update(`${site.id}\0${normalizedName}`).digest("hex").slice(0, 18)}`;
          if (!one("SELECT id FROM model_catalog WHERE id = ?", catalogModelId)) {
            run("INSERT INTO model_catalog (id, display_name, source, official_input_cents_per_million, official_output_cents_per_million, enabled) VALUES (?, ?, 'AGENT', 0, 0, 1)", catalogModelId, displayName);
          }
        }
        ensureModelPricesForTree(site.id, catalogModelId);
        run(`INSERT INTO ai_channel_model_routes (id, channel_id, catalog_model_id, display_name, upstream_model_id, context_window, enabled, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          id("acr"), channelId, catalogModelId, displayName, upstreamModelId, contextWindow, item.enabled === false ? 0 : 1, sortOrder);
      }
    }
    return publicAiChannel(one("SELECT * FROM ai_channels WHERE id = ?", channelId));
  });
}

async function checkAiChannel(channelId) {
  const channel = one("SELECT * FROM ai_channels WHERE id = ?", channelId);
  if (!channel) throw new Error("AI 渠道不存在");
  const checkedAt = now();
  try {
    const discovery = await discoverAiModels({ channelId });
    run("UPDATE ai_channels SET status = 'ACTIVE', last_checked_at = ?, last_error = NULL, updated_at = ? WHERE id = ?", checkedAt, checkedAt, channel.id);
    return { healthy: true, checkedAt, modelCount: discovery.count, latencyMs: discovery.latencyMs, channel: publicAiChannel(one("SELECT * FROM ai_channels WHERE id = ?", channel.id)) };
  } catch (error) {
    const message = error.name === "AbortError" ? "连接超时" : String(error.message || "健康检查失败").slice(0, 240);
    run("UPDATE ai_channels SET status = 'DEGRADED', last_checked_at = ?, last_error = ?, updated_at = ? WHERE id = ?", checkedAt, message, checkedAt, channel.id);
    return { healthy: false, checkedAt, error: message, channel: publicAiChannel(one("SELECT * FROM ai_channels WHERE id = ?", channel.id)) };
  }
}

function paymentReceiver(type, targetSite) {
  return type === "SERVICE_TOPUP" ? siteOrThrow(targetSite.parent_site_id) : targetSite;
}

function paymentGatewayUrl(value) {
  const parsed = new URL(String(value || "").trim());
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("支付网关地址必须是有效的 HTTP(S) 地址");
  if (isProduction && parsed.protocol !== "https:") throw new Error("生产环境支付网关必须使用 HTTPS");
  parsed.hash = "";
  return parsed.toString();
}

function publicOrigin(req) {
  const configured = String(process.env.PUBLIC_APP_URL || "").trim();
  if (configured) return normalizedBaseUrl(configured);
  if (isProduction) throw new Error("生产环境必须设置 PUBLIC_APP_URL，供支付回调使用");
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "127.0.0.1:4173").split(",")[0].trim();
  if (!/^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(host)) throw new Error("请求站点地址无效");
  const forwardedProto = process.env.TRUST_PROXY === "1" ? String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() : "";
  return `${forwardedProto === "https" || isProduction ? "https" : "http"}://${host}`;
}

function paymentSign(params, secret) {
  const query = Object.entries(params)
    .filter(([key, value]) => key !== "sign" && key !== "sign_type" && value !== undefined && value !== null && String(value) !== "")
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("&");
  return crypto.createHash("md5").update(`${query}${query ? "&" : ""}key=${secret}`, "utf8").digest("hex");
}

function samePaymentSignature(left, right) {
  const a = Buffer.from(String(left || "").toLowerCase());
  const b = Buffer.from(String(right || "").toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function enabledPaymentMethods(siteId) {
  return all("SELECT * FROM payment_channels WHERE site_id = ? AND enabled = 1 ORDER BY created_at", siteId)
    .filter((channel) => ["EPAY", "CODEPAY"].includes(channel.provider))
    .map((channel) => ({ provider: channel.provider, label: channel.display_name }));
}

function paymentChannelForOrder(order, { allowDisabled = false } = {}) {
  const targetSite = siteOrThrow(order.target_site_id);
  const receiver = paymentReceiver(order.order_type, targetSite);
  const channel = one(`SELECT * FROM payment_channels WHERE site_id = ? AND provider = ?${allowDisabled ? "" : " AND enabled = 1"}`, receiver.id, order.provider);
  if (!channel) throw new Error("收款站点未启用该支付渠道");
  return { channel, receiver };
}

function epayCheckout(order, req, paymentType = "alipay") {
  const { channel } = paymentChannelForOrder(order);
  const credentials = decryptConfig(channel.credentials_ciphertext);
  const apiUrl = paymentGatewayUrl(credentials.apiUrl);
  const secret = String(credentials.secret || "");
  if (!secret || secret.length > 500) throw new Error("易支付商户密钥无效");
  const type = String(paymentType || "alipay").trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,24}$/.test(type)) throw new Error("支付方式无效");
  const origin = publicOrigin(req);
  const params = {
    pid: channel.merchant_ref,
    type,
    out_trade_no: order.id,
    notify_url: `${origin}/api/payment/callback/epay`,
    return_url: `${origin}/account?payment=returned`,
    name: String(JSON.parse(order.metadata_json || "{}").packageName || "Vibeport 充值").slice(0, 80),
    money: money(order.amount_cents).toFixed(2)
  };
  const target = new URL(apiUrl);
  for (const [key, value] of Object.entries({ ...params, sign: paymentSign(params, secret), sign_type: "MD5" })) target.searchParams.set(key, value);
  return target.toString();
}

function codepayType(paymentType) {
  const type = String(paymentType || "alipay").trim().toLowerCase();
  const aliases = { alipay: "1", qqpay: "2", qq: "2", wxpay: "3", wechat: "3", wechatpay: "3" };
  const resolved = aliases[type] || type;
  if (!/^[1-3]$/.test(resolved)) throw new Error("码支付方式仅支持支付宝、QQ 或微信");
  return resolved;
}

function codepayCheckoutSignature(params, token) {
  return crypto.createHash("md5").update(`id=${params.id}&pay_id=${params.pay_id}&price=${params.price}&type=${params.type}&token=${token}`, "utf8").digest("hex");
}

function codepayCallbackSignature(params, token) {
  return crypto.createHash("md5").update(`pay_id=${params.pay_id || ""}&money=${params.money || ""}&price=${params.price || ""}&param=${params.param || ""}&pay_no=${params.pay_no || ""}&type=${params.type || ""}&token=${token}`, "utf8").digest("hex");
}

function codepayCheckout(order, req, paymentType = "alipay") {
  const { channel } = paymentChannelForOrder(order);
  const credentials = decryptConfig(channel.credentials_ciphertext);
  const apiUrl = paymentGatewayUrl(credentials.apiUrl);
  const token = String(credentials.secret || "");
  if (!token || token.length > 500) throw new Error("码支付 Token 无效");
  const type = codepayType(paymentType);
  const origin = publicOrigin(req);
  const params = {
    id: channel.merchant_ref,
    pay_id: order.id,
    price: money(order.amount_cents).toFixed(2),
    type,
    notify_url: `${origin}/api/payment/callback/codepay`,
    return_url: `${origin}/account?payment=returned`
  };
  const target = new URL(apiUrl);
  for (const [key, value] of Object.entries({ ...params, sign: codepayCheckoutSignature(params, token) })) target.searchParams.set(key, value);
  return target.toString();
}

function checkoutForUser(session, orderId, req, paymentType) {
  const order = one("SELECT * FROM payment_orders WHERE id = ? AND target_user_id = ? AND target_site_id = ?", orderId, session.user_id, session.site_id);
  if (!order) throw httpError(404, "充值订单不存在或无权访问");
  if (order.status !== "PENDING") throw new Error("当前订单不能继续支付");
  if (order.provider === "MANUAL") return { orderId: order.id, provider: "MANUAL", paymentUrl: null, manual: true };
  if (order.provider === "EPAY") return { orderId: order.id, provider: "EPAY", paymentUrl: epayCheckout(order, req, paymentType), manual: false };
  if (order.provider === "CODEPAY") return { orderId: order.id, provider: "CODEPAY", paymentUrl: codepayCheckout(order, req, paymentType), manual: false };
  throw new Error("当前支付渠道尚未支持在线收银台");
}

function epayCallback(payload) {
  const orderId = String(payload.out_trade_no || "").trim();
  const order = one("SELECT * FROM payment_orders WHERE id = ?", orderId);
  if (!order || order.provider !== "EPAY") throw httpError(404, "订单不存在");
  const { channel } = paymentChannelForOrder(order, { allowDisabled: true });
  const credentials = decryptConfig(channel.credentials_ciphertext);
  if (String(payload.pid || "") !== channel.merchant_ref || !samePaymentSignature(paymentSign(payload, String(credentials.secret || "")), payload.sign)) throw httpError(403, "签名校验失败");
  if (!['TRADE_SUCCESS', 'TRADE_FINISHED', 'SUCCESS'].includes(String(payload.trade_status || "").toUpperCase())) throw new Error("支付尚未完成");
  if (toCents(payload.money) !== order.amount_cents) throw httpError(400, "支付金额不匹配");
  const tradeId = String(payload.trade_no || payload.transaction_id || "").trim().slice(0, 160);
  if (!tradeId) throw new Error("支付流水号缺失");
  return confirmOrder(order.id, { providerTradeId: tradeId, callbackPayload: payload });
}

function codepayCallback(payload) {
  const orderId = String(payload.pay_id || "").trim();
  const order = one("SELECT * FROM payment_orders WHERE id = ?", orderId);
  if (!order || order.provider !== "CODEPAY") throw httpError(404, "订单不存在");
  const { channel } = paymentChannelForOrder(order, { allowDisabled: true });
  const credentials = decryptConfig(channel.credentials_ciphertext);
  if (!samePaymentSignature(codepayCallbackSignature(payload, String(credentials.secret || "")), payload.sign)) throw httpError(403, "签名校验失败");
  if (toCents(payload.price) !== order.amount_cents || (payload.money !== undefined && toCents(payload.money) !== order.amount_cents)) throw httpError(400, "支付金额不匹配");
  const tradeId = String(payload.pay_no || "").trim().slice(0, 160);
  if (!tradeId) throw new Error("支付流水号缺失");
  return confirmOrder(order.id, { providerTradeId: tradeId, callbackPayload: payload });
}

init();
releaseStaleGenerationReservations();

function publicSite(site) {
  const smtp = smtpConfigForSite(site);
  return {
    ...site,
    service_balance: money(site.service_balance_cents),
    service_reserved: money(site.service_reserved_cents),
    credit_label: site.credit_label,
    credits_per_cny: site.credits_per_cny,
    trial_enabled: Boolean(site.trial_enabled),
    trial_credit: money(site.trial_credit_cents),
    trial_expires_hours: site.trial_expires_hours,
    checkin_enabled: Boolean(site.checkin_enabled),
    checkin_min_reward: money(site.checkin_min_reward_cents),
    checkin_max_reward: money(site.checkin_max_reward_cents),
    external_api_enabled: Boolean(site.external_api_enabled),
    email_verification_enabled: Boolean(site.email_verification_enabled),
    email_allowlist: site.email_allowlist || "",
    smtp_configured: Boolean(site.smtp_config_ciphertext),
    smtp_host: smtp?.host || "",
    smtp_port: smtp?.port || 587,
    smtp_username: smtp?.username || "",
    smtp_from: smtp?.from || "",
    smtp_from_name: smtp?.fromName || "",
    smtp_security: smtp?.security || "STARTTLS",
    auth_footer_html: sanitizeFooterHtml(site.auth_footer_html),
    oauth_github_enabled: oauthProviderEnabled(site, "github"),
    oauth_google_enabled: oauthProviderEnabled(site, "google"),
    slots_available: site.agent_slots_total - site.agent_slots_used
  };
}

function listDescendants(siteId) {
  return all(`
    WITH RECURSIVE tree AS (
      SELECT *, 0 AS depth FROM sites WHERE id = ?
      UNION ALL
      SELECT s.*, tree.depth + 1 FROM sites s JOIN tree ON s.parent_site_id = tree.id
    ) SELECT * FROM tree ORDER BY depth, created_at
  `, siteId).map(publicSite);
}

function descendantIds(siteId) {
  return all(`
    WITH RECURSIVE tree(id) AS (
      SELECT id FROM sites WHERE id = ?
      UNION ALL
      SELECT s.id FROM sites s JOIN tree ON s.parent_site_id = tree.id
    ) SELECT id FROM tree
  `, siteId).map((row) => row.id);
}

function manageableSiteIds(session) {
  if (session.role === "ULTIMATE_ADMIN") return all("SELECT id FROM sites ORDER BY created_at").map((site) => site.id);
  if (!session.siteId) return [];
  return session.role === "SUPER_ADMIN" ? descendantIds(session.siteId) : [session.siteId];
}

function canManageSite(session, siteId) {
  return manageableSiteIds(session).includes(String(siteId || ""));
}

function requireManagedSite(session, siteId) {
  const site = siteOrThrow(String(siteId || ""));
  if (!canManageSite(session, site.id)) throw httpError(403, "无权访问该站点");
  return site;
}

function commercialLicenseStatus() {
  const access = commercialAccess();
  return {
    valid: Boolean(access.valid),
    development: Boolean(commercialLicense.development),
    licenseId: commercialLicense.valid ? commercialLicense.licenseId : null,
    issuedTo: commercialLicense.valid ? commercialLicense.issuedTo : null,
    expiresAt: commercialLicense.valid ? commercialLicense.expiresAt : null,
    features: access.features || [],
    activationUrl: commercialLicense.valid ? commercialLicense.activationUrl || null : null,
    leaseExpiresAt: access.leaseExpiresAt || null,
    reason: access.valid ? null : access.reason || commercialLicense.reason || "商业授权无效"
  };
}

function requireCommercialFeature(feature, siteId) {
  const site = siteOrThrow(String(siteId || ""));
  const access = commercialAccess();
  if (!access.valid || !access.features.includes(feature) || !licenseAllows(commercialLicense, feature, site.hostname)) throw httpError(403, `“${feature === "CUSTOM_UPSTREAMS" ? "自定义 AI 上游" : "代理与分站"}”需要有效的商业授权与在线激活`);
  return site;
}

function commercialRootSite() {
  return one("SELECT * FROM sites WHERE parent_site_id IS NULL ORDER BY created_at LIMIT 1");
}

function localLicenseInstallation() {
  let state = one("SELECT * FROM license_client_state WHERE id = 'local'");
  if (state) return state;
  const keys = crypto.generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).trim();
  const privateKey = keys.privateKey.export({ type: "pkcs8", format: "pem" });
  run("INSERT INTO license_client_state (id, installation_public_key, installation_private_ciphertext) VALUES ('local', ?, ?)", publicKey, encryptConfig({ privateKey }));
  return one("SELECT * FROM license_client_state WHERE id = 'local'");
}

function commercialAccess() {
  if (commercialLicense.development) return { valid: true, features: commercialLicense.features, leaseExpiresAt: null };
  if (!commercialLicense.valid) return { valid: false, features: [], reason: commercialLicense.reason };
  const rootSite = commercialRootSite();
  const state = one("SELECT * FROM license_client_state WHERE id = 'local'");
  if (!rootSite || !state?.lease_key) return { valid: false, features: [], reason: "请先完成商业授权在线激活" };
  const lease = verifyActivationLease({ key: state.lease_key, publicKey: commercialPublicKey, licenseId: commercialLicense.licenseId, hostname: rootSite.hostname, installationPublicKey: state.installation_public_key });
  return lease.valid ? { valid: true, features: lease.features, leaseExpiresAt: lease.expiresAt } : { valid: false, features: [], reason: lease.reason };
}

async function activateCommercialLicense() {
  if (commercialLicense.development) return commercialLicenseStatus();
  if (!commercialLicense.valid) throw httpError(400, commercialLicense.reason || "商业授权无效");
  if (!commercialLicense.activationUrl) throw httpError(400, "授权未包含在线激活服务地址");
  const rootSite = commercialRootSite();
  if (!rootSite) throw httpError(400, "当前部署尚未初始化根站");
  const installation = localLicenseInstallation();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(commercialLicense.activationUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commercialKey, hostname: rootSite.hostname, installationPublicKey: installation.installation_public_key }), signal: controller.signal, redirect: "error" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.lease) throw httpError(response.status === 409 ? 409 : 400, payload.error || "在线激活失败");
    const lease = verifyActivationLease({ key: payload.lease, publicKey: commercialPublicKey, licenseId: commercialLicense.licenseId, hostname: rootSite.hostname, installationPublicKey: installation.installation_public_key });
    if (!lease.valid) throw httpError(400, lease.reason || "授权服务返回的租约无效");
    run("UPDATE license_client_state SET lease_key = ?, lease_updated_at = ? WHERE id = 'local'", payload.lease, now());
    return commercialLicenseStatus();
  } finally { clearTimeout(timer); }
}

function activateRemoteLicense(payload, req) {
  if (!commercialIssuerPrivateKey) throw httpError(404, "授权服务未启用");
  const remoteLicense = verifyCommercialLicense({ key: payload.commercialKey, publicKey: commercialPublicKey });
  const hostname = String(payload.hostname || "").trim().toLowerCase();
  const installationPublicKey = String(payload.installationPublicKey || "").trim();
  if (!remoteLicense.valid || !hostname || !licenseAllows(remoteLicense, "CUSTOM_UPSTREAMS", hostname) && !licenseAllows(remoteLicense, "SUBSITES", hostname)) throw httpError(403, "授权或域名无效");
  if (installationPublicKey.length > 2000) throw httpError(400, "安装身份无效");
  try { crypto.createPublicKey(installationPublicKey); } catch { throw httpError(400, "安装身份无效"); }
  const existing = one("SELECT * FROM commercial_license_activations WHERE license_id = ?", remoteLicense.licenseId);
  if (existing && (existing.status !== "ACTIVE" || existing.hostname !== hostname || existing.installation_public_key !== installationPublicKey)) throw httpError(409, "该授权已绑定到另一台服务器；请联系授权方迁移");
  if (!existing) run("INSERT INTO commercial_license_activations (license_id, hostname, installation_public_key, status, activated_at, last_seen_at, last_ip) VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?)", remoteLicense.licenseId, hostname, installationPublicKey, now(), now(), String(req.socket.remoteAddress || "").slice(0, 80));
  else run("UPDATE commercial_license_activations SET last_seen_at = ?, last_ip = ? WHERE license_id = ?", now(), String(req.socket.remoteAddress || "").slice(0, 80), remoteLicense.licenseId);
  const expiresAt = new Date(Date.now() + commercialLeaseDays * 24 * 60 * 60 * 1000).toISOString();
  return { lease: signActivationLease({ version: 1, type: "ACTIVATION_LEASE", licenseId: remoteLicense.licenseId, hostname, installationPublicKey, features: remoteLicense.features, expiresAt }, commercialIssuerPrivateKey), expiresAt };
}

function requireLicenseIssuer(session) {
  if (!commercialIssuerPrivateKey || session.role !== "ULTIMATE_ADMIN") throw httpError(403, "仅授权服务器的终极管理员可以管理商业授权");
}

function issueCommercialLicense(payload) {
  const issuedTo = String(payload.issuedTo || "").trim().slice(0, 160);
  const hostnames = [...new Set((Array.isArray(payload.hostnames) ? payload.hostnames : []).map((value) => String(value || "").trim().toLowerCase()).filter((value) => /^[a-z0-9*.-]+$/.test(value)))];
  const features = [...new Set((Array.isArray(payload.features) ? payload.features : []).filter((value) => ["CUSTOM_UPSTREAMS", "SUBSITES"].includes(value)))];
  const activationUrl = String(payload.activationUrl || `${String(process.env.PUBLIC_APP_URL || "").replace(/\/$/, "")}/api/license-service/activate`).trim();
  const expiresDays = Math.trunc(Number(payload.expiresDays || 0));
  if (!issuedTo || !hostnames.length || !features.length || !/^https:\/\//.test(activationUrl) || expiresDays < 0 || expiresDays > 3650) throw new Error("请填写客户、域名、授权功能和有效的 HTTPS 授权服务地址");
  const body = { version: 1, licenseId: id("lic"), issuedTo, hostnames, features, activationUrl, ...(expiresDays ? { expiresAt: new Date(Date.now() + expiresDays * 86400000).toISOString() } : {}) };
  const bytes = Buffer.from(JSON.stringify(body));
  return { license: `${bytes.toString("base64url")}.${crypto.sign(null, bytes, commercialIssuerPrivateKey).toString("base64url")}`, summary: body };
}

function publicManagementSession(session) {
  const scopeSite = session.siteId ? one("SELECT * FROM sites WHERE id = ?", session.siteId) : null;
  return {
    username: session.username,
    displayName: session.displayName || session.username,
    role: session.role,
    scopeSiteId: session.siteId || null,
    scopeSite: scopeSite ? publicSite(scopeSite) : null
  };
}

function dashboardFor(siteId) {
  const site = siteOrThrow(siteId);
  const ids = descendantIds(siteId);
  const placeholders = ids.map(() => "?").join(",");
  const totals = one(`
    SELECT
      COUNT(*) AS node_count,
      SUM(CASE WHEN node_type = 'AGENT' THEN 1 ELSE 0 END) AS agent_count,
      SUM(CASE WHEN node_type = 'STATION' THEN 1 ELSE 0 END) AS station_count,
      SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS active_count,
      COALESCE(SUM(service_balance_cents), 0) AS service_balance_cents
    FROM sites WHERE id IN (${placeholders})
  `, ...ids);
  const users = one(`SELECT COUNT(*) AS count, COALESCE(SUM(wallet_cents), 0) AS wallet_cents FROM users WHERE site_id IN (${placeholders})`, ...ids);
  const orders = one(`
    SELECT
      COUNT(*) AS count,
      COALESCE(SUM(CASE WHEN status = 'PAID' THEN amount_cents ELSE 0 END), 0) AS paid_cents,
      COALESCE(SUM(CASE WHEN status = 'PENDING' THEN amount_cents ELSE 0 END), 0) AS pending_cents
    FROM payment_orders WHERE target_site_id IN (${placeholders})
  `, ...ids);
  const usage = one(`
    SELECT COUNT(*) AS count, COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
      COALESCE(SUM(user_charge_cents), 0) AS charge_cents
    FROM usage_records WHERE site_id IN (${placeholders})
  `, ...ids);
  const recentUsage = all(`
    SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS calls,
      COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
      COALESCE(SUM(user_charge_cents), 0) AS charge_cents
    FROM usage_records WHERE site_id IN (${placeholders})
    GROUP BY substr(created_at, 1, 10) ORDER BY day DESC LIMIT 7
  `, ...ids).reverse().map((row) => ({ ...row, charge: money(row.charge_cents) }));
  return {
    site: publicSite(site),
    totals: {
      nodes: totals.node_count,
      agents: totals.agent_count,
      stations: totals.station_count,
      activeSites: totals.active_count,
      users: users.count,
      serviceBalance: money(totals.service_balance_cents),
      userWallets: money(users.wallet_cents),
      paidRevenue: money(orders.paid_cents),
      pendingRevenue: money(orders.pending_cents),
      orders: orders.count,
      calls: usage.count,
      tokens: usage.tokens,
      usageRevenue: money(usage.charge_cents)
    },
    recentUsage
  };
}

function reportFor(siteId) {
  const site = siteOrThrow(siteId);
  const ids = descendantIds(siteId);
  const placeholders = ids.map(() => "?").join(",");
  const customerOrderTypes = "'USER_TOPUP','VIP_PURCHASE','CREDIT_PACKAGE'";
  const orderSummary = one(`
    SELECT COUNT(*) AS orders,
      COALESCE(SUM(CASE WHEN status = 'PAID' THEN amount_cents ELSE 0 END), 0) AS revenue_cents,
      COALESCE(SUM(CASE WHEN status = 'PENDING' THEN amount_cents ELSE 0 END), 0) AS pending_cents
    FROM payment_orders
    WHERE target_site_id IN (${placeholders}) AND order_type IN (${customerOrderTypes})
  `, ...ids);
  const usageSummary = one(`
    SELECT COUNT(*) AS calls,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(user_charge_cents), 0) AS usage_revenue_cents
    FROM usage_records WHERE site_id IN (${placeholders})
  `, ...ids);
  const userSummary = one(`SELECT COUNT(*) AS users, COALESCE(SUM(wallet_cents), 0) AS wallets_cents FROM users WHERE site_id IN (${placeholders})`, ...ids);
  const balanceSummary = one(`SELECT COALESCE(SUM(service_balance_cents), 0) AS service_balance_cents FROM sites WHERE id IN (${placeholders})`, ...ids);
  const revenueRows = all(`
    SELECT substr(paid_at, 1, 10) AS day, COALESCE(SUM(amount_cents), 0) AS revenue_cents, COUNT(*) AS orders
    FROM payment_orders
    WHERE target_site_id IN (${placeholders}) AND order_type IN (${customerOrderTypes}) AND status = 'PAID' AND paid_at IS NOT NULL
      AND paid_at >= datetime('now', '-14 days')
    GROUP BY substr(paid_at, 1, 10)
  `, ...ids);
  const usageRows = all(`
    SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS calls,
      COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
      COALESCE(SUM(user_charge_cents), 0) AS charge_cents
    FROM usage_records
    WHERE site_id IN (${placeholders}) AND created_at >= datetime('now', '-14 days')
    GROUP BY substr(created_at, 1, 10)
  `, ...ids);
  const revenueByDay = new Map(revenueRows.map((row) => [row.day, row]));
  const usageByDay = new Map(usageRows.map((row) => [row.day, row]));
  const daily = [];
  for (let offset = 13; offset >= 0; offset -= 1) {
    const day = new Date(Date.now() - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const revenue = revenueByDay.get(day) || {};
    const usage = usageByDay.get(day) || {};
    daily.push({
      day,
      revenue: money(revenue.revenue_cents || 0),
      orders: revenue.orders || 0,
      calls: usage.calls || 0,
      tokens: usage.tokens || 0,
      usageRevenue: money(usage.charge_cents || 0)
    });
  }
  const models = all(`
    SELECT r.model_id, m.display_name, COUNT(*) AS calls,
      COALESCE(SUM(r.input_tokens), 0) AS input_tokens,
      COALESCE(SUM(r.output_tokens), 0) AS output_tokens,
      COALESCE(SUM(r.user_charge_cents), 0) AS revenue_cents
    FROM usage_records r JOIN model_catalog m ON m.id = r.model_id
    WHERE r.site_id IN (${placeholders})
    GROUP BY r.model_id, m.display_name
    ORDER BY input_tokens + output_tokens DESC
  `, ...ids).map((model) => ({ ...model, tokens: model.input_tokens + model.output_tokens, revenue: money(model.revenue_cents) }));
  const nodes = all(`
    SELECT s.*,
      COALESCE((SELECT SUM(o.amount_cents) FROM payment_orders o WHERE o.target_site_id = s.id AND o.status = 'PAID' AND o.order_type IN (${customerOrderTypes})), 0) AS revenue_cents,
      COALESCE((SELECT COUNT(*) FROM payment_orders o WHERE o.target_site_id = s.id AND o.status = 'PAID' AND o.order_type IN (${customerOrderTypes})), 0) AS orders,
      COALESCE((SELECT SUM(r.input_tokens + r.output_tokens) FROM usage_records r WHERE r.site_id = s.id), 0) AS tokens,
      COALESCE((SELECT COUNT(*) FROM usage_records r WHERE r.site_id = s.id), 0) AS calls,
      COALESCE((SELECT COUNT(*) FROM users u WHERE u.site_id = s.id), 0) AS users
    FROM sites s WHERE s.id IN (${placeholders}) ORDER BY s.created_at
  `, ...ids).map((node) => ({ ...publicSite(node), revenue: money(node.revenue_cents), orders: node.orders, tokens: node.tokens, calls: node.calls, users: node.users }));
  return {
    site: publicSite(site),
    scope: { nodeCount: ids.length, includesDescendants: ids.length > 1 },
    summary: {
      revenue: money(orderSummary.revenue_cents),
      pendingRevenue: money(orderSummary.pending_cents),
      orders: orderSummary.orders,
      users: userSummary.users,
      userWallets: money(userSummary.wallets_cents),
      serviceBalance: money(balanceSummary.service_balance_cents),
      calls: usageSummary.calls,
      inputTokens: usageSummary.input_tokens,
      outputTokens: usageSummary.output_tokens,
      tokens: usageSummary.input_tokens + usageSummary.output_tokens,
      usageRevenue: money(usageSummary.usage_revenue_cents)
    },
    daily,
    models,
    nodes
  };
}

function createSite(payload) {
  return transaction(() => {
    const parent = siteOrThrow(payload.parentSiteId);
    if (parent.status !== "ACTIVE") throw new Error("上级站点已暂停，无法创建分站");
    const nodeType = payload.nodeType === "AGENT" ? "AGENT" : "STATION";
    if (nodeType === "AGENT" && parent.agent_slots_total - parent.agent_slots_used < 1) throw new Error("上级代理额度不足");
    const hostname = hostnameFor(parent, String(payload.slug || ""));
    if (one("SELECT id FROM sites WHERE hostname = ?", hostname)) throw new Error("该域名前缀已被占用");
    const siteId = id("site");
    const created = now();
    run(
      "INSERT INTO sites (id, parent_site_id, root_site_id, hostname, display_name, node_type, status, service_balance_cents, agent_slots_total, agent_slots_used, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', 0, 0, 0, ?, ?)",
      siteId, parent.id, parent.root_site_id, hostname, String(payload.displayName || payload.slug), nodeType, created, created
    );
    if (nodeType === "AGENT") run("UPDATE sites SET agent_slots_used = agent_slots_used + 1, updated_at = ? WHERE id = ?", now(), parent.id);
    const ownerId = id("usr");
    run(
      "INSERT INTO users (id, site_id, email, display_name, role, created_at) VALUES (?, ?, ?, ?, 'SITE_OWNER', ?)",
      ownerId, siteId, String(payload.ownerEmail || `${payload.slug}@local.invalid`), String(payload.ownerName || "站长"), created
    );
    for (const parentPrice of all("SELECT * FROM model_prices WHERE site_id = ? AND enabled = 1", parent.id)) {
      ensureModelPrice(siteId, parentPrice.model_id);
    }
    ensureDefaultRechargePackages(siteId);
    return { site: publicSite(siteOrThrow(siteId)), ownerId };
  });
}

function confirmOrder(orderId, paymentEvidence = {}) {
  return transaction(() => {
    const order = one("SELECT * FROM payment_orders WHERE id = ?", orderId);
    if (!order) throw new Error("订单不存在");
    if (order.status === "PAID") return { order, repeated: true };
    if (order.status !== "PENDING") throw new Error("当前订单不能确认支付");
    let metadata = {};
    try { metadata = JSON.parse(order.metadata_json || "{}"); } catch {}
    if (order.order_type === "USER_TOPUP") {
      const user = userOrThrow(order.target_user_id, order.target_site_id);
      run("UPDATE users SET wallet_cents = wallet_cents + ? WHERE id = ?", order.credit_cents, user.id);
      addLedger({ siteId: order.target_site_id, userId: user.id, bucket: "USER_WALLET", amountCents: order.credit_cents, eventType: "USER_TOPUP", referenceId: order.id, note: "用户支付后获得本站额度" });
    }
    if (order.order_type === "SERVICE_TOPUP") {
      const site = siteOrThrow(order.target_site_id);
      run("UPDATE sites SET service_balance_cents = service_balance_cents + ?, updated_at = ? WHERE id = ?", order.credit_cents, now(), site.id);
      addLedger({ siteId: site.id, bucket: "SERVICE_BALANCE", amountCents: order.credit_cents, eventType: "SERVICE_TOPUP", referenceId: order.id, note: "向直接上级预存服务余额" });
    }
    if (order.order_type === "CREDIT_PACKAGE") {
      const user = userOrThrow(order.target_user_id, order.target_site_id);
      run("UPDATE users SET wallet_cents = wallet_cents + ? WHERE id = ?", order.credit_cents, user.id);
      addLedger({ siteId: order.target_site_id, userId: user.id, bucket: "USER_WALLET", amountCents: order.credit_cents, eventType: "CREDIT_PACKAGE", referenceId: order.id, note: `${metadata.packageName || "额度套餐"}到账` });
    }
    if (order.order_type === "VIP_PURCHASE") {
      const user = userOrThrow(order.target_user_id, order.target_site_id);
      const durationDays = Math.trunc(Number(metadata.durationDays));
      if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) throw new Error("VIP 订单快照无效");
      const timestamp = now();
      const currentExpiry = user.vip_expires_at && user.vip_expires_at > timestamp ? new Date(user.vip_expires_at).getTime() : Date.now();
      const vipExpiresAt = new Date(currentExpiry + durationDays * 24 * 60 * 60 * 1000).toISOString();
      run("UPDATE users SET vip_expires_at = ?, role = CASE WHEN role = 'USER' THEN 'VIP' ELSE role END WHERE id = ?", vipExpiresAt, user.id);
      run("UPDATE bonus_grants SET expires_at = ? WHERE user_id = ? AND site_id = ? AND source_type = 'VIP_PACKAGE' AND remaining_cents > 0 AND expires_at > ?", vipExpiresAt, user.id, user.site_id, timestamp);
      const grantId = id("bgr");
      run("INSERT INTO bonus_grants (id, site_id, user_id, source_type, source_id, original_cents, remaining_cents, expires_at, created_at) VALUES (?, ?, ?, 'VIP_PACKAGE', ?, ?, ?, ?, ?)",
        grantId, user.site_id, user.id, order.id, order.credit_cents, order.credit_cents, vipExpiresAt, timestamp);
      addBonusLedger({ siteId: user.site_id, userId: user.id, grantId, amountCents: order.credit_cents, eventType: "VIP_PACKAGE", referenceId: order.id, note: `${metadata.packageName || "VIP 套餐"}赠送额度` });
    }
    applyFirstTopupBonus(order);
    run("UPDATE payment_orders SET status = 'PAID', paid_at = ?, provider_trade_id = COALESCE(provider_trade_id, ?), callback_payload_json = COALESCE(callback_payload_json, ?), callback_received_at = COALESCE(callback_received_at, ?) WHERE id = ?",
      now(), paymentEvidence.providerTradeId || null, paymentEvidence.callbackPayload ? JSON.stringify(paymentEvidence.callbackPayload).slice(0, 20_000) : null, paymentEvidence.callbackPayload ? now() : null, order.id);
    return { order: one("SELECT * FROM payment_orders WHERE id = ?", order.id), repeated: false };
  });
}

function settleUsage(payload) {
  return transaction(() => {
    const site = siteOrThrow(payload.siteId);
    if (site.status !== "ACTIVE") throw new Error("当前站点已暂停");
    const user = userOrThrow(payload.userId, site.id);
    const model = one("SELECT * FROM model_catalog WHERE id = ? AND enabled = 1", payload.modelId);
    if (!model) throw new Error("模型不可用");
    const inputTokens = Math.max(0, Math.trunc(Number(payload.inputTokens)) || 0);
    const outputTokens = Math.max(0, Math.trunc(Number(payload.outputTokens)) || 0);
    if (!inputTokens && !outputTokens) throw new Error("需要实际 token 用量");
    const retailPrice = priceFor(site.id, model.id);
    const userCharge = tokenCost(inputTokens, outputTokens, retailPrice.retail_input_cents_per_million, retailPrice.retail_output_cents_per_million);
    const bonusAvailable = availableBonusCents(user.id, site.id);
    if (user.wallet_cents + bonusAvailable < userCharge) throw new Error("用户额度不足");

    const debits = [];
    let current = site;
    while (current.parent_site_id) {
      const parent = siteOrThrow(current.parent_site_id);
      if (parent.status !== "ACTIVE") throw new Error(`上级站点 ${parent.hostname} 已暂停`);
      const parentPrice = priceFor(parent.id, model.id);
      const upstreamCharge = tokenCost(inputTokens, outputTokens, parentPrice.child_input_cents_per_million, parentPrice.child_output_cents_per_million);
      if (current.service_balance_cents < upstreamCharge) throw new Error(`站点 ${current.hostname} 的上级服务余额不足`);
      debits.push({ site: current, cents: upstreamCharge, parent });
      current = parent;
    }
    const officialCharge = tokenCost(inputTokens, outputTokens, model.official_input_cents_per_million, model.official_output_cents_per_million);
    if (current.service_balance_cents < officialCharge) throw new Error("主代理官方服务余额不足");
    debits.push({ site: current, cents: officialCharge, parent: null });

    const usageId = id("use");
    const giftCharge = consumeBonusCredits({ userId: user.id, siteId: site.id, amountCents: userCharge, referenceId: usageId, note: `${model.display_name} 实际 token 消耗` });
    const cashCharge = userCharge - giftCharge;
    if (cashCharge > 0) {
      run("UPDATE users SET wallet_cents = wallet_cents - ? WHERE id = ?", cashCharge, user.id);
      addLedger({ siteId: site.id, userId: user.id, bucket: "USER_WALLET", amountCents: -cashCharge, eventType: "MODEL_USAGE", referenceId: usageId, note: `${model.display_name} 实际 token 消耗` });
    }
    for (const debit of debits) {
      run("UPDATE sites SET service_balance_cents = service_balance_cents - ?, updated_at = ? WHERE id = ?", debit.cents, now(), debit.site.id);
      addLedger({ siteId: debit.site.id, bucket: "SERVICE_BALANCE", amountCents: -debit.cents, eventType: "UPSTREAM_SETTLEMENT", referenceId: usageId, note: debit.parent ? `结算给上级 ${debit.parent.hostname}` : "结算官方模型服务" });
    }
    run(
      "INSERT INTO usage_records (id, site_id, user_id, model_id, input_tokens, output_tokens, user_charge_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      usageId, site.id, user.id, model.id, inputTokens, outputTokens, userCharge, now()
    );
    return { usageId, model: model.display_name, userCharge: money(userCharge), balanceDebits: { gift: money(giftCharge), cash: money(cashCharge) }, upstreamDebits: debits.map((debit) => ({ hostname: debit.site.hostname, amount: money(debit.cents) })) };
  });
}

async function api(req, res, url) {
  const method = req.method;
  if (method === "GET" && url.pathname === "/api/health") return json(res, 200, { status: "ok", time: now() });
  if (method === "POST" && url.pathname === "/api/license-service/activate") {
    requireJson(req);
    return json(res, 200, activateRemoteLicense(await body(req), req));
  }
  if (method === "GET" && url.pathname === "/api/public/site") {
    const site = requestedSite(req, url.searchParams.get("siteId"));
    if (!site || site.status !== "ACTIVE") return json(res, 404, { error: "站点不存在或已暂停" });
    return json(res, 200, { site: { id: site.id, displayName: site.display_name, hostname: site.hostname, creditLabel: site.credit_label, externalApiEnabled: Boolean(site.external_api_enabled), emailVerificationEnabled: Boolean(site.email_verification_enabled), emailAllowlistEnabled: Boolean(String(site.email_allowlist || "").trim()), passwordResetEnabled: Boolean(smtpConfigForSite(site)), authFooterHtml: sanitizeFooterHtml(site.auth_footer_html), oauthProviders: { github: oauthProviderEnabled(site, "github"), google: oauthProviderEnabled(site, "google") } } });
  }
  if (method === "GET" && url.pathname === "/api/gallery") {
    const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("limit")) || 24), 1), 60);
    const projects = all(`
      SELECT p.*, u.display_name AS author_name, s.display_name AS site_name,
        (SELECT COUNT(*) FROM projects r WHERE r.remix_source_project_id = p.id) AS remix_count
      FROM projects p
      JOIN users u ON u.id = p.user_id
      JOIN sites s ON s.id = p.site_id
      WHERE p.is_public = 1 AND s.status = 'ACTIVE' AND u.status = 'ACTIVE'
      ORDER BY p.published_at DESC, p.updated_at DESC LIMIT ?
    `, limit).map((project) => publicProjectPayload(project));
    return json(res, 200, { projects });
  }
  if (method === "GET" && /^\/api\/gallery\/[^/]+$/.test(url.pathname)) {
    const projectId = url.pathname.split("/")[3];
    const project = one(`
      SELECT p.*, u.display_name AS author_name, s.display_name AS site_name,
        (SELECT COUNT(*) FROM projects r WHERE r.remix_source_project_id = p.id) AS remix_count
      FROM projects p JOIN users u ON u.id = p.user_id JOIN sites s ON s.id = p.site_id
      WHERE p.id = ? AND p.is_public = 1 AND s.status = 'ACTIVE' AND u.status = 'ACTIVE'
    `, projectId);
    if (!project) return json(res, 404, { error: "公开项目不存在" });
    const files = projectSnapshotFiles(project.id).map((file) => ({ path: file.path, content: file.content, language: file.language }));
    return json(res, 200, { project: publicProjectPayload(project, files) });
  }
  if (method === "POST" && /^\/api\/gallery\/[^/]+\/remix$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再复刻项目" });
    const sourceProjectId = url.pathname.split("/")[3];
    const payload = await body(req);
    const source = one("SELECT * FROM projects WHERE id = ? AND is_public = 1", sourceProjectId);
    if (!source) throw httpError(404, "公开项目不存在或已取消公开");
    const sourceFiles = snapshotFilesForRestore(projectSnapshotFiles(source.id));
    const name = String(payload.name || `复刻 · ${source.name}`).trim().slice(0, 60) || `复刻 · ${source.name}`;
    const projectId = id("project");
    const timestamp = now();
    transaction(() => {
      run("INSERT INTO projects (id, site_id, user_id, remix_source_project_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", projectId, userSession.site_id, userSession.user_id, source.id, name, timestamp, timestamp);
      for (const file of sourceFiles) {
        run("INSERT INTO project_files (id, project_id, path, content, language, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id("file"), projectId, file.path, file.content, file.language, file.sortOrder, timestamp, timestamp);
      }
    });
    return json(res, 201, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", projectId)) });
  }
  if (method === "GET" && url.pathname === "/api/account/api-tokens") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    if (!userSession.external_api_enabled) return json(res, 403, { error: "当前站点未开启外部 API 令牌功能" });
    return json(res, 200, { tokens: all("SELECT * FROM api_tokens WHERE user_id = ? AND site_id = ? ORDER BY created_at DESC", userSession.user_id, userSession.site_id).map(publicApiToken) });
  }
  if (method === "POST" && url.pathname === "/api/account/api-tokens") {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    if (!userSession.external_api_enabled) return json(res, 403, { error: "当前站点未开启外部 API 令牌功能" });
    const count = one("SELECT COUNT(*) AS count FROM api_tokens WHERE user_id = ? AND site_id = ? AND revoked_at IS NULL", userSession.user_id, userSession.site_id).count;
    if (count >= 10) throw new Error("每个账户最多保留 10 个有效 API 令牌");
    const payload = await body(req);
    const name = String(payload.name || "默认令牌").trim().slice(0, 60);
    if (!name) throw new Error("令牌名称不能为空");
    const secret = newUserApiToken();
    const token = { id: id("tok"), site_id: userSession.site_id, user_id: userSession.user_id, name, token_prefix: `${secret.slice(0, 16)}...`, token_hash: apiTokenHash(secret), created_at: now(), last_used_at: null, revoked_at: null };
    run("INSERT INTO api_tokens (id, site_id, user_id, name, token_prefix, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", token.id, token.site_id, token.user_id, token.name, token.token_prefix, token.token_hash, token.created_at);
    return json(res, 201, { token: publicApiToken(token), secret, warning: "完整令牌只在本次返回，请立即保存" });
  }
  if (method === "POST" && /^\/api\/account\/api-tokens\/[^/]+\/revoke$/.test(url.pathname)) {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    const tokenId = url.pathname.split("/")[4];
    const token = one("SELECT * FROM api_tokens WHERE id = ? AND user_id = ? AND site_id = ?", tokenId, userSession.user_id, userSession.site_id);
    if (!token) throw httpError(404, "令牌不存在");
    run("UPDATE api_tokens SET revoked_at = ? WHERE id = ?", now(), token.id);
    return json(res, 200, { token: publicApiToken(one("SELECT * FROM api_tokens WHERE id = ?", token.id)) });
  }
  if (method === "GET" && url.pathname === "/v1/models") {
    const tokenSession = apiTokenSessionFor(req);
    if (!tokenSession) return json(res, 401, { error: { message: "无效或已撤销的 API 令牌", type: "authentication_error" } });
    if (!tokenSession.external_api_enabled) return json(res, 403, { error: { message: "当前站点未开启外部 API 令牌功能", type: "feature_disabled" } });
    const models = workspaceModelCandidates(tokenSession.site_id).models.map((model) => ({ id: model.id, object: "model", created: 0, owned_by: "vibeport" }));
    return json(res, 200, { object: "list", data: models });
  }
  if (method === "POST" && url.pathname === "/v1/chat/completions") {
    requireJson(req);
    if (!rateLimit(req, 20, "external-chat")) return json(res, 429, { error: { message: "请求过于频繁", type: "rate_limit_error" } });
    const tokenSession = apiTokenSessionFor(req);
    if (!tokenSession) return json(res, 401, { error: { message: "无效或已撤销的 API 令牌", type: "authentication_error" } });
    if (!tokenSession.external_api_enabled) return json(res, 403, { error: { message: "当前站点未开启外部 API 令牌功能", type: "feature_disabled" } });
    try {
      const payload = await body(req);
      if (payload.stream === true) {
        const context = externalRequestContext(tokenSession, payload);
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        await streamExternalChatCompletion(context, res);
        return res.end();
      }
      return json(res, 200, await proxyExternalChatCompletion(tokenSession, payload));
    } catch (error) {
      return json(res, error.statusCode || 400, { error: { message: error.message || "请求失败", type: error.statusCode === 402 ? "insufficient_quota" : "invalid_request_error" } });
    }
  }
  if (method === "GET" && /^\/api\/user-auth\/oauth\/(github|google)\/start$/.test(url.pathname)) {
    if (!rateLimit(req, 10, "oauth-start")) return json(res, 429, { error: "请求过于频繁，请稍后重试" });
    const provider = url.pathname.split("/")[4];
    const site = requestedSite(req, url.searchParams.get("siteId"));
    if (!site || site.status !== "ACTIVE" || !oauthProviderEnabled(site, provider)) throw httpError(404, "该第三方登录方式未启用");
    for (const [key, state] of oauthStates) if (state.expiresAt <= Date.now()) oauthStates.delete(key);
    const state = crypto.randomBytes(32).toString("base64url");
    oauthStates.set(verificationTokenHash(state), { siteId: site.id, provider, expiresAt: Date.now() + 10 * 60 * 1000 });
    const config = oauthConfigForSite(site, provider);
    const redirectUri = `${publicOrigin(req).replace(/\/$/, "")}/api/user-auth/oauth/${provider}/callback`;
    const authorize = provider === "github" ? new URL("https://github.com/login/oauth/authorize") : new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authorize.searchParams.set("client_id", config.clientId);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("state", state);
    if (provider === "github") authorize.searchParams.set("scope", "read:user user:email");
    else { authorize.searchParams.set("response_type", "code"); authorize.searchParams.set("scope", "openid email profile"); }
    return oauthRedirect(res, authorize.toString());
  }
  if (method === "GET" && /^\/api\/user-auth\/oauth\/(github|google)\/callback$/.test(url.pathname)) {
    const provider = url.pathname.split("/")[4];
    const stateText = String(url.searchParams.get("state") || "");
    const stateKey = verificationTokenHash(stateText);
    const state = oauthStates.get(stateKey);
    oauthStates.delete(stateKey);
    if (!state || state.provider !== provider || state.expiresAt <= Date.now()) return oauthRedirect(res, oauthErrorRedirect(req, "第三方登录已过期，请重新发起登录"));
    if (url.searchParams.get("error")) return oauthRedirect(res, oauthErrorRedirect(req, "你取消了第三方授权"));
    const code = String(url.searchParams.get("code") || "");
    if (!code) return oauthRedirect(res, oauthErrorRedirect(req, "第三方授权未返回有效代码"));
    try {
      const site = siteOrThrow(state.siteId);
      if (!site.status || site.status !== "ACTIVE" || !oauthProviderEnabled(site, provider)) throw new Error("该第三方登录方式已关闭");
      const redirectUri = `${publicOrigin(req).replace(/\/$/, "")}/api/user-auth/oauth/${provider}/callback`;
      const profile = await oauthProfile(provider, oauthConfigForSite(site, provider), code, redirectUri);
      const user = oauthUserForProfile(site, provider, profile);
      createUserSession(res, user);
      const origin = publicOrigin(req).replace(/\/$/, "");
      res.setHeader("Location", `${origin}/account`);
      res.writeHead(302, { "Cache-Control": "no-store" });
      return res.end();
    } catch (error) { return oauthRedirect(res, oauthErrorRedirect(req, error.message || "第三方登录失败")); }
  }
  if (method === "POST" && url.pathname === "/api/user-auth/register") {
    requireJson(req);
    if (!rateLimit(req, 6, "user-register")) return json(res, 429, { error: "注册请求过于频繁，请一分钟后重试" });
    const payload = await body(req);
    const site = requestedSite(req, payload.siteId);
    if (!site || site.status !== "ACTIVE") throw new Error("当前站点不可注册");
    const email = String(payload.email || "").trim().toLowerCase();
    const displayName = String(payload.displayName || "").trim().slice(0, 30);
    const password = String(payload.password || "");
    const referralCode = String(payload.referralCode || "").trim().toUpperCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) throw new Error("请输入有效的邮箱地址");
    if (!emailDomainAllowed(site, email)) throw new Error("当前站点仅允许指定邮箱域名注册");
    if (displayName.length < 2) throw new Error("昵称至少需要 2 个字符");
    if (password.length < 10 || password.length > 128) throw new Error("密码长度必须为 10 到 128 位");
    if (one("SELECT id FROM users WHERE site_id = ? AND email = ?", site.id, email)) throw new Error("该邮箱已在本站注册");
    if (referralCode) referralInviterForCode(site.id, referralCode);
    const requiresVerification = Boolean(site.email_verification_enabled);
    if (requiresVerification && !smtpConfigForSite(site)) throw new Error("当前站点已开启邮箱验证，但管理员尚未完成 SMTP 配置");
    const user = { id: id("usr"), site_id: site.id, email, displayName };
    transaction(() => {
      run(
        "INSERT INTO users (id, site_id, email, display_name, role, wallet_cents, password_hash, status, pending_referral_code, email_verified_at, created_at) VALUES (?, ?, ?, ?, 'USER', 0, ?, ?, ?, ?, ?)",
        user.id, site.id, email, displayName, passwordHash(password), requiresVerification ? "PENDING_EMAIL" : "ACTIVE", requiresVerification ? referralCode || null : null, requiresVerification ? null : now(), now()
      );
      if (!requiresVerification) {
        registrationTrial(site, user);
        if (referralCode) bindReferral({ siteId: site.id, inviteeId: user.id, code: referralCode });
      }
    });
    if (requiresVerification) {
      try { await issueEmailVerification(site, user, req); }
      catch (error) {
        transaction(() => {
          run("DELETE FROM email_verifications WHERE user_id = ?", user.id);
          run("DELETE FROM users WHERE id = ?", user.id);
        });
        throw new Error(`验证邮件发送失败：${error.message}`);
      }
      return json(res, 202, { requiresVerification: true, email });
    }
    createUserSession(res, user);
    const session = userSessionFor({ headers: { cookie: String(res.getHeader("Set-Cookie")).split(";")[0] } });
    return json(res, 201, { account: publicAccount(session) });
  }
  if (method === "GET" && url.pathname === "/api/user-auth/verify") {
    const token = String(url.searchParams.get("token") || "").trim();
    if (!token || token.length < 30) throw httpError(400, "验证链接无效");
    return json(res, 200, { account: await verifyEmailToken(token, res) });
  }
  if (method === "POST" && url.pathname === "/api/user-auth/resend-verification") {
    requireJson(req);
    if (!rateLimit(req, 4, "user-resend-verification")) return json(res, 429, { error: "请求过于频繁，请稍后再试" });
    const payload = await body(req);
    const site = requestedSite(req, payload.siteId);
    const email = String(payload.email || "").trim().toLowerCase();
    const user = site ? one("SELECT * FROM users WHERE site_id = ? AND email = ? AND status = 'PENDING_EMAIL'", site.id, email) : null;
    if (!site || !user || !site.email_verification_enabled) return json(res, 202, { ok: true });
    await issueEmailVerification(site, { ...user, displayName: user.display_name }, req);
    return json(res, 202, { ok: true });
  }
  if (method === "POST" && url.pathname === "/api/user-auth/request-password-reset") {
    requireJson(req);
    if (!rateLimit(req, 4, "user-password-reset-request")) return json(res, 429, { error: "请求过于频繁，请稍后再试" });
    const payload = await body(req);
    const site = requestedSite(req, payload.siteId);
    const email = String(payload.email || "").trim().toLowerCase();
    const user = site && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? one("SELECT * FROM users WHERE site_id = ? AND email = ? AND status = 'ACTIVE'", site.id, email) : null;
    if (site?.status === "ACTIVE" && smtpConfigForSite(site) && user) {
      try { await issuePasswordReset(site, user, req); }
      catch { /* Deliberately return the same success response to prevent email enumeration. */ }
    }
    return json(res, 202, { ok: true, message: "如该邮箱已注册且站点支持邮件服务，重置链接将发送至该邮箱" });
  }
  if (method === "POST" && url.pathname === "/api/user-auth/reset-password") {
    requireJson(req);
    if (!rateLimit(req, 6, "user-password-reset")) return json(res, 429, { error: "请求过于频繁，请稍后再试" });
    const payload = await body(req);
    const token = String(payload.token || "").trim();
    if (token.length < 30) throw httpError(400, "重置链接无效");
    return json(res, 200, { account: resetPasswordWithToken(token, String(payload.newPassword || ""), res) });
  }
  if (method === "POST" && url.pathname === "/api/user-auth/login") {
    requireJson(req);
    if (!rateLimit(req, 8, "user-login")) return json(res, 429, { error: "登录尝试过于频繁，请一分钟后重试" });
    const payload = await body(req);
    const site = requestedSite(req, payload.siteId);
    const email = String(payload.email || "").trim().toLowerCase();
    const user = site ? one("SELECT * FROM users WHERE site_id = ? AND email = ?", site.id, email) : null;
    const valid = passwordMatches(payload.password || "", user?.password_hash || invalidUserPasswordHash);
    if (!valid || !user || user.status !== "ACTIVE" || site.status !== "ACTIVE") return json(res, 401, { error: "邮箱或密码错误" });
    createUserSession(res, user);
    const session = userSessionFor({ headers: { cookie: String(res.getHeader("Set-Cookie")).split(";")[0] } });
    return json(res, 200, { account: publicAccount(session) });
  }
  if (method === "POST" && url.pathname === "/api/user-auth/logout") {
    requireJson(req);
    const token = cookieMap(req).vibeport_user;
    if (token) run("DELETE FROM user_sessions WHERE token_hash = ?", crypto.createHash("sha256").update(token).digest("hex"));
    res.setHeader("Set-Cookie", `vibeport_user=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isProduction ? "; Secure" : ""}`);
    return json(res, 200, { ok: true });
  }
  if (method === "GET" && url.pathname === "/api/account/summary") {
    const userSession = userSessionFor(req);
    return userSession ? json(res, 200, { account: publicAccount(userSession) }) : json(res, 401, { error: "请先登录" });
  }
  if (method === "GET" && url.pathname === "/api/account/marketing-activities") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    return json(res, 200, { activities: listMarketingActivities(userSession.site_id).filter((activity) => activity.effective) });
  }
  if (method === "POST" && url.pathname === "/api/account/check-in") {
    requireJson(req);
    if (!rateLimit(req, 10, "user-check-in")) return json(res, 429, { error: "签到请求过于频繁，请稍后重试" });
    const userSession = userSessionFor(req);
    return userSession ? json(res, 200, checkInUser(userSession)) : json(res, 401, { error: "请先登录" });
  }
  if (method === "POST" && url.pathname === "/api/account/redeem-code") {
    requireJson(req);
    if (!rateLimit(req, 10, "user-redeem-code")) return json(res, 429, { error: "兑换请求过于频繁，请稍后重试" });
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    const payload = await body(req);
    return json(res, 200, redeemCodeForUser(userSession, payload.code));
  }
  if (method === "GET" && url.pathname === "/api/account/packages") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    const currentUser = userOrThrow(userSession.user_id, userSession.site_id);
    const vipActive = Boolean(currentUser.vip_expires_at && currentUser.vip_expires_at > now());
    const orders = all("SELECT id, order_type AS orderType, amount_cents AS amountCents, credit_cents AS creditCents, provider, status, metadata_json AS metadataJson, created_at AS createdAt, paid_at AS paidAt FROM payment_orders WHERE target_user_id = ? AND order_type IN ('VIP_PURCHASE', 'CREDIT_PACKAGE') ORDER BY created_at DESC LIMIT 20", currentUser.id).map((order) => {
      let metadata = {};
      try { metadata = JSON.parse(order.metadataJson || "{}"); } catch {}
      return { id: order.id, orderType: order.orderType, packageName: metadata.packageName || "充值套餐", amount: money(order.amountCents), credit: money(order.creditCents), provider: order.provider, status: order.status, createdAt: order.createdAt, paidAt: order.paidAt };
    });
    return json(res, 200, { packages: listRechargePackages(userSession.site_id, { enabledOnly: true, vipActive }), paymentMethods: enabledPaymentMethods(userSession.site_id), vipActive, orders });
  }
  if (method === "POST" && url.pathname === "/api/account/package-orders") {
    requireJson(req);
    if (!rateLimit(req, 20, "user-package-order")) return json(res, 429, { error: "下单请求过于频繁，请稍后重试" });
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    return json(res, 201, { order: createPackageOrder(userSession, await body(req)) });
  }
  if (method === "GET" && /^\/api\/account\/package-orders\/[^/]+\/checkout$/.test(url.pathname)) {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    const orderId = url.pathname.split("/")[4];
    return json(res, 200, checkoutForUser(userSession, orderId, req, url.searchParams.get("paymentType")));
  }
  if (method === "GET" && url.pathname === "/api/account/usage") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const totals = one(`
      SELECT COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(user_charge_cents), 0) AS spend_cents
      FROM usage_records WHERE user_id = ? AND site_id = ? AND created_at >= ?
    `, userSession.user_id, userSession.site_id, since);
    const models = all(`
      SELECT r.model_id AS modelId, m.display_name AS modelName, COUNT(*) AS calls,
        COALESCE(SUM(r.input_tokens), 0) AS inputTokens,
        COALESCE(SUM(r.output_tokens), 0) AS outputTokens,
        COALESCE(SUM(r.user_charge_cents), 0) AS spendCents
      FROM usage_records r JOIN model_catalog m ON m.id = r.model_id
      WHERE r.user_id = ? AND r.site_id = ? AND r.created_at >= ?
      GROUP BY r.model_id, m.display_name ORDER BY spendCents DESC, calls DESC
    `, userSession.user_id, userSession.site_id, since).map((item) => ({ ...item, spend: money(item.spendCents) }));
    const daily = all(`
      SELECT substr(created_at, 1, 10) AS date, COUNT(*) AS calls,
        COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens,
        COALESCE(SUM(user_charge_cents), 0) AS spendCents
      FROM usage_records WHERE user_id = ? AND site_id = ? AND created_at >= ?
      GROUP BY substr(created_at, 1, 10) ORDER BY date
    `, userSession.user_id, userSession.site_id, since).map((item) => ({ ...item, spend: money(item.spendCents) }));
    const records = all(`
      SELECT r.id, r.model_id AS modelId, m.display_name AS modelName,
        r.input_tokens AS inputTokens, r.output_tokens AS outputTokens,
        r.user_charge_cents AS chargeCents, r.created_at AS createdAt
      FROM usage_records r JOIN model_catalog m ON m.id = r.model_id
      WHERE r.user_id = ? AND r.site_id = ? ORDER BY r.created_at DESC LIMIT 200
    `, userSession.user_id, userSession.site_id).map((record) => ({ ...record, charge: money(record.chargeCents) }));
    return json(res, 200, {
      periodDays: 30,
      totals: { calls: totals.calls, inputTokens: totals.input_tokens, outputTokens: totals.output_tokens, tokens: totals.input_tokens + totals.output_tokens, spend: money(totals.spend_cents) },
      models,
      daily,
      records
    });
  }
  if (method === "POST" && url.pathname === "/api/account/profile") {
    requireJson(req);
    if (!rateLimit(req, 10, "user-profile")) return json(res, 429, { error: "资料修改请求过于频繁，请稍后重试" });
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录" });
    const payload = await body(req);
    const user = userOrThrow(userSession.user_id, userSession.site_id);
    const displayName = String(payload.displayName || "").trim().slice(0, 30);
    const avatarUrl = String(payload.avatarUrl || "").trim().slice(0, 500);
    if (displayName.length < 2) throw new Error("昵称至少需要 2 个字符");
    if (avatarUrl && !/^https:\/\/[^\s]+$/i.test(avatarUrl)) throw new Error("头像请填写有效的 HTTPS 图片链接，或留空使用默认头像");
    const newPassword = String(payload.newPassword || "");
    if (newPassword) {
      if (newPassword.length < 10 || newPassword.length > 128) throw new Error("新密码长度必须为 10 到 128 位");
      if (!passwordMatches(payload.currentPassword || "", user.password_hash || "")) throw new Error("当前密码不正确");
      run("UPDATE users SET display_name = ?, avatar_url = ?, password_hash = ? WHERE id = ?", displayName, avatarUrl || null, passwordHash(newPassword), user.id);
    } else {
      run("UPDATE users SET display_name = ?, avatar_url = ? WHERE id = ?", displayName, avatarUrl || null, user.id);
    }
    return json(res, 200, { account: publicAccount(userSession) });
  }
  if (method === "GET" && url.pathname === "/api/workspace") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再进入工作台" });
    return json(res, 200, workspacePayload(userSession));
  }
  if (method === "GET" && url.pathname === "/api/workspace/templates") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再读取项目模板" });
    return json(res, 200, { templates: Object.values(PROJECT_TEMPLATES).map(({ id: templateId, name, description, files }) => ({ id: templateId, name, description, fileCount: files.length })) });
  }
  if (method === "GET" && url.pathname === "/api/workspace/models") {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再读取可用模型" });
    return json(res, 200, { models: workspaceModelCandidates(userSession.site_id).models });
  }
  if (method === "POST" && url.pathname === "/api/workspace/projects") {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再创建项目" });
    const payload = await body(req);
    const name = String(payload.name || "新项目").trim().slice(0, 60);
    if (!name) throw new Error("项目名称不能为空");
    const template = projectTemplate(payload.templateId);
    const timestamp = now();
    const projectId = id("project");
    transaction(() => {
      run("INSERT INTO projects (id, site_id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", projectId, userSession.site_id, userSession.user_id, name, timestamp, timestamp);
      for (const [sortOrder, file] of template.files.entries()) run("INSERT INTO project_files (id, project_id, path, content, language, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id("file"), projectId, file.path, file.content, file.language, sortOrder, timestamp, timestamp);
      createProjectVersion(projectId, `模板：${template.name}`, timestamp);
    });
    return json(res, 201, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", projectId)) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/settings$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再修改项目设置" });
    const projectId = url.pathname.split("/")[4];
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const name = String(payload.name || "").trim();
    const description = String(payload.description || "").trim();
    if (!name || name.length > 60) throw new Error("项目名称需要为 1 到 60 个字符");
    if (description.length > 400) throw new Error("项目简介不能超过 400 个字符");
    const coverUrl = projectCoverUrl(payload.coverUrl);
    run("UPDATE projects SET name = ?, description = ?, cover_url = ?, updated_at = ? WHERE id = ?", name, description, coverUrl, now(), project.id);
    return json(res, 200, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "DELETE" && /^\/api\/workspace\/projects\/[^/]+$/.test(url.pathname)) {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再删除项目" });
    const projectId = url.pathname.split("/")[4];
    const project = projectForUser(userSession, projectId);
    run("DELETE FROM projects WHERE id = ?", project.id);
    return json(res, 200, { deletedProjectId: project.id, workspace: workspacePayload(userSession) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/visibility$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再修改项目可见性" });
    const projectId = url.pathname.split("/")[4];
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const isPublic = payload.isPublic === true;
    const timestamp = now();
    run("UPDATE projects SET is_public = ?, published_at = ?, updated_at = ? WHERE id = ?", isPublic ? 1 : 0, isPublic ? (project.published_at || timestamp) : null, timestamp, project.id);
    return json(res, 200, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/files\/[^/]+$/.test(url.pathname)) {
    requireJson(req);
    if (!rateLimit(req, 90, "workspace-file-save")) return json(res, 429, { error: "保存过于频繁，请稍后重试" });
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再保存文件" });
    const [, , , , projectId, , fileId] = url.pathname.split("/");
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const content = String(payload.content || "");
    if (content.length > 500_000) throw new Error("单个文件不能超过 500 KB");
    const file = one("SELECT id FROM project_files WHERE id = ? AND project_id = ?", fileId, project.id);
    if (!file) throw httpError(404, "文件不存在");
    const timestamp = now();
    run("UPDATE project_files SET content = ?, updated_at = ? WHERE id = ?", content, timestamp, file.id);
    run("UPDATE projects SET updated_at = ? WHERE id = ?", timestamp, project.id);
    return json(res, 200, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/files$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再新建文件" });
    const projectId = url.pathname.split("/")[4];
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const filePath = normalizeGeneratedPath(payload.path);
    if (one("SELECT id FROM project_files WHERE project_id = ? AND path = ?", project.id, filePath)) throw new Error("同名文件已存在");
    const content = String(payload.content || "");
    if (content.length > 500_000) throw new Error("单个文件不能超过 500 KB");
    const timestamp = now();
    run("INSERT INTO project_files (id, project_id, path, content, language, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id("file"), project.id, filePath, content, languageForPath(filePath), one("SELECT COUNT(*) AS count FROM project_files WHERE project_id = ?", project.id).count, timestamp, timestamp);
    run("UPDATE projects SET updated_at = ? WHERE id = ?", timestamp, project.id);
    return json(res, 201, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/files\/[^/]+\/rename$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再重命名文件" });
    const [, , , , projectId, , fileId] = url.pathname.split("/");
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const filePath = normalizeGeneratedPath(payload.path);
    const file = one("SELECT * FROM project_files WHERE id = ? AND project_id = ?", fileId, project.id);
    if (!file) throw httpError(404, "文件不存在");
    if (file.path !== filePath && one("SELECT id FROM project_files WHERE project_id = ? AND path = ?", project.id, filePath)) throw new Error("同名文件已存在");
    const timestamp = now();
    run("UPDATE project_files SET path = ?, language = ?, updated_at = ? WHERE id = ?", filePath, languageForPath(filePath), timestamp, file.id);
    run("UPDATE projects SET updated_at = ? WHERE id = ?", timestamp, project.id);
    return json(res, 200, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "DELETE" && /^\/api\/workspace\/projects\/[^/]+\/files\/[^/]+$/.test(url.pathname)) {
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再删除文件" });
    const [, , , , projectId, , fileId] = url.pathname.split("/");
    const project = projectForUser(userSession, projectId);
    const file = one("SELECT * FROM project_files WHERE id = ? AND project_id = ?", fileId, project.id);
    if (!file) throw httpError(404, "文件不存在");
    if (one("SELECT COUNT(*) AS count FROM project_files WHERE project_id = ?", project.id).count <= 1) throw new Error("项目至少需要保留一个文件");
    run("DELETE FROM project_files WHERE id = ?", file.id);
    run("UPDATE projects SET updated_at = ? WHERE id = ?", now(), project.id);
    return json(res, 200, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/versions$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再创建版本" });
    const projectId = url.pathname.split("/")[4];
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const label = String(payload.label || "手动快照").trim().slice(0, 60) || "手动快照";
    const files = all("SELECT path, content, language FROM project_files WHERE project_id = ? ORDER BY sort_order, path", project.id);
    run("INSERT INTO project_versions (id, project_id, label, files_json, created_at) VALUES (?, ?, ?, ?, ?)", id("version"), project.id, label, JSON.stringify(files), now());
    return json(res, 201, { project: projectPayload(one("SELECT * FROM projects WHERE id = ?", project.id)) });
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/versions\/[^/]+\/restore$/.test(url.pathname)) {
    requireJson(req);
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再恢复版本" });
    const [, , , , projectId, , versionId] = url.pathname.split("/");
    const project = projectForUser(userSession, projectId);
    return json(res, 200, restoreProjectVersion(project, versionId));
  }
  if (method === "POST" && /^\/api\/workspace\/projects\/[^/]+\/generate$/.test(url.pathname)) {
    requireJson(req);
    if (!rateLimit(req, 8, "workspace-generate")) return json(res, 429, { error: "生成请求过于频繁，请稍后重试" });
    const userSession = userSessionFor(req);
    if (!userSession) return json(res, 401, { error: "请先登录后再使用 AI 生成" });
    const projectId = url.pathname.split("/")[4];
    const project = projectForUser(userSession, projectId);
    const payload = await body(req);
    const prompt = String(payload.prompt || "").trim();
    const modelId = String(payload.modelId || "").trim();
    if (prompt.length < 2 || prompt.length > 8_000) throw new Error("生成需求需为 2 到 8000 个字符");
    if (!modelId) throw new Error("请选择一个可用模型");
    return json(res, 200, await generateProject({ userSession, project, modelId, prompt }));
  }
  if ((method === "GET" || method === "POST") && url.pathname === "/api/payment/callback/epay") {
    const payload = method === "POST" ? await formBody(req) : Object.fromEntries(url.searchParams.entries());
    try {
      epayCallback(payload);
      return plain(res, 200, "success");
    } catch (error) {
      return plain(res, error.statusCode || 400, "fail");
    }
  }
  if ((method === "GET" || method === "POST") && url.pathname === "/api/payment/callback/codepay") {
    const payload = method === "POST" ? await formBody(req) : Object.fromEntries(url.searchParams.entries());
    try {
      codepayCallback(payload);
      return plain(res, 200, "success");
    } catch (error) {
      return plain(res, error.statusCode || 400, "fail");
    }
  }
  if (method === "POST" && url.pathname === "/api/auth/login") {
    requireJson(req);
    if (!rateLimit(req, 8, "login")) return json(res, 429, { error: "登录尝试过于频繁，请一分钟后重试" });
    const payload = await body(req);
    const username = String(payload.username || "").trim();
    let loginSession = null;
    if (username === "admin" && sameSecret(payload.password || "", adminPassword)) {
      loginSession = { username: "admin", displayName: "终极管理员", role: "ULTIMATE_ADMIN", siteId: null };
    } else {
      const account = one("SELECT * FROM management_accounts WHERE username = ?", username);
      if (account?.status === "ACTIVE" && passwordMatches(payload.password || "", account.password_hash)) {
        loginSession = { accountId: account.id, username: account.username, displayName: account.display_name, role: account.role, siteId: account.site_id };
      }
    }
    if (!loginSession) {
      return json(res, 401, { error: "账号或密码错误" });
    }
    const token = crypto.randomBytes(32).toString("base64url");
    const key = crypto.createHash("sha256").update(token).digest("hex");
    sessions.set(key, { ...loginSession, expiresAt: Date.now() + SESSION_TTL });
    const secure = isProduction ? "; Secure" : "";
    res.setHeader("Set-Cookie", `vibeport_admin=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL / 1000}${secure}`);
    return json(res, 200, { user: publicManagementSession(loginSession) });
  }
  const session = sessionFor(req);
  if (method === "GET" && url.pathname === "/api/auth/me") {
    return session ? json(res, 200, { user: publicManagementSession(session) }) : json(res, 401, { error: "请先登录" });
  }
  if (method === "POST" && url.pathname === "/api/auth/logout") {
    requireJson(req);
    if (session) sessions.delete(session.key);
    res.setHeader("Set-Cookie", `vibeport_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isProduction ? "; Secure" : ""}`);
    return json(res, 200, { ok: true });
  }
  if (!session) return json(res, 401, { error: "后台登录已过期，请重新登录" });
  requireJson(req);
  if (method === "GET" && url.pathname === "/api/license-service/activations") {
    requireLicenseIssuer(session);
    return json(res, 200, { activations: all("SELECT license_id AS licenseId, hostname, status, activated_at AS activatedAt, last_seen_at AS lastSeenAt, last_ip AS lastIp, installation_public_key AS installationPublicKey FROM commercial_license_activations ORDER BY last_seen_at DESC LIMIT 500").map((item) => ({ ...item, installationFingerprint: crypto.createHash("sha256").update(item.installationPublicKey).digest("hex").slice(0, 16), installationPublicKey: undefined })) });
  }
  if (method === "POST" && url.pathname === "/api/license-service/issue") {
    requireLicenseIssuer(session);
    return json(res, 201, issueCommercialLicense(await body(req)));
  }
  if (method === "POST" && /^\/api\/license-service\/activations\/[^/]+$/.test(url.pathname)) {
    requireLicenseIssuer(session);
    const licenseId = url.pathname.split("/")[4];
    const payload = await body(req);
    const action = String(payload.action || "").toUpperCase();
    const activation = one("SELECT * FROM commercial_license_activations WHERE license_id = ?", licenseId);
    if (!activation) throw httpError(404, "授权绑定不存在");
    if (action === "MIGRATE") run("DELETE FROM commercial_license_activations WHERE license_id = ?", licenseId);
    else if (["SUSPEND", "REVOKE", "RESUME"].includes(action)) run("UPDATE commercial_license_activations SET status = ? WHERE license_id = ?", action === "RESUME" ? "ACTIVE" : action === "SUSPEND" ? "SUSPENDED" : "REVOKED", licenseId);
    else throw new Error("不支持的授权操作");
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && url.pathname === "/api/commercial-license/activate") return json(res, 200, { license: await activateCommercialLicense() });
  if (method === "GET" && url.pathname === "/api/admin/announcements") {
    const siteId = url.searchParams.get("siteId") || session.siteId || "site_root_agent";
    requireManagedSite(session, siteId);
    return json(res, 200, { announcements: announcementsForSite(siteId) });
  }
  if (method === "GET" && url.pathname === "/api/sites") {
    const ids = manageableSiteIds(session);
    const placeholders = ids.map(() => "?").join(",");
    return json(res, 200, { sites: ids.length ? all(`SELECT * FROM sites WHERE id IN (${placeholders}) ORDER BY created_at`, ...ids).map(publicSite) : [] });
  }
  if (method === "GET" && url.pathname === "/api/commercial-license") return json(res, 200, { license: commercialLicenseStatus() });
  if (method === "GET" && /^\/api\/sites\/[^/]+\/redeem-code-batches$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { batches: listRedeemCodeBatches(siteId) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/recharge-packages$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    const packageOrders = all("SELECT o.*, u.email AS user_email, u.display_name AS user_name FROM payment_orders o LEFT JOIN users u ON u.id = o.target_user_id WHERE o.target_site_id = ? AND o.order_type IN ('VIP_PURCHASE', 'CREDIT_PACKAGE') ORDER BY o.created_at DESC LIMIT 100", siteId).map((order) => {
      let metadata = {};
      try { metadata = JSON.parse(order.metadata_json || "{}"); } catch {}
      return { id: order.id, orderType: order.order_type, packageName: metadata.packageName || "充值套餐", userEmail: order.user_email, userName: order.user_name, amount: money(order.amount_cents), credit: money(order.credit_cents), provider: order.provider, status: order.status, createdAt: order.created_at, paidAt: order.paid_at };
    });
    return json(res, 200, { packages: listRechargePackages(siteId), packageOrders });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/announcements$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { announcements: all("SELECT * FROM announcements WHERE site_id = ? ORDER BY updated_at DESC", siteId) });
  }
  if (method === "POST" && url.pathname === "/api/announcements") {
    const payload = await body(req);
    return json(res, 200, { announcement: saveAnnouncement(payload, session) });
  }
  if (method === "POST" && url.pathname === "/api/recharge-packages") {
    const payload = await body(req);
    requireManagedSite(session, payload.siteId);
    return json(res, 200, { package: saveRechargePackage(payload) });
  }
  if (method === "POST" && url.pathname === "/api/redeem-code-batches") {
    const payload = await body(req);
    requireManagedSite(session, payload.siteId);
    return json(res, 201, createRedeemCodeBatch(payload));
  }
  if (method === "POST" && /^\/api\/redeem-code-batches\/[^/]+\/revoke$/.test(url.pathname)) {
    const batchId = url.pathname.split("/")[3];
    const payload = await body(req);
    requireManagedSite(session, payload.siteId);
    const batch = one("SELECT site_id FROM redeem_code_batches WHERE id = ?", batchId);
    if (batch && batch.site_id !== String(payload.siteId || "")) throw httpError(403, "无权操作该兑换码批次");
    return json(res, 200, { batch: revokeRedeemCodeBatch(batchId, String(payload.siteId || "")) });
  }
  if (method === "GET" && url.pathname === "/api/ai-channels") {
    const siteId = url.searchParams.get("siteId") || "site_root_agent";
    requireManagedSite(session, siteId);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能管理上游 AI 渠道");
    return json(res, 200, { channels: all("SELECT * FROM ai_channels WHERE site_id = ? ORDER BY priority, created_at", siteId).map(publicAiChannel) });
  }
  if (method === "POST" && url.pathname === "/api/ai-channels") {
    const payload = await body(req);
    requireManagedSite(session, payload.siteId);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能管理上游 AI 渠道");
    requireCommercialFeature("CUSTOM_UPSTREAMS", payload.siteId);
    return json(res, 201, { channel: saveAiChannel(payload) });
  }
  if (method === "POST" && url.pathname === "/api/ai-channels/discover-models") {
    const payload = await body(req);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能测试上游 AI 渠道");
    const channel = payload.channelId ? one("SELECT site_id FROM ai_channels WHERE id = ?", payload.channelId) : null;
    requireManagedSite(session, channel?.site_id || payload.siteId);
    requireCommercialFeature("CUSTOM_UPSTREAMS", channel?.site_id || payload.siteId);
    const result = await discoverAiModels({
      channelId: payload.channelId,
      provider: payload.provider,
      baseUrl: payload.baseUrl,
      apiKey: payload.apiKey,
      timeoutMs: payload.timeoutMs,
      userAgent: payload.userAgent
    });
    return json(res, 200, result);
  }
  if (method === "POST" && url.pathname === "/api/ai-channels/test-connection") {
    const payload = await body(req);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能测试上游 AI 渠道");
    const channel = payload.channelId ? one("SELECT site_id FROM ai_channels WHERE id = ?", payload.channelId) : null;
    requireManagedSite(session, channel?.site_id || payload.siteId);
    requireCommercialFeature("CUSTOM_UPSTREAMS", channel?.site_id || payload.siteId);
    const result = await discoverAiModels({
      channelId: payload.channelId,
      provider: payload.provider,
      baseUrl: payload.baseUrl,
      apiKey: payload.apiKey,
      timeoutMs: payload.timeoutMs,
      userAgent: payload.userAgent
    });
    return json(res, 200, {
      healthy: true,
      provider: result.provider,
      baseUrl: result.baseUrl,
      modelCount: result.count,
      latencyMs: result.latencyMs
    });
  }
  if (method === "DELETE" && /^\/api\/ai-channels\/[^/]+$/.test(url.pathname)) {
    const channelId = url.pathname.split("/")[3];
    const channel = one("SELECT * FROM ai_channels WHERE id = ?", channelId);
    if (!channel) throw new Error("AI 渠道不存在");
    requireManagedSite(session, channel.site_id);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能删除上游 AI 渠道");
    requireCommercialFeature("CUSTOM_UPSTREAMS", channel.site_id);
    run("DELETE FROM ai_channels WHERE id = ?", channel.id);
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && /^\/api\/ai-channels\/[^/]+\/health$/.test(url.pathname)) {
    const channelId = url.pathname.split("/")[3];
    const channel = one("SELECT site_id FROM ai_channels WHERE id = ?", channelId);
    if (!channel) throw new Error("AI 渠道不存在");
    requireManagedSite(session, channel.site_id);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能测试上游 AI 渠道");
    requireCommercialFeature("CUSTOM_UPSTREAMS", channel.site_id);
    return json(res, 200, await checkAiChannel(channelId));
  }
  if (method === "GET" && url.pathname === "/api/dashboard") {
    const siteId = url.searchParams.get("siteId") || "site_root_agent";
    requireManagedSite(session, siteId);
    return json(res, 200, dashboardFor(siteId));
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/tree$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { sites: listDescendants(siteId) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/report$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { report: reportFor(siteId) });
  }
  if (method === "GET" && url.pathname === "/api/models") return json(res, 200, { models: all("SELECT * FROM model_catalog WHERE enabled = 1") });
  if (method === "GET" && /^\/api\/sites\/[^/]+\/model-prices$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { prices: all(`
      WITH RECURSIVE ancestors(id, parent_site_id) AS (
        SELECT id, parent_site_id FROM sites WHERE id = ?
        UNION ALL
        SELECT s.id, s.parent_site_id FROM sites s JOIN ancestors ON s.id = ancestors.parent_site_id
      )
      SELECT p.*, m.display_name, m.source,
        (SELECT GROUP_CONCAT(DISTINCT c.name)
          FROM ai_channel_model_routes r JOIN ai_channels c ON c.id = r.channel_id
          WHERE r.catalog_model_id = m.id AND r.enabled = 1 AND c.site_id IN (SELECT id FROM ancestors)) AS channel_names,
        (SELECT COUNT(DISTINCT c.id)
          FROM ai_channel_model_routes r JOIN ai_channels c ON c.id = r.channel_id
          WHERE r.catalog_model_id = m.id AND r.enabled = 1 AND c.site_id IN (SELECT id FROM ancestors)) AS channel_count
      FROM model_prices p
      JOIN model_catalog m ON m.id = p.model_id
      WHERE p.site_id = ?
        AND EXISTS (
          SELECT 1 FROM ai_channel_model_routes r JOIN ai_channels c ON c.id = r.channel_id
          WHERE r.catalog_model_id = m.id AND r.enabled = 1 AND c.site_id IN (SELECT id FROM ancestors)
        )
      ORDER BY m.display_name
    `, siteId, siteId).map((price) => ({
      ...publicModelPrice(price),
      channel_names: price.channel_names ? price.channel_names.split(",") : []
    })) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/ledger$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { entries: all("SELECT * FROM ledger_entries WHERE site_id = ? ORDER BY created_at DESC", siteId).map((entry) => ({ ...entry, amount: money(entry.amount_cents) })) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/payment-channels$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { channels: all("SELECT * FROM payment_channels WHERE site_id = ? ORDER BY created_at", siteId).map(publicChannel) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/users$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const ids = descendantIds(requireManagedSite(session, siteId).id);
    const placeholders = ids.map(() => "?").join(",");
    return json(res, 200, { users: all(`
      SELECT u.*, s.display_name AS site_name, s.hostname,
        COALESCE((SELECT SUM(g.remaining_cents) FROM bonus_grants g WHERE g.user_id = u.id AND g.site_id = u.site_id AND g.remaining_cents > 0 AND g.expires_at > ?), 0) AS gift_balance_cents,
        COALESCE((SELECT -SUM(b.amount_cents) FROM bonus_ledger_entries b WHERE b.user_id = u.id AND b.site_id = u.site_id AND b.event_type = 'MODEL_USAGE'), 0) AS gift_used_cents
      FROM users u JOIN sites s ON s.id = u.site_id
      WHERE u.site_id IN (${placeholders}) ORDER BY u.created_at DESC
    `, now(), ...ids).map((user) => ({ ...user, vip_active: Boolean(user.vip_expires_at && user.vip_expires_at > now()), wallet: money(user.wallet_cents), gift_balance: money(user.gift_balance_cents), gift_used: money(user.gift_used_cents) })) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/orders$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const ids = descendantIds(requireManagedSite(session, siteId).id);
    const placeholders = ids.map(() => "?").join(",");
    return json(res, 200, { orders: all(`
      SELECT o.*, s.display_name AS site_name, s.hostname, u.email AS user_email
      FROM payment_orders o
      LEFT JOIN sites s ON s.id = o.target_site_id
      LEFT JOIN users u ON u.id = o.target_user_id
      WHERE o.target_site_id IN (${placeholders}) ORDER BY o.created_at DESC
    `, ...ids).map((order) => ({ ...order, amount: money(order.amount_cents), credit: money(order.credit_cents) })) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/usage$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const ids = descendantIds(requireManagedSite(session, siteId).id);
    const placeholders = ids.map(() => "?").join(",");
    return json(res, 200, { usage: all(`
      SELECT r.*, s.hostname, u.email AS user_email, m.display_name AS model_name
      FROM usage_records r
      JOIN sites s ON s.id = r.site_id
      JOIN users u ON u.id = r.user_id
      JOIN model_catalog m ON m.id = r.model_id
      WHERE r.site_id IN (${placeholders}) ORDER BY r.created_at DESC LIMIT 200
    `, ...ids).map((record) => ({ ...record, user_charge: money(record.user_charge_cents) })) });
  }
  if (method === "POST" && url.pathname === "/api/sites") {
    const payload = await body(req);
    requireManagedSite(session, payload.parentSiteId);
    if (session.role === "ADMIN") throw httpError(403, "分站管理员不能创建下级站点");
    requireCommercialFeature("SUBSITES", payload.parentSiteId);
    const created = createSite(payload);
    return json(res, 201, created);
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/email-settings$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const site = requireManagedSite(session, siteId);
    if (!["SUPER_ADMIN", "ULTIMATE_ADMIN"].includes(session.role)) throw httpError(403, "只有超级管理员可以配置注册与 SMTP 邮件服务");
    const payload = await body(req);
    const previous = smtpConfigForSite(site) || {};
    const host = String(payload.smtpHost || previous.host || "").trim().toLowerCase();
    const port = Math.trunc(Number(payload.smtpPort || previous.port || 587));
    const username = String(payload.smtpUsername || previous.username || "").trim();
    const password = String(payload.smtpPassword || "").trim() || previous.password || "";
    const from = String(payload.smtpFrom || previous.from || username).trim();
    const fromName = String(payload.smtpFromName || previous.fromName || "").trim().slice(0, 80);
    const security = ["STARTTLS", "SSL", "NONE"].includes(payload.smtpSecurity) ? payload.smtpSecurity : previous.security || "STARTTLS";
    const enabled = Boolean(payload.emailVerificationEnabled);
    const allowlist = normalizedEmailAllowlist(payload.emailAllowlist);
    const wantsSmtp = host || username || password || Boolean(site.smtp_config_ciphertext);
    if (wantsSmtp && (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from) || !password)) throw new Error("请完整填写有效的 SMTP 主机、端口、发件邮箱和授权码");
    if (enabled && !wantsSmtp) throw new Error("开启邮箱验证前必须先配置 SMTP 邮件服务");
    const config = wantsSmtp ? encryptConfig({ host, port, username, password, from, fromName, security }) : null;
    run("UPDATE sites SET email_verification_enabled = ?, email_allowlist = ?, smtp_config_ciphertext = ?, updated_at = ? WHERE id = ?", enabled ? 1 : 0, allowlist, config, now(), site.id);
    return json(res, 200, { site: publicSite(siteOrThrow(site.id)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/auth-footer$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const site = requireManagedSite(session, siteId);
    if (!["SUPER_ADMIN", "ULTIMATE_ADMIN"].includes(session.role)) throw httpError(403, "只有超级管理员可以配置登录页底部广告");
    const payload = await body(req);
    const html = sanitizeFooterHtml(payload.html);
    run("UPDATE sites SET auth_footer_html = ?, updated_at = ? WHERE id = ?", html, now(), site.id);
    return json(res, 200, { site: publicSite(siteOrThrow(site.id)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/oauth-settings$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const site = requireManagedSite(session, siteId);
    if (!["SUPER_ADMIN", "ULTIMATE_ADMIN"].includes(session.role)) throw httpError(403, "只有超级管理员可以配置第三方登录");
    const payload = await body(req);
    const provider = payload.provider === "github" ? "github" : payload.provider === "google" ? "google" : "";
    if (!provider) throw new Error("不支持的第三方登录提供商");
    const previous = oauthConfigForSite(site, provider) || {};
    const clientId = String(payload.clientId || previous.clientId || "").trim();
    const clientSecret = String(payload.clientSecret || "").trim() || previous.clientSecret || "";
    const enabled = Boolean(payload.enabled);
    if (enabled && (!clientId || !clientSecret || clientId.length > 300 || clientSecret.length > 600)) throw new Error("开启第三方登录前请填写 Client ID 和 Client Secret");
    const configColumn = provider === "github" ? "oauth_github_ciphertext" : "oauth_google_ciphertext";
    const enabledColumn = provider === "github" ? "oauth_github_enabled" : "oauth_google_enabled";
    const config = clientId && clientSecret ? encryptConfig({ clientId, clientSecret }) : null;
    run(`UPDATE sites SET ${enabledColumn} = ?, ${configColumn} = ?, updated_at = ? WHERE id = ?`, enabled ? 1 : 0, config, now(), site.id);
    return json(res, 200, { site: publicSite(siteOrThrow(site.id)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/email-test$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const site = requireManagedSite(session, siteId);
    if (!["SUPER_ADMIN", "ULTIMATE_ADMIN"].includes(session.role)) throw httpError(403, "只有超级管理员可以发送 SMTP 测试邮件");
    const payload = await body(req);
    const recipient = String(payload.to || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new Error("请输入用于测试的收件邮箱");
    await sendSmtpMail(site, { to: recipient, subject: "Vibeport SMTP 配置测试", text: `这是一封来自 ${site.display_name} 的测试邮件。\n\n若你收到它，说明 SMTP 邮件服务已连接成功。` });
    return json(res, 200, { ok: true });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/external-api$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const site = requireManagedSite(session, siteId);
    if (!["ADMIN", "SUPER_ADMIN", "ULTIMATE_ADMIN"].includes(session.role)) throw httpError(403, "只有站点管理员及以上角色可以配置外部 API 令牌");
    const payload = await body(req);
    run("UPDATE sites SET external_api_enabled = ?, updated_at = ? WHERE id = ?", payload.enabled ? 1 : 0, now(), site.id);
    return json(res, 200, { site: publicSite(siteOrThrow(site.id)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/trial$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const payload = await body(req);
    requireManagedSite(session, siteId);
    const creditCents = payload.credit === undefined ? siteOrThrow(siteId).trial_credit_cents : toCents(payload.credit);
    const expiresHours = payload.expiresHours === undefined ? siteOrThrow(siteId).trial_expires_hours : Math.trunc(Number(payload.expiresHours));
    if (creditCents < 0 || creditCents > 1_000_000) throw new Error("试用额度需在 0 到 10000 之间");
    if (!Number.isInteger(expiresHours) || expiresHours < 1 || expiresHours > 720) throw new Error("试用有效期需为 1 到 720 小时");
    run("UPDATE sites SET trial_enabled = ?, trial_credit_cents = ?, trial_expires_hours = ?, updated_at = ? WHERE id = ?", payload.enabled ? 1 : 0, creditCents, expiresHours, now(), siteId);
    return json(res, 200, { site: publicSite(siteOrThrow(siteId)) });
  }
  if (method === "GET" && /^\/api\/sites\/[^/]+\/marketing-activities$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    requireManagedSite(session, siteId);
    return json(res, 200, { activities: listMarketingActivities(siteId, { admin: true }) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/marketing-activities$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    return json(res, 200, { activity: saveMarketingActivity(session, siteId, await body(req)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/check-in$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const payload = await body(req);
    requireManagedSite(session, siteId);
    const minRewardCents = toCents(payload.minReward);
    const maxRewardCents = toCents(payload.maxReward);
    const streakBonusPercent = Math.trunc(Number(payload.streakBonusPercent));
    const streakCapDays = Math.trunc(Number(payload.streakCapDays));
    if (minRewardCents < 1 || maxRewardCents < minRewardCents || maxRewardCents > 1_000_000) throw new Error("签到额度需大于 0，且最大值不能低于最小值或超过 10000");
    if (!Number.isInteger(streakBonusPercent) || streakBonusPercent < 0 || streakBonusPercent > 500) throw new Error("连签加成需为 0-500 的整数百分比");
    if (!Number.isInteger(streakCapDays) || streakCapDays < 1 || streakCapDays > 30) throw new Error("连签封顶天数需为 1-30");
    run("UPDATE sites SET checkin_enabled = ?, checkin_min_reward_cents = ?, checkin_max_reward_cents = ?, checkin_streak_bonus_percent = ?, checkin_streak_cap_days = ?, updated_at = ? WHERE id = ?",
      payload.enabled ? 1 : 0, minRewardCents, maxRewardCents, streakBonusPercent, streakCapDays, now(), siteId);
    return json(res, 200, { site: publicSite(siteOrThrow(siteId)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/status$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const payload = await body(req);
    requireManagedSite(session, siteId);
    const status = payload.status === "SUSPENDED" ? "SUSPENDED" : "ACTIVE";
    run("UPDATE sites SET status = ?, updated_at = ? WHERE id = ?", status, now(), siteId);
    return json(res, 200, { site: publicSite(siteOrThrow(siteId)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/agent-slots$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const payload = await body(req);
    const site = requireManagedSite(session, siteId);
    if (session.role !== "ULTIMATE_ADMIN" && site.id === session.siteId) throw httpError(403, "本级代理名额需由直接上级分配");
    if (site.node_type === "STATION") throw new Error("普通分站不能持有代理名额");
    const total = Math.trunc(Number(payload.total));
    if (!Number.isInteger(total) || total < site.agent_slots_used || total > 1_000_000) throw new Error(`代理名额不能少于已使用的 ${site.agent_slots_used} 个`);
    run("UPDATE sites SET agent_slots_total = ?, updated_at = ? WHERE id = ?", total, now(), siteId);
    return json(res, 200, { site: publicSite(siteOrThrow(siteId)) });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/economy$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const payload = await body(req);
    requireManagedSite(session, siteId);
    const label = String(payload.creditLabel || "额度").trim().slice(0, 12);
    const rate = Math.trunc(Number(payload.creditsPerCny));
    if (!label || !Number.isInteger(rate) || rate < 1 || rate > 1_000_000) throw new Error("积分换算比例必须是 1 到 1,000,000 的整数");
    run("UPDATE sites SET credit_label = ?, credits_per_cny = ?, updated_at = ? WHERE id = ?", label, rate, now(), siteId);
    return json(res, 200, { site: publicSite(siteOrThrow(siteId)), note: "新换算比例只应应用于之后创建的充值订单" });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/model-prices\/[^/]+$/.test(url.pathname)) {
    const [, , , siteId, , modelId] = url.pathname.split("/");
    const payload = await body(req);
    const site = requireManagedSite(session, siteId);
    const existing = one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", site.id, modelId);
    if (!existing) throw new Error("该站点没有此模型的价格配置");
    const retailMultiplier = payload.retailMultiplier === undefined
      ? existing.retail_multiplier_milli
      : multiplierMilli(payload.retailMultiplier, "用户倍率");
    const childMultiplier = payload.childMultiplier === undefined
      ? existing.child_multiplier_milli
      : multiplierMilli(payload.childMultiplier, "下级倍率");
    const enabled = payload.enabled === undefined ? existing.enabled : payload.enabled === false ? 0 : 1;
    run(
      "UPDATE model_prices SET retail_multiplier_milli = ?, child_multiplier_milli = ?, enabled = ? WHERE site_id = ? AND model_id = ?",
      retailMultiplier, childMultiplier, enabled, site.id, modelId
    );
    recalculateModelPriceTree(site.id, modelId);
    const price = publicModelPrice(one("SELECT * FROM model_prices WHERE site_id = ? AND model_id = ?", site.id, modelId));
    return json(res, 200, {
      price,
      warning: price.pricing_ready ? null : "该模型尚未配置基础价格，倍率已保存；配置基础价后才会产生正确的计费价格"
    });
  }
  if (method === "POST" && /^\/api\/sites\/[^/]+\/payment-channels$/.test(url.pathname)) {
    const siteId = url.pathname.split("/")[3];
    const payload = await body(req);
    requireManagedSite(session, siteId);
    const provider = String(payload.provider || "").toUpperCase();
    if (!["EPAY", "CODEPAY"].includes(provider)) throw new Error("只支持易支付或码支付渠道");
    const merchantRef = String(payload.merchantId || "").trim();
    if (!merchantRef || !payload.credentials || typeof payload.credentials !== "object") throw new Error("需要商户标识和支付凭据");
    const credentials = {
      apiUrl: paymentGatewayUrl(payload.credentials.apiUrl),
      secret: String(payload.credentials.secret || "").trim()
    };
    if (!credentials.secret || credentials.secret.length > 500) throw new Error("商户密钥无效");
    const channelId = id("pay");
    run(
      `INSERT INTO payment_channels (id, site_id, provider, display_name, merchant_ref, credentials_ciphertext, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(site_id, provider) DO UPDATE SET display_name = excluded.display_name, merchant_ref = excluded.merchant_ref, credentials_ciphertext = excluded.credentials_ciphertext, enabled = excluded.enabled, updated_at = excluded.updated_at`,
      channelId, siteId, provider, String(payload.displayName || provider), merchantRef, encryptConfig(credentials), payload.enabled === false ? 0 : 1, now(), now()
    );
    const channel = one("SELECT * FROM payment_channels WHERE site_id = ? AND provider = ?", siteId, provider);
    return json(res, 201, { channel: publicChannel(channel) });
  }
  if (method === "POST" && url.pathname === "/api/payment-orders") {
    const payload = await body(req);
    const type = payload.type === "SERVICE_TOPUP" ? "SERVICE_TOPUP" : "USER_TOPUP";
    const targetSite = siteOrThrow(payload.targetSiteId);
    requireManagedSite(session, targetSite.id);
    if (payload.payerSiteId) requireManagedSite(session, payload.payerSiteId);
    if (type === "USER_TOPUP") userOrThrow(payload.targetUserId, targetSite.id);
    if (type === "SERVICE_TOPUP") {
      if (!targetSite.parent_site_id) throw new Error("根代理无需向上级充值服务余额");
      if (payload.payerSiteId !== targetSite.id) throw new Error("服务余额订单必须由目标分站创建");
    }
    const receiver = paymentReceiver(type, targetSite);
    const provider = String(payload.provider || "MANUAL").toUpperCase();
    if (provider !== "MANUAL" && !one("SELECT id FROM payment_channels WHERE site_id = ? AND provider = ? AND enabled = 1", receiver.id, provider)) {
      throw new Error("收款站点未启用所选支付渠道");
    }
    const amount = toCents(payload.amount);
    const credit = payload.creditAmount === undefined ? amount * targetSite.credits_per_cny : toCents(payload.creditAmount);
    const order = { id: id("ord"), type, targetSite, amount, credit };
    run(
      "INSERT INTO payment_orders (id, order_type, payer_site_id, target_site_id, target_user_id, amount_cents, credit_cents, provider, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      order.id, type, payload.payerSiteId || null, targetSite.id, payload.targetUserId || null, amount, credit, provider, JSON.stringify(payload.metadata || {}), now()
    );
    return json(res, 201, { order: { ...order, amount: money(amount), credit: money(credit), status: "PENDING" } });
  }
  if (method === "POST" && /^\/api\/payment-orders\/[^/]+\/confirm$/.test(url.pathname)) {
    const orderId = url.pathname.split("/")[3];
    const order = one("SELECT target_site_id FROM payment_orders WHERE id = ?", orderId);
    if (!order) throw new Error("订单不存在");
    requireManagedSite(session, order.target_site_id);
    return json(res, 200, confirmOrder(orderId));
  }
  if (method === "POST" && url.pathname === "/api/usage/settle") {
    const payload = await body(req);
    requireManagedSite(session, payload.siteId);
    return json(res, 200, settleUsage(payload));
  }
  return false;
}

const port = Number(process.argv[2] || 4173);

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  try {
    securityHeaders(res);
    if (!rateLimit(req)) return json(res, 429, { error: "请求过于频繁" });
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/v1/")) {
      const handled = await api(req, res, url);
      if (handled !== false) return;
      return json(res, 404, { error: "接口不存在" });
    }
    const requested = url.pathname === "/" ? "/demo.html" : decodeURIComponent(url.pathname);
    const file = path.resolve(root, `.${requested}`);
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) return res.writeHead(403).end("Forbidden");
    fs.readFile(file, (error, content) => {
      if (error) return res.writeHead(404).end("Not found");
      res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
      res.end(content);
    });
  } catch (error) {
    json(res, error.statusCode || 400, { error: error.message || "请求失败" });
  }
}).listen(port, "127.0.0.1", () => console.log(`Vibeport: http://127.0.0.1:${port}`));
