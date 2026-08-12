const fs = require("fs");
const path = require("path");

function read(relativePath) {
  return fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function main() {
  const admin = read("app/admin/page.js");
  const workspace = read("app/page.js");
  const account = read("app/(portal)/account/page.js");
  const login = read("app/(portal)/login/page.js");
  const adminCss = read("app/admin/admin.css");

  assert(admin.includes("useRef"), "管理后台需要 useRef 保存请求序号");
  assert(admin.includes("loadRequestId"), "管理后台需要最后一次请求优先的请求序号");
  assert(admin.includes("stale"), "管理后台需要显式处理过期请求状态");
  assert(workspace.includes("workspaceLoading"), "工作区需要显式的初始化加载状态");
  assert(workspace.includes("workspaceError"), "工作区需要显式的初始化错误状态");
  assert(workspace.includes("workspace-empty"), "工作区需要显式的空项目状态");
  assert(account.includes("重新加载账户"), "账户页错误状态需要提供重新加载动作");
  assert(login.includes("auth-apple-shell"), "登录页需要 Apple 风格页面标识");

  console.log("前端功能骨架契约测试通过：请求竞态、工作区状态、账户重试入口均已声明");
  assert(adminCss.includes("input:-webkit-autofill"), "Admin autofill fields must not fall back to a white browser background");
}

try {
  main();
} catch (error) {
  console.error(`前端功能骨架契约测试失败：${error.message}`);
  process.exitCode = 1;
}
