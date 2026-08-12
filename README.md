# Vibeport

面向自部署的 AI Vibe Coding 平台原型。项目预置 Next.js + Prisma 的目标结构，同时提供一个不依赖 npm 下载、可立即运行的 Node + SQLite 核心服务，用来验证代理树、钱包和模型结算规则。

## 已实现的 MVP 界面

- AI Coding 工作台：真实项目、文件自动保存、沙箱预览、模型选择、服务端 AI 生成与版本快照
- 用户 API 令牌：`sk-vibeport-...` 令牌管理与 OpenAI 兼容 `/v1/models`、`/v1/chat/completions`
- 渠道管理抽屉：提供商、加密 Key 提示、模型列表、优先级与权重
- 余额、每日签到和充值额度弹窗
- 后端健康检查：`/api/health`
- Prisma 数据模型：用户/RBAC、项目版本、渠道模型、余额流水、API Token
- 可用管理后台：经营看板、代理/分站树、模型定价、订单与账本、客户、支付渠道、积分和代理名额
- 后台安全登录：HttpOnly 会话、登录限流、安全响应头、生产密钥强校验
- 分站用户账号：邮箱注册/登录、scrypt 密码哈希、数据库持久化会话和账户概览
- AI 渠道中心：OpenAI 兼容 Base URL、多 Key 加密保存、模型映射、优先级/权重、启停与安全健康检查；生成任务按站点权限路由并按真实 token 结算

## 立即运行核心服务

```bash
npm run core:dev
```

核心服务运行在 `http://127.0.0.1:4178`。首次启动会在 `data/vibeport.db` 创建本地 SQLite 数据库和演示账本。

核心规则与接口列表见 [docs/CORE.md](docs/CORE.md)。

## Next.js 目标结构

```bash
copy .env.example .env
npm install
npm run db:generate
npm run db:push
npm run dev
```

另开一个终端运行 `npm run dev`，打开 `http://localhost:3000/admin`。开发环境管理员账号为 `admin`，默认密码为 `vibeport-admin`。

用户端登录页为 `http://localhost:3000/login`。本地演示账号为 `viewer@vibeport.local`，密码为 `Vibeport123!`，也可以直接注册新的分站用户。

## 生产安全要求

生产环境必须设置 `NODE_ENV=production`、至少 12 位的 `ADMIN_PASSWORD`，以及至少 24 位随机的 `PAYMENT_CONFIG_KEY`，否则核心服务会拒绝启动。授权部署可额外设置 `SUPER_ADMIN_USERNAME`、至少 12 位的 `SUPER_ADMIN_PASSWORD` 与绑定根站 ID `SUPER_ADMIN_SITE_ID`，首次启动时会创建只能管理该根站及其下级的超级管理员账号。支付密钥使用 AES-256-GCM 加密存储，后台 API 只返回脱敏后的商户号，不返回密文和明文密钥。

上线时必须把 Node 服务放在 HTTPS 反向代理后，只向公网开放 443，不要直接公开 SQLite 文件或 `4178` 端口。只有当反向代理会覆盖客户端传入的 `X-Forwarded-For` 时才设置 `TRUST_PROXY=1`。生产备份时同时备份 `data/vibeport.db` 和 `PAYMENT_CONFIG_KEY`，两者必须分开保管。

## 商业授权

免费版在生产环境只能使用已配置的官方模型服务；创建或测试自定义 AI 上游、创建代理与分站，需要有效的商业授权。授权使用 Ed25519 离线签名：将验签公钥以 PEM 格式写入 `COMMERCIAL_LICENSE_PUBLIC_KEY`，将 `payloadBase64Url.signatureBase64Url` 写入 `COMMERCIAL_KEY`。授权内容支持 `CUSTOM_UPSTREAMS`、`SUBSITES` 两项功能、过期时间以及根域名 / 通配子域名绑定。

可使用 `scripts/sign-commercial-license.js` 在**不联网的签发机**上签名。私钥只能由你保管，绝不能放进仓库、部署服务器或交给客户。授权状态可由已登录后台调用 `GET /api/commercial-license` 查看；无效、过期、跨域名的授权会被服务端拒绝，而不是只隐藏前端按钮。

为防止授权码被转发，许可证可带上你的授权服务地址 `activationUrl`。客户在后台点击“在线激活”后，系统会生成本机安装公钥；授权服务首次把 `授权编号 + 根域名 + 安装公钥` 绑定并签发 1～30 天的租约。相同授权在另一台服务器用不同安装身份激活会被拒绝，换服务器时应由你在授权服务数据库中迁移或删除原绑定。授权服务只在你自己的服务器上配置 `COMMERCIAL_LICENSE_PRIVATE_KEY`；客户部署只配置公钥与授权码，不能拥有该私钥。

开源代码无法从技术上阻止拿到源码的人自行删除授权判断；离线授权校验的作用是保护正常部署、销售和升级流程。若要对抗恶意改源码，必须把关键商业服务放在你控制的服务端，而不能只依赖客户本机代码。

## 营销活动与邀请奖励

后台提供注册试用、每日签到、首充赠送和邀请注册四个固定活动模板。终极管理员、超级管理员和分站管理员只能修改各自管理范围内的站点；上级关闭活动会覆盖全部下级，恢复后下级原有配置重新生效。

所有活动奖励写入独立的赠送额度账本，与现金充值余额分开保存。支付回调、签到和邀请奖励都有幂等校验，重复请求不会重复入账。用户端账户页只显示当前站点已生效的活动、自己的邀请码与邀请进度。详细接口和生产部署规则见 [核心接口文档](docs/CORE.md)。

## 下一步

1. 接入终端用户登录（邮箱密码、GitHub、Google）与按站点隔离的 RBAC。
2. 实现 AI 渠道路由、OpenAI 兼容流式代理和调用预冻结。
3. 接入真实支付签名校验、兑换码及支付回调幂等。
4. 增加 VIP 套餐、签到与营销活动模板。
