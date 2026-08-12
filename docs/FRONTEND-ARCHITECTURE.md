# Vibeport 前端信息架构与功能骨架

## 1. 路由地图

### 公共与认证

| 路由 | 页面 | 主要接口 | 未登录行为 |
| --- | --- | --- | --- |
| `/login` | 登录、注册、找回密码 | `/api/user-auth/*` | 公开 |
| `/verify-email` | 邮箱验证 | `/api/user-auth/verify` | 公开 |
| `/reset-password` | 重置密码 | `/api/user-auth/reset-password` | 公开 |
| `/` | Vibe Coding 工作区 | `/api/workspace/*`, `/api/account/*` | 显示登录提示，保留演示工作区 |
| `/gallery` | 精选项目广场 | `/api/gallery*` | 可浏览，Remix 时要求登录 |

### 用户中心

| 路由 | 页面 | 主要接口 |
| --- | --- | --- |
| `/account` | 账户、余额、签到、套餐、活动、资料 | `/api/account/summary`, `/api/account/packages`, `/api/account/profile` |
| `/tokens` | API Token 与连接指南 | `/api/account/api-tokens`, `/api/workspace/models` |
| `/usage` | 用量统计与调用日志 | `/api/account/usage` |

### 管理后台

后台统一入口为 `/admin`，页面内部通过功能标签切换，不拆成多个会话入口。

| 标签 | 角色 | 主要接口 |
| --- | --- | --- |
| 经营概览 | 全部管理角色 | `/api/dashboard`, `/api/sites` |
| 代理与分站 | 终极、超级管理员 | `/api/sites`, `/api/sites/:id/tree`, `/api/sites/:id/report` |
| AI 渠道 | 终极、超级管理员 | `/api/ai-channels*` |
| 模型定价 | 可管理站点角色 | `/api/sites/:id/model-prices` |
| 资金与账本 | 可管理站点角色 | `/api/sites/:id/ledger`, `/orders`, `/usage` |
| 兑换码 | 可管理站点角色 | `/api/redeem-code-batches*` |
| 充值套餐 | 可管理站点角色 | `/api/recharge-packages*`, `/api/payment-orders*` |
| 营销活动 | 可管理站点角色 | `/api/sites/:id/marketing-activities` |
| 客户管理 | 可管理站点角色 | `/api/sites/:id/users` |
| 支付渠道 | 可管理站点角色 | `/api/sites/:id/payment-channels` |
| 授权管理 | 终极管理员 | `/api/license-service/*`, `/api/commercial-license` |
| 站点公告 | 可管理站点角色 | `/api/admin/announcements`, `/api/announcements` |
| 站点设置 | 超级、终极管理员 | SMTP、OAuth、注册、试用、经济规则等设置接口 |

## 2. 页面状态契约

每个页面必须具备以下状态，不依赖视觉样式表达：

1. `loading`：首次加载或切换站点时显示稳定的加载占位，禁止重复提交。
2. `ready`：显示真实接口返回数据。
3. `empty`：接口成功但没有数据，提供下一步动作或明确说明。
4. `error`：显示接口错误，保留重试动作；401 跳转登录，403 显示权限不足，不泄露服务端敏感字段。
5. `saving`：表单提交期间禁用提交按钮，完成后刷新当前资源。
6. `stale`：切换站点或标签时取消过期请求，避免旧响应覆盖新站点数据。

## 3. 导航与权限原则

- 导航项由当前会话角色和商业授权共同计算；隐藏菜单不能代替服务端鉴权。
- 当前站点选择器只列出会话可管理的站点。
- 普通用户不进入 `/admin`，管理角色不通过用户页面获得额外权限。
- 页面内部的 POST、DELETE、确认和撤销动作都必须显示进行中状态并在成功后刷新资源。

## 4. 关键流程

### 登录

```text
打开页面 -> /api/auth/me 或 /api/user-auth/me
       -> 未登录显示登录表单
       -> 登录成功写入 HttpOnly 会话
       -> 根据角色进入工作区或后台
       -> 任意接口 401 时清理本地状态并回到登录
```

### 充值与调用

```text
用户选择套餐 -> 创建订单 -> 人工/支付回调确认
           -> 幂等发放 VIP/额度
           -> /v1/chat/completions 预扣
           -> 流式完成按真实 Token 结算并补退差额
           -> 写入用户用量、站点账本和审计日志
```

### AI 渠道

```text
填写渠道 -> 测试连接 -> 获取模型 -> 保存渠道
         -> 为模型设置基础价/用户倍率/下级倍率
         -> 请求按站点权限选择渠道并故障转移
         -> 前端只显示用户模型名，不显示上游 Key 和内部别名
```

### 分站与报表

```text
上级创建站点 -> 自动生成 hostname 和站点范围
            -> 下级配置自己的用户、套餐、公告和活动
            -> 上级按树展开查看子站
            -> 点击站点读取营业额、Token、调用、余额和用户报表
```

## 5. 今天的实现边界

今天只补齐文档、导航权限、加载/空/错误状态和回归测试所需的结构，不调整颜色、字体、圆角、阴影、插画或动效。视觉改造应建立在这份路由和状态契约之上。
