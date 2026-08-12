const fs = require("fs");
const path = require("path");
const baseUrl = process.env.TEST_WEB_URL || "http://127.0.0.1:3005";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const response = await fetch(`${baseUrl}/tokens`);
  const html = await response.text();
  assert(response.ok, "API 令牌页必须可访问");
  assert(html.includes("快速接入"), "API 令牌页必须展示快速接入入口");
  assert(html.includes("OpenAI 兼容"), "API 令牌页必须说明 OpenAI 兼容接入");
  assert(html.includes("Cursor") && html.includes("Cherry Studio"), "API 令牌页必须提供 Cursor 与 Cherry Studio 接入说明");
  assert(!html.includes("http://localhost:3000/v1"), "API 地址不能写死为本地开发域名");
  const source = fs.readFileSync(path.join(__dirname, "..", "app", "tokens", "page.js"), "utf8");
  assert(!source.includes("\\n+  -H"), "cURL 示例的换行不能带有多余加号");
  console.log("API 接入向导页面测试通过：6 项");
}

main().catch((error) => {
  console.error(`API 接入向导页面测试失败：${error.message}`);
  process.exitCode = 1;
});
