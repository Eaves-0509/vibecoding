# Vibeport 接口契约索引

## 认证

| 方法 | 路径 | 会话 | 返回重点 |
| --- | --- | --- | --- |
| POST | `/api/user-auth/login` | 否 | 用户会话与站点 |
| POST | `/api/user-auth/register` | 否 | 用户摘要或验证状态 |
| GET | `/api/auth/me` | 管理会话 | 管理角色、范围站点 |
| POST | `/api/auth/login` | 否 | 管理会话 |
| POST | `/api/auth/logout` | 是 | `{ ok: true }` |

## 用户端

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/account/summary` | 余额、VIP、签到、邀请摘要 |
| GET | `/api/account/packages` | 当前站点套餐和用户订单 |
| POST | `/api/account/package-orders` | 创建用户充值订单 |
| POST | `/api/account/redeem-code` | 兑换额度码 |
| POST | `/api/account/check-in` | 每日签到，重复请求幂等拒绝 |
| GET | `/api/account/usage` | 用户调用统计和明细 |
| GET/POST | `/api/account/api-tokens` | Token 列表与创建 |
| POST | `/api/account/api-tokens/:id/revoke` | 撤销 Token |
| GET | `/api/workspace` | 工作区、项目、文件和版本 |
| GET | `/api/workspace/models` | 当前站点公开模型 |
| GET | `/api/gallery` | 公开项目 |
| POST | `/api/gallery/:id/remix` | Remix 公开项目 |

## 管理端资源

| 方法 | 路径 | 权限边界 |
| --- | --- | --- |
| GET | `/api/sites` | 返回会话可见站点 |
| POST | `/api/sites` | 按角色和授权创建下级站点 |
| GET | `/api/sites/:id/tree` | 站点树和子站点 |
| GET | `/api/sites/:id/report` | 站点营业额、Token、调用和用户报表 |
| GET/POST | `/api/ai-channels` | 渠道 CRUD |
| POST | `/api/ai-channels/test-connection` | 测试渠道可达性 |
| POST | `/api/ai-channels/discover-models` | 通过渠道 Key 获取模型列表 |
| GET/POST | `/api/sites/:id/model-prices` | 模型价格与双倍率 |
| GET/POST | `/api/sites/:id/marketing-activities` | 活动模板配置与继承结果 |
| GET/POST | `/api/sites/:id/payment-channels` | 易支付、码支付配置 |
| GET/POST | `/api/recharge-packages` | 套餐模板 |
| GET/POST | `/api/redeem-code-batches` | 兑换码批次 |
| GET | `/api/license-service/activations` | 授权激活记录，仅终极管理员 |

## OpenAI 兼容接口

| 方法 | 路径 | 认证 | 说明 |
| --- | --- | --- | --- |
| GET | `/v1/models` | `Authorization: Bearer sk-...` | 当前站点可用模型 |
| POST | `/v1/chat/completions` | `Authorization: Bearer sk-...` | 流式或非流式对话 |

## 错误约定

服务端使用 HTTP 状态码表达类别：`401` 未登录、`403` 无权限、`404` 资源不存在、`409` 幂等或状态冲突、`422` 参数校验失败、`429` 频率限制、`500` 服务错误。前端只展示稳定的 `error` 文案，不渲染堆栈、Key、SMTP 密码或上游响应原文。
