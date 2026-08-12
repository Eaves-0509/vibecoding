const crypto = require("crypto");
const { verifyCommercialLicense, verifyActivationLease, signActivationLease, licenseAllows } = require("../lib/commercial-license");

let checks = 0;
function assert(condition, message) {
  if (!condition) throw new Error(message);
  checks += 1;
}

function signedLicense(payload, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return `${bytes.toString("base64url")}.${crypto.sign(null, bytes, privateKey).toString("base64url")}`;
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const publicPem = publicKey.export({ type: "spki", format: "pem" });
const now = new Date("2026-08-06T00:00:00.000Z");
const payload = { version: 1, licenseId: "lic_test_001", issuedTo: "测试商户", expiresAt: "2027-08-06T00:00:00.000Z", features: ["CUSTOM_UPSTREAMS", "SUBSITES"], hostnames: ["agent.example.com", "*.agent.example.com"] };
const license = verifyCommercialLicense({ key: signedLicense(payload, privateKey), publicKey: publicPem, now });

assert(license.valid, "有效 Ed25519 签名的商业授权应通过验签");
assert(licenseAllows(license, "CUSTOM_UPSTREAMS", "agent.example.com"), "授权应允许根站使用自定义上游");
assert(licenseAllows(license, "SUBSITES", "abc.agent.example.com"), "授权应允许绑定域名下的子站使用分站功能");
assert(!licenseAllows(license, "SUBSITES", "other.example.com"), "授权不能用于未绑定域名");
assert(!licenseAllows(license, "UNKNOWN", "agent.example.com"), "授权不能解锁未声明功能");

const signed = signedLicense(payload, privateKey);
const [signedPayload, signedSignature] = signed.split(".");
const tamperedSignature = `${signedSignature.startsWith("A") ? "B" : "A"}${signedSignature.slice(1)}`;
const tampered = verifyCommercialLicense({ key: `${signedPayload}.${tamperedSignature}`, publicKey: publicPem, now });
assert(!tampered.valid, "篡改后的授权必须验签失败");
const expired = verifyCommercialLicense({ key: signedLicense({ ...payload, expiresAt: "2026-08-05T00:00:00.000Z" }, privateKey), publicKey: publicPem, now });
assert(!expired.valid, "过期授权必须失效");
const invalidPublicKey = verifyCommercialLicense({ key: signedLicense(payload, privateKey), publicKey: "not-a-pem", now });
assert(!invalidPublicKey.valid, "无效公钥不能通过授权校验");

const leasePayload = { version: 1, type: "ACTIVATION_LEASE", licenseId: payload.licenseId, hostname: "agent.example.com", installationPublicKey: "-----BEGIN PUBLIC KEY-----\\nmock\\n-----END PUBLIC KEY-----", features: payload.features, expiresAt: "2026-08-20T00:00:00.000Z" };
const lease = verifyActivationLease({ key: signActivationLease(leasePayload, privateKey), publicKey: publicPem, licenseId: payload.licenseId, hostname: leasePayload.hostname, installationPublicKey: leasePayload.installationPublicKey, now });
assert(lease.valid && lease.features.includes("SUBSITES"), "有效的在线激活租约应通过验签");
const wrongInstallLease = verifyActivationLease({ key: signActivationLease(leasePayload, privateKey), publicKey: publicPem, licenseId: payload.licenseId, hostname: leasePayload.hostname, installationPublicKey: "different-installation", now });
assert(!wrongInstallLease.valid, "复制到另一台服务器的安装身份必须被拒绝");

console.log(`商业授权测试通过：${checks} 项`);
