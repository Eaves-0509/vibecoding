const crypto = require("crypto");

const COMMERCIAL_FEATURES = new Set(["CUSTOM_UPSTREAMS", "SUBSITES"]);

function decodeBase64Url(value) {
  const source = String(value || "");
  if (!/^[A-Za-z0-9_-]+$/.test(source)) throw new Error("授权码编码无效");
  return Buffer.from(source, "base64url");
}

function hostnameMatches(hostname, rule) {
  const host = String(hostname || "").trim().toLowerCase();
  const pattern = String(rule || "").trim().toLowerCase();
  if (!host || !pattern) return false;
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1;
  return host === pattern;
}

function signedPayload(key) {
  const rawKey = String(key || "").trim();
  if (!rawKey || rawKey.length > 12_000) throw new Error("授权长度异常");
  const parts = rawKey.split(".");
  if (parts.length !== 2) throw new Error("授权格式无效");
  return { payloadBytes: decodeBase64Url(parts[0]), signature: decodeBase64Url(parts[1]) };
}

function validActivationUrl(value) {
  if (!value) return "";
  try {
    const parsed = new URL(String(value));
    const localDevelopment = process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(localDevelopment && parsed.protocol === "http:")) return "";
    return parsed.toString();
  } catch { return ""; }
}

function verifyCommercialLicense({ key, publicKey, now = new Date() } = {}) {
  const rawKey = String(key || "").trim();
  const pem = String(publicKey || "").trim().replaceAll("\\n", "\n");
  if (!rawKey) return { valid: false, reason: "未配置商业授权" };
  if (!pem) return { valid: false, reason: "未配置商业授权公钥" };
  try {
    const { payloadBytes, signature } = signedPayload(rawKey);
    if (signature.length !== 64) return { valid: false, reason: "商业授权签名无效" };
    if (!crypto.verify(null, payloadBytes, pem, signature)) return { valid: false, reason: "商业授权验签失败" };
    const payload = JSON.parse(payloadBytes.toString("utf8"));
    if (!payload || payload.version !== 1 || typeof payload.licenseId !== "string" || !Array.isArray(payload.features)) return { valid: false, reason: "商业授权内容无效" };
    const expiresAt = payload.expiresAt ? new Date(payload.expiresAt) : null;
    if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now)) return { valid: false, reason: "商业授权已过期" };
    const features = [...new Set(payload.features.filter((feature) => COMMERCIAL_FEATURES.has(feature)))];
    if (!features.length) return { valid: false, reason: "商业授权未包含可用功能" };
    const hostnames = Array.isArray(payload.hostnames) ? [...new Set(payload.hostnames.map((item) => String(item || "").trim().toLowerCase()).filter((item) => /^[a-z0-9*.-]+$/.test(item)))] : [];
    return { valid: true, licenseId: payload.licenseId.slice(0, 120), issuedTo: String(payload.issuedTo || "").slice(0, 160), expiresAt: expiresAt?.toISOString() || null, features, hostnames, activationUrl: validActivationUrl(payload.activationUrl) };
  } catch {
    return { valid: false, reason: "商业授权无法解析" };
  }
}

function signActivationLease(payload, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return `${bytes.toString("base64url")}.${crypto.sign(null, bytes, privateKey).toString("base64url")}`;
}

function verifyActivationLease({ key, publicKey, licenseId, hostname, installationPublicKey, now = new Date() } = {}) {
  const pem = String(publicKey || "").trim().replaceAll("\\n", "\n");
  if (!pem) return { valid: false, reason: "未配置商业授权公钥" };
  try {
    const { payloadBytes, signature } = signedPayload(key);
    if (signature.length !== 64 || !crypto.verify(null, payloadBytes, pem, signature)) return { valid: false, reason: "激活租约验签失败" };
    const payload = JSON.parse(payloadBytes.toString("utf8"));
    const expiresAt = new Date(payload.expiresAt);
    if (!payload || payload.version !== 1 || payload.type !== "ACTIVATION_LEASE" || payload.licenseId !== licenseId || payload.hostname !== hostname || payload.installationPublicKey !== installationPublicKey) return { valid: false, reason: "激活租约不匹配" };
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now) return { valid: false, reason: "激活租约已过期" };
    const features = [...new Set((payload.features || []).filter((feature) => COMMERCIAL_FEATURES.has(feature)))];
    return { valid: true, expiresAt: expiresAt.toISOString(), features };
  } catch { return { valid: false, reason: "激活租约无法解析" }; }
}

function licenseAllows(license, feature, hostname) {
  if (!license?.valid || !license.features?.includes(feature)) return false;
  return !license.hostnames?.length || license.hostnames.some((rule) => hostnameMatches(hostname, rule));
}

module.exports = { verifyCommercialLicense, verifyActivationLease, signActivationLease, licenseAllows, hostnameMatches };
