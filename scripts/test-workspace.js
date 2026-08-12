const { DatabaseSync } = require("node:sqlite");
const path = require("path");
const crypto = require("crypto");

const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4190";
const db = new DatabaseSync(path.join(__dirname, "..", "data", "vibeport.db"));
const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
const emails = [`workspace-a-${suffix}@example.test`, `workspace-b-${suffix}@example.test`];
let checks = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
  checks += 1;
}

async function request(pathname, { method = "GET", body, cookie, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}

async function register(email, displayName) {
  const result = await request("/api/user-auth/register", { method: "POST", body: { siteId: "site_root_agent", email, displayName, password: "workspace-test-password" } });
  assert(result.response.status === 201, `注册失败：${result.data.error || result.response.status}`);
  return result.response.headers.get("set-cookie").split(";")[0];
}

async function main() {
  const ownerCookie = await register(emails[0], "工作区用户甲");
  const initial = await request("/api/workspace", { cookie: ownerCookie });
  assert(initial.response.status === 200 && initial.data.projects.length === 1, "新用户应自动获得第一个项目");
  const initialProject = initial.data.projects[0];
  const initialFile = initialProject.files.find((file) => file.path === "index.html");
  assert(Boolean(initialFile) && initialFile.content.includes("Vibeport project"), "默认项目应包含 index.html 文件");

  const models = await request("/api/workspace/models", { cookie: ownerCookie });
  assert(models.response.status === 200 && Array.isArray(models.data.models), "工作区应只返回当前用户站点可用的模型列表");

  const createdToken = await request("/api/account/api-tokens", { method: "POST", cookie: ownerCookie, body: { name: "工作区测试令牌" } });
  assert(createdToken.response.status === 201 && createdToken.data.secret?.startsWith("sk-vibeport-") && createdToken.data.token?.prefix, "用户应能创建只返回一次完整密钥的 API 令牌");
  const tokenList = await request("/api/account/api-tokens", { cookie: ownerCookie });
  assert(tokenList.response.status === 200 && tokenList.data.tokens.some((item) => item.id === createdToken.data.token.id && !item.secret), "API 令牌列表不能返回完整密钥");
  const apiModels = await request("/v1/models", { cookie: ownerCookie, headers: { Authorization: `Bearer ${createdToken.data.secret}` } });
  assert(apiModels.response.status === 200 && Array.isArray(apiModels.data.data), "有效 API 令牌应能访问 OpenAI 兼容模型列表");
  const unavailableExternalModel = await request("/v1/chat/completions", { method: "POST", body: { model: "missing-model", messages: [{ role: "user", content: "你好" }] }, headers: { Authorization: `Bearer ${createdToken.data.secret}` } });
  assert(unavailableExternalModel.response.status === 400, "外部 API 不能调用本站未上架的模型");
  const revokedToken = await request(`/api/account/api-tokens/${createdToken.data.token.id}/revoke`, { method: "POST", cookie: ownerCookie, body: {} });
  assert(revokedToken.response.status === 200 && revokedToken.data.token.revokedAt, "用户应能立即撤销 API 令牌");
  const revokedApiModels = await request("/v1/models", { headers: { Authorization: `Bearer ${createdToken.data.secret}` } });
  assert(revokedApiModels.response.status === 401, "撤销后的 API 令牌不能继续调用接口");
  const revokedExternalCall = await request("/v1/chat/completions", { method: "POST", body: { model: "model_gpt56", messages: [{ role: "user", content: "你好" }] }, headers: { Authorization: `Bearer ${createdToken.data.secret}` } });
  assert(revokedExternalCall.response.status === 401, "撤销后的 API 令牌不能继续调用外部接口");

  const unauthenticatedGeneration = await request(`/api/workspace/projects/${initialProject.id}/generate`, { method: "POST", body: { prompt: "创建页面", modelId: "model_gpt56" } });
  assert(unauthenticatedGeneration.response.status === 401, "未登录用户不能发起项目生成");

  const unavailableModel = await request(`/api/workspace/projects/${initialProject.id}/generate`, { method: "POST", cookie: ownerCookie, body: { prompt: "创建页面", modelId: "missing-model" } });
  assert(unavailableModel.response.status === 400, "不可用模型不能触发上游生成请求");

  const saved = await request(`/api/workspace/projects/${initialProject.id}/files/${initialFile.id}`, { method: "POST", cookie: ownerCookie, body: { content: "<h1>已保存的工作区文件</h1>" } });
  assert(saved.response.status === 200 && saved.data.project.files[0].content.includes("已保存"), "用户应能保存自己的文件");

  const version = await request(`/api/workspace/projects/${initialProject.id}/versions`, { method: "POST", cookie: ownerCookie, body: { label: "测试快照" } });
  assert(version.response.status === 201 && version.data.project.versions.some((item) => item.label === "测试快照"), "用户应能创建文件版本快照");
  const snapshot = version.data.project.versions.find((item) => item.label === "测试快照");

  const changed = await request(`/api/workspace/projects/${initialProject.id}/files/${initialFile.id}`, { method: "POST", cookie: ownerCookie, body: { content: "<h1>将被回滚的内容</h1>" } });
  assert(changed.response.status === 200 && changed.data.project.files[0].content.includes("将被回滚"), "用户应能在快照后继续修改文件");

  const restored = await request(`/api/workspace/projects/${initialProject.id}/versions/${snapshot.id}/restore`, { method: "POST", cookie: ownerCookie, body: {} });
  assert(restored.response.status === 200 && restored.data.project.files.some((file) => file.path === "index.html" && file.content.includes("已保存的工作区文件")), "用户应能恢复自己的历史版本");

  const published = await request(`/api/workspace/projects/${initialProject.id}/visibility`, { method: "POST", cookie: ownerCookie, body: { isPublic: true } });
  assert(published.response.status === 200 && published.data.project.isPublic === true, "项目所有者应能公开项目");
  const gallery = await request("/api/gallery");
  assert(gallery.response.status === 200 && gallery.data.projects.some((item) => item.id === initialProject.id), "公开项目应出现在精选广场");
  const galleryDetail = await request(`/api/gallery/${initialProject.id}`);
  assert(galleryDetail.response.status === 200 && galleryDetail.data.project.files.some((file) => file.path === "index.html"), "公开项目应能读取文件内容");

  const created = await request("/api/workspace/projects", { method: "POST", cookie: ownerCookie, body: { name: "第二个真实项目" } });
  assert(created.response.status === 201 && created.data.project.name === "第二个真实项目", "用户应能创建多个项目");

  const projectSettings = await request(`/api/workspace/projects/${created.data.project.id}/settings`, { method: "POST", cookie: ownerCookie, body: { name: "项目设置测试", description: "用于验证公开项目简介与封面", coverUrl: "https://images.example.test/project-cover.png" } });
  assert(projectSettings.response.status === 200 && projectSettings.data.project.name === "项目设置测试" && projectSettings.data.project.description.includes("公开项目") && projectSettings.data.project.coverUrl === "https://images.example.test/project-cover.png", "项目所有者应能保存项目名称、简介和 HTTPS 封面");
  const unsafeCover = await request(`/api/workspace/projects/${created.data.project.id}/settings`, { method: "POST", cookie: ownerCookie, body: { name: "项目设置测试", coverUrl: "http://images.example.test/unsafe.png" } });
  assert(unsafeCover.response.status === 400, "项目封面必须拒绝非 HTTPS 地址");
  const publishedSettingsProject = await request(`/api/workspace/projects/${created.data.project.id}/visibility`, { method: "POST", cookie: ownerCookie, body: { isPublic: true } });
  assert(publishedSettingsProject.response.status === 200, "项目设置后的项目应能正常公开");
  const galleryWithSettings = await request("/api/gallery");
  assert(galleryWithSettings.response.status === 200 && galleryWithSettings.data.projects.some((item) => item.id === created.data.project.id && item.description.includes("公开项目") && item.coverUrl === "https://images.example.test/project-cover.png"), "公开广场应展示项目简介与封面信息");

  const createdFile = await request(`/api/workspace/projects/${initialProject.id}/files`, { method: "POST", cookie: ownerCookie, body: { path: "styles.css", content: "body { color: #fff; }" } });
  assert(createdFile.response.status === 201 && createdFile.data.project.files.some((file) => file.path === "styles.css" && file.language === "css"), "项目所有者应能新建文件，且服务端应识别文件类型");
  const styleFile = createdFile.data.project.files.find((file) => file.path === "styles.css");
  const duplicateFile = await request(`/api/workspace/projects/${initialProject.id}/files`, { method: "POST", cookie: ownerCookie, body: { path: "styles.css" } });
  assert(duplicateFile.response.status === 400, "不能在同一个项目新建同名文件");
  const invalidFilePath = await request(`/api/workspace/projects/${initialProject.id}/files`, { method: "POST", cookie: ownerCookie, body: { path: "../outside.js" } });
  assert(invalidFilePath.response.status === 400, "服务端必须拒绝不安全的文件路径");
  const renamedFile = await request(`/api/workspace/projects/${initialProject.id}/files/${styleFile.id}/rename`, { method: "POST", cookie: ownerCookie, body: { path: "assets/styles.css" } });
  assert(renamedFile.response.status === 200 && renamedFile.data.project.files.some((file) => file.id === styleFile.id && file.path === "assets/styles.css"), "项目所有者应能重命名文件");
  const deletedFile = await request(`/api/workspace/projects/${initialProject.id}/files/${styleFile.id}`, { method: "DELETE", cookie: ownerCookie });
  assert(deletedFile.response.status === 200 && !deletedFile.data.project.files.some((file) => file.id === styleFile.id), "项目所有者应能删除文件");
  const deleteLastFile = await request(`/api/workspace/projects/${created.data.project.id}/files/${created.data.project.files[0].id}`, { method: "DELETE", cookie: ownerCookie });
  assert(deleteLastFile.response.status === 400, "服务端必须阻止删除项目的最后一个文件");

  const otherCookie = await register(emails[1], "工作区用户乙");
  const remixed = await request(`/api/gallery/${initialProject.id}/remix`, { method: "POST", cookie: otherCookie, body: {} });
  assert(remixed.response.status === 201 && remixed.data.project.remixSourceProjectId === initialProject.id, "登录用户应能复刻公开项目到自己的工作区");
  const denied = await request(`/api/workspace/projects/${initialProject.id}/files/${initialFile.id}`, { method: "POST", cookie: otherCookie, body: { content: "越权内容" } });
  assert(denied.response.status === 404, "其他用户不能改写不属于自己的项目文件");
  const deniedCreate = await request(`/api/workspace/projects/${initialProject.id}/files`, { method: "POST", cookie: otherCookie, body: { path: "intrusion.js" } });
  assert(deniedCreate.response.status === 404, "其他用户不能向不属于自己的项目添加文件");
  const deniedProjectSettings = await request(`/api/workspace/projects/${created.data.project.id}/settings`, { method: "POST", cookie: otherCookie, body: { name: "越权项目" } });
  assert(deniedProjectSettings.response.status === 404, "其他用户不能修改不属于自己的项目设置");
  const deniedProjectDelete = await request(`/api/workspace/projects/${created.data.project.id}`, { method: "DELETE", cookie: otherCookie });
  assert(deniedProjectDelete.response.status === 404, "其他用户不能删除不属于自己的项目");
  const deletedProject = await request(`/api/workspace/projects/${created.data.project.id}`, { method: "DELETE", cookie: ownerCookie });
  assert(deletedProject.response.status === 200 && !deletedProject.data.workspace.projects.some((project) => project.id === created.data.project.id), "项目所有者应能删除自己的项目及其公开记录");
  const galleryAfterProjectDelete = await request("/api/gallery");
  assert(galleryAfterProjectDelete.response.status === 200 && !galleryAfterProjectDelete.data.projects.some((project) => project.id === created.data.project.id), "删除项目后不能继续在公开广场访问该项目");
  const deniedRename = await request(`/api/workspace/projects/${initialProject.id}/files/${initialFile.id}/rename`, { method: "POST", cookie: otherCookie, body: { path: "intrusion.js" } });
  assert(deniedRename.response.status === 404, "其他用户不能重命名不属于自己的项目文件");
  const deniedDelete = await request(`/api/workspace/projects/${initialProject.id}/files/${initialFile.id}`, { method: "DELETE", cookie: otherCookie });
  assert(deniedDelete.response.status === 404, "其他用户不能删除不属于自己的项目文件");
  const deniedRestore = await request(`/api/workspace/projects/${initialProject.id}/versions/${snapshot.id}/restore`, { method: "POST", cookie: otherCookie, body: {} });
  assert(deniedRestore.response.status === 404, "其他用户不能恢复不属于自己的项目版本");
  const hidden = await request(`/api/workspace/projects/${initialProject.id}/visibility`, { method: "POST", cookie: ownerCookie, body: { isPublic: false } });
  assert(hidden.response.status === 200 && hidden.data.project.isPublic === false, "项目所有者应能取消公开项目");
  const hiddenDetail = await request(`/api/gallery/${initialProject.id}`);
  assert(hiddenDetail.response.status === 404, "取消公开后项目不应继续出现在公开接口");
  console.log(`工作区测试通过：${checks} 项`);
}

main().finally(() => {
  for (const email of emails) {
    try { db.prepare("DELETE FROM users WHERE email = ?").run(email); } catch {}
  }
  db.close();
}).catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
