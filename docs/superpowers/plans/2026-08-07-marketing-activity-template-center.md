# 营销活动模板中心 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task with a verification checkpoint after every task.

**Goal:** 在现有多站点 Vibeport 中加入可继承、可关闭、可审计的注册试用、每日签到、首次充值和邀请注册活动模板。

**Architecture:** 继续使用现有 `server.js` + SQLite 核心服务，不新增 Redis 或第三方营销依赖。活动配置保存为站点级记录，按父站点链路计算“有效状态”；奖励统一写入现有 `bonus_grants` 和 `bonus_ledger_entries`，通过唯一业务引用保证幂等。后台和账户页只调用核心服务提供的活动接口。

**Tech Stack:** Node.js `node:sqlite`, 现有 HTTP 路由、React/Next.js App Router、现有 CSS、Node 脚本回归测试。

## Global Constraints

- 所有用户可见文案使用中文；不向前端返回上游 Key、成本价或上级活动配置。
- 上级活动关闭必须覆盖全部下级；下级无余额仍允许开启活动。
- 赠送额度与现金余额分开保存，所有奖励必须可追溯、可过期、可幂等。
- 修改生产代码前必须先写并运行失败测试；完成前串行运行相关回归、`npm.cmd run lint` 与 `npm.cmd run build`。
- 文件修改使用 `apply_patch`；不引入新的运行时依赖。

### Task 1: 活动配置模型与管理员 API

**Files:**
- Modify: `server.js`（数据库初始化/迁移、活动校验、站点活动读取与管理员路由）
- Create: `scripts/test-marketing-activities.js`

**Interfaces:**
- `activityTypes`: 固定四类活动及字段定义。
- `effectiveActivity(siteId, activityType)`: 返回父链路关闭状态合并后的有效配置。
- `publicActivity(activity)`: 仅返回当前站点可展示字段。
- `POST /api/sites/:siteId/marketing-activities`: 管理员保存本站模板。
- `GET /api/sites/:siteId/marketing-activities`: 管理员读取管理范围内配置及上级覆盖状态。
- `GET /api/account/marketing-activities`: 当前用户读取本站有效活动。

- [ ] **Step 1: Write the failing test**

在 `scripts/test-marketing-activities.js` 中覆盖：四类模板可读取；管理员可保存合法配置；非法类型、负额度、错误时间和越权站点被拒绝；父站关闭覆盖子站；恢复父站后子站原配置恢复；普通用户响应不包含上级配置和成本字段。

- [ ] **Step 2: Run test to verify it fails**

Run: `$env:VIBE_TEST_CORE_URL='http://127.0.0.1:4178'; node scripts\\test-marketing-activities.js`

Expected: FAIL，因为活动表和 `/api/sites/:siteId/marketing-activities` 尚不存在。

- [ ] **Step 3: Write minimal implementation**

在 `initializeDatabase()` 中新增 `marketing_activities` 表和唯一索引 `(site_id, activity_type)`，使用迁移检查兼容已有数据库。实现四类固定配置校验，沿用 `requireManagedSite(session, siteId)` 做 RBAC；通过 `siteOrThrow(parent_site_id)` 向上遍历，任何祖先同类 `enabled = 0` 时将 `blockedByParent` 设为 `true`。将当前活动的 `config_json` 解析后再返回，所有密码、余额和上级原始配置字段排除在公开响应之外。

- [ ] **Step 4: Run test to verify it passes**

Run the same command. Expected: PASS，覆盖配置 CRUD、继承覆盖、公开字段和权限边界。

### Task 2: 奖励发放、首充与邀请幂等

**Files:**
- Modify: `server.js`（奖励服务、注册流程、签到流程、订单确认流程、账户接口）
- Modify: `scripts/test-marketing-activities.js`

**Interfaces:**
- `awardMarketingBonus({ activity, siteId, userId, amountCents, sourceType, referenceId, expiresAt, note })`: 事务内创建赠送额度和账本，重复 `referenceId` 返回 `repeated: true`。
- `referralCodeForUser(userId, siteId)`: 返回或创建不可预测的邀请码。
- `bindReferral({ siteId, inviteeId, code })`: 一次性绑定并按有效模板发放双方奖励。

- [ ] **Step 1: Extend the failing test**

增加注册试用只发一次、签到仍按天幂等、首笔已支付订单触发一次、第二笔不触发、邀请码不能自邀/重复绑定、邀请双方各到账一次、重复支付回调不重复发放等断言。

- [ ] **Step 2: Run test to verify it fails**

Run: `$env:VIBE_TEST_CORE_URL='http://127.0.0.1:4178'; node scripts\\test-marketing-activities.js`

Expected: FAIL 在首充或邀请断言处，因为尚无邀请码字段、绑定表和奖励入口。

- [ ] **Step 3: Write minimal implementation**

