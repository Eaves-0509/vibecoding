# Vibeport Core Rules

This local core server implements the agreed first-pass business rules without external dependencies. It uses Node's built-in SQLite module for a runnable prototype.

## Node Types

- `ROOT_AGENT`: the first-level super agent. It owns the deployed server and the wildcard domain.
- `AGENT`: a virtual agent node. It has business capabilities but no server or independent deployment.
- `STATION`: a virtual substation managed by a site owner.

All descendants share the root agent hostname namespace: `{slug}.{root-agent-hostname}`.

## Balances

- User wallet: credited only by a user top-up payment on that station.
- Gift balance: issued as expiring grants, kept separate from cash, and consumed before the user wallet.
- Service balance: prepaid by a station to its direct parent and consumed only by model usage.
- Root service balance: prepaid by the root agent to the official model service.

Each site can name its user currency and set its own `¥1 = N credits` conversion. This setting applies only to future user-top-up orders; already credited balances never get revalued. Service balances remain RMB-denominated settlement balances.

A request can settle only when the user wallet and every service balance in its upstream chain have enough balance.

## Daily Check-in

Each site controls its own check-in switch, reward range, daily streak bonus and streak cap. Rewards are granted from the server using Beijing time, expire at the next 00:00, and are protected by a database-level unique constraint on user and local date. The account API returns server time and the next reset timestamp so the client countdown does not trust the user's device clock.

## Redeem Codes

Each site can generate its own redeem-code batches for permanent cash balance or expiring gift balance. Codes use high-entropy random values and keyed HMAC hashes; plaintext is returned only once when a batch is created. Batch history exposes only aggregate status counts. Redemption is atomic, single-use and site-bound, and revoking a batch invalidates only its remaining unused codes.

## VIP And Recharge Packages

Each site owns its recharge-package catalog and can independently configure names, descriptions, prices, included credit, ordering and availability. New sites receive practical default templates for one monthly VIP product and two credit packs.

- A VIP purchase extends the current unexpired membership instead of replacing it. Its included credit is stored as a separate gift grant and expires with that membership.
- Renewing an active VIP also extends the expiry of its remaining VIP-package grants.
- A credit-pack purchase is permanent cash credit. An active VIP automatically receives the configured VIP price; an expired VIP receives the regular price.
- Order creation snapshots the package name, price, credit and duration. Later package edits or delisting do not change an existing order.
- Payment confirmation is transactional and idempotent. Confirming the same paid order again never issues its benefits twice.
- VIP status is derived from `vip_expires_at` at request time. A historical `VIP` role value never keeps expired benefits active.

## Payment Channels

Payment channels belong to a receiving site. A user top-up uses the target station's channel; a service top-up uses the direct parent agent's channel. The core supports encrypted per-site configurations for `EPAY` and `CODEPAY`; only a masked merchant reference is returned from the API.

## AI Channels

AI channels are available only to root-agent and agent management backends. A station consumes models exposed by its upstream agent and never receives upstream API keys.

- API keys are encrypted at rest and API responses expose only the number of saved keys.
- Model discovery stores a channel-specific candidate list; it does not automatically publish or overwrite model routes.
- Each route independently defines its menu display name, actual upstream model ID, context window and enabled state.
- A route may optionally link to the global pricing catalog, but arbitrary upstream model IDs are supported without a catalog entry.
- Channels store their upstream request format (`RESPONSES`, `CHAT_COMPLETIONS` or `ANTHROPIC_MESSAGES`) and a validated custom `User-Agent`.
- Discovery and connection tests reject private or local network targets, redirects, oversized responses and excessive timeouts.

## Workspace Generation

- A user can only read, edit and generate against projects owned by their own site account.
- The browser receives only the current station's published model list. It never receives upstream channel names, endpoints or keys.
- Generation reserves the maximum budget before calling an upstream. It also reserves each required upstream service balance; a failed or timed-out task releases those holds.
- The backend chooses an enabled route from the current site or its ancestors, honoring priority and weight, and falls back to another route if the first one fails.
- The upstream must return a bounded JSON file list. Paths are normalized, traversal is rejected, total generated content is capped, and every successful generation creates a project version snapshot.

## Public Projects And Remix

- Projects are private by default. Only their owner can publish or withdraw them from the public gallery.
- The gallery returns only projects whose owner and station are active. Withdrawing a project immediately removes its public detail endpoint.
- A logged-in user can remix a public project into their own workspace. The copied project records its source but grants no write access to the source project.

## Local API

```text
GET  /api/health
GET  /api/public/site
POST /api/user-auth/register
POST /api/user-auth/login
POST /api/user-auth/logout
GET  /api/account/summary
POST /api/account/check-in
POST /api/account/redeem-code
GET  /api/account/packages
POST /api/account/package-orders
GET  /api/account/usage
POST /api/account/profile
GET  /api/account/api-tokens
POST /api/account/api-tokens
POST /api/account/api-tokens/:tokenId/revoke
GET  /api/workspace
GET  /api/workspace/models
POST /api/workspace/projects
POST /api/workspace/projects/:projectId/files/:fileId
POST /api/workspace/projects/:projectId/versions
POST /api/workspace/projects/:projectId/generate
POST /api/workspace/projects/:projectId/visibility
GET  /api/gallery
GET  /api/gallery/:projectId
POST /api/gallery/:projectId/remix
GET  /v1/models
POST /v1/chat/completions
POST /api/auth/login
GET  /api/auth/me
POST /api/auth/logout
GET  /api/ai-channels?siteId=:siteId
POST /api/ai-channels
POST /api/ai-channels/discover-models
POST /api/ai-channels/test-connection
DELETE /api/ai-channels/:channelId
POST /api/ai-channels/:channelId/health
GET  /api/dashboard?siteId=:siteId
GET  /api/sites
GET  /api/sites/:siteId/tree
GET  /api/sites/:siteId/ledger
GET  /api/sites/:siteId/users
GET  /api/sites/:siteId/orders
GET  /api/sites/:siteId/usage
GET  /api/sites/:siteId/payment-channels
GET  /api/sites/:siteId/redeem-code-batches
GET  /api/sites/:siteId/recharge-packages
GET  /api/models
GET  /api/sites/:siteId/model-prices
POST /api/sites
POST /api/sites/:siteId/trial
POST /api/sites/:siteId/check-in
POST /api/sites/:siteId/status
POST /api/sites/:siteId/agent-slots
POST /api/sites/:siteId/economy
POST /api/sites/:siteId/model-prices/:modelId
POST /api/sites/:siteId/payment-channels
POST /api/redeem-code-batches
POST /api/redeem-code-batches/:batchId/revoke
POST /api/recharge-packages
POST /api/payment-orders
POST /api/payment-orders/:id/confirm
POST /api/usage/settle
```

The payment confirmation endpoint is a local adapter simulation. Production adapters must validate the payment provider signature before calling equivalent ledger logic.
