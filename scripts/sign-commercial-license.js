const crypto = require("crypto");
const fs = require("fs");

const args = process.argv.slice(2);
const valueFor = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : "";
const privateKeyPath = valueFor("--private-key");
const payloadInput = valueFor("--payload");

if (!privateKeyPath || !payloadInput) {
  console.error('用法：node scripts/sign-commercial-license.js --private-key C:\\secure\\commercial-private.pem --payload \'{"version":1,"licenseId":"lic_xxx","issuedTo":"客户","expiresAt":"2027-01-01T00:00:00.000Z","features":["CUSTOM_UPSTREAMS","SUBSITES"],"hostnames":["agent.example.com","*.agent.example.com"]}\'');
  process.exit(1);
}

let payload;
try { payload = JSON.parse(payloadInput); }
catch { throw new Error("--payload 必须是有效 JSON"); }
if (!payload || payload.version !== 1 || typeof payload.licenseId !== "string" || !Array.isArray(payload.features)) throw new Error("授权内容必须包含 version、licenseId 和 features");
const privateKey = fs.readFileSync(privateKeyPath, "utf8");
const bytes = Buffer.from(JSON.stringify(payload));
const signature = crypto.sign(null, bytes, privateKey);
console.log(`${bytes.toString("base64url")}.${signature.toString("base64url")}`);