为 `users` 增加唯一 `referral_code`（兼容迁移时为存量用户按需生成），为 `referral_bindings` 增加唯一站点/被邀请人约束。把现有 `registrationTrial()` 和 `checkInUser()` 改为读取 `effectiveActivity()`，保留旧接口兼容。扩展 `confirmOrder()`：首次成功的 `VIP_PURCHASE` 或 `CREDIT_PACKAGE` 在同一事务中检查历史 PAID 客户订单，符合条件时调用 `awardMarketingBonus()`。注册接口接受可选 `referralCode`，完成用户创建后调用 `bindReferral()`；所有事件引用采用稳定前缀并在事务中检查已存在记录。

- [ ] **Step 4: Run test to verify it passes**

Run the same marketing test plus `node scripts/test-vip-packages.js` and the existing check-in/registration tests serially. Expected: all PASS，既有 VIP、签到和注册试用行为不回归。

### Task 3: 管理后台活动中心

**Files:**
- Modify: `app/admin/page.js`（新增“营销活动”导航与配置视图）
- Modify: `app/admin/admin.css`（活动卡片、继承提示、表单状态）
- Modify: `scripts/test-marketing-activities.js`（接口字段验收）

**Interfaces:**
- 活动页使用 Task 1 的 GET/POST 接口，不直接访问数据库。
- 每张活动卡片显示：启用状态、当前生效来源、奖励规则、有效期、上级覆盖警告和保存按钮。

- [ ] **Step 1: Write the failing UI contract assertions**

在测试脚本中检查管理员页面源码包含“营销活动”、四个模板名称、“上级关闭”提示和独立保存入口；接口保存后返回 `effective` 与 `blockedByParent`。

- [ ] **Step 2: Run test to verify it fails**

Run: `$env:VIBE_TEST_CORE_URL='http://127.0.0.1:4178'; node scripts\\test-marketing-activities.js`

Expected: FAIL，后台尚无导航和活动卡片。

- [ ] **Step 3: Write minimal implementation**

沿用现有 `settings-section`、`large-toggle` 和 `checkin-setting-grid` 样式，新增活动列表状态、按类型渲染字段、保存/错误/加载状态；当 `blockedByParent` 为真时禁用本地开启按钮并明确显示“上级已关闭”。只有具备相应站点管理权限的角色看到该导航。

- [ ] **Step 4: Run test to verify it passes**

Run `npm.cmd run lint` and the marketing test. Expected: UI 文案契约和 API 权限均 PASS。

### Task 4: 用户端活动展示与邀请入口

**Files:**
- Modify: `app\\(portal)\\account\\page.js`（活动列表、邀请码、邀请进度）
- Modify: `app\\(portal)\\portal.css`（活动卡片和复制状态）
- Modify: `app/page.js`（充值弹窗显示首充赠送提示）
- Modify: `scripts/test-marketing-activities.js`

**Interfaces:**
- 用户端只调用 `GET /api/account/marketing-activities` 和账户摘要中的邀请字段。
- 复制邀请码只在浏览器内操作，不写入 URL 或 LocalStorage。

- [ ] **Step 1: Write the failing UI assertions**

检查已登录账户页源码包含“营销活动”“我的邀请码”“邀请进度”；未启用活动时不显示领取按钮；非本站活动字段不出现在响应中。

- [ ] **Step 2: Run test to verify it fails**

Run the marketing test. Expected: FAIL，因为账户页没有活动展示和邀请码组件。

- [ ] **Step 3: Write minimal implementation**

在账户页加入活动卡片、活动时间/奖励说明、邀请码复制按钮和已完成邀请数；充值弹窗在首充活动有效时显示加赠提示，但不改变原有套餐价格。所有活动状态以服务端返回为准。

- [ ] **Step 4: Run test to verify it passes**

Run the marketing test, `node scripts/test-account-portal.js`, `node scripts/test-vip-packages.js`, `npm.cmd run lint`, and `npm.cmd run build` serially. Expected: all PASS。

### Task 5: 文档与交付检查

**Files:**
- Modify: `README.md`（更新已实现功能、活动配置说明、邀请码规则）
- Create: `docs/CORE.md`（补充核心接口清单和继承规则；当前仓库尚无此文件，但 README 已引用它）

- [ ] **Step 1: Update documentation**

写明四类模板、终极/超级/分站管理员权限、上级覆盖、赠送额度独立账本和生产部署注意事项。

- [ ] **Step 2: Run final verification**

串行运行：`node scripts\\test-marketing-activities.js`、`node scripts\\test-workspace.js`、`node scripts\\test-vip-packages.js`、`node scripts\\test-codepay-payment.js`、`node scripts\\test-epay-payment.js`、`npm.cmd run lint`、`npm.cmd run build`。

- [ ] **Step 3: Deliver**

报告实际命令输出、已知配置项，并提供本地网址与四级演示账号；不报告为已完成的未实现支付商户配置或第三方 OAuth 配置。
