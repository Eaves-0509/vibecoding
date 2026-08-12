"use client";
/* eslint-disable @next/next/no-img-element -- 用户头像允许站点外 HTTPS 图片链接。 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity, ArrowRight, BarChart3, CalendarDays, CircleDollarSign, Code2, Copy,
  Database, Gauge, LayoutDashboard, ListChecks, LoaderCircle, LockKeyhole,
  LogOut, Mail, Moon, Plus, Save, Search, ShieldCheck, Sun, UserPlus, UserRound, WalletCards, Zap
} from "lucide-react";

const pages = [
  { id: "overview", label: "概览", icon: LayoutDashboard },
  { id: "analytics", label: "数据看板", icon: BarChart3 },
  { id: "logs", label: "使用日志", icon: ListChecks },
  { id: "wallet", label: "我的钱包", icon: WalletCards },
  { id: "profile", label: "个人资料", icon: UserRound }
];

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: options.body ? { "Content-Type": "application/json" } : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "请求失败");
    error.status = response.status;
    throw error;
  }
  return data;
}

function amount(value) {
  return Number(value || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function integer(value) {
  return Number(value || 0).toLocaleString("zh-CN");
}

function time(value) {
  if (!value) return "--";
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", hour12: false }).format(new Date(value));
}

function roleName(account) {
  if (account.role === "SITE_OWNER") return "站长";
  return account.vip?.active ? "VIP 用户" : "普通用户";
}

function Avatar({ account, className = "" }) {
  return account.avatarUrl ? <img className={`account-avatar-image ${className}`} src={account.avatarUrl} alt="头像" /> : <span className={className}>{account.displayName.slice(0, 1).toUpperCase()}</span>;
}

export default function AccountPage() {
  const router = useRouter();
  const [dark, setDark] = useState(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem("vibeport-theme") !== "light"; } catch { return true; }
  });
  const [activePage, setActivePage] = useState("overview");
  const [account, setAccount] = useState(null);
  const [usage, setUsage] = useState(null);
  const [marketingActivities, setMarketingActivities] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    try { window.localStorage.setItem("vibeport-theme", dark ? "dark" : "light"); } catch { /* optional preference */ }
  }, [dark]);

  const loadAccount = useCallback(() => {
    setError("");
    setAccount(null);
    Promise.all([
      api("/api/account/summary"),
      api("/api/account/usage"),
      api("/api/account/marketing-activities").catch(() => ({ activities: [] }))
    ]).then(([summary, usageResult, marketingResult]) => {
      setAccount(summary.account);
      setUsage(usageResult);
      setMarketingActivities(marketingResult.activities || []);
    }).catch((reason) => {
      if (reason.status === 401) router.replace("/login");
      else setError(reason.message);
    });
  }, [router]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadAccount(); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadAccount]);

  const logout = async () => {
    await api("/api/user-auth/logout", { method: "POST", body: "{}" });
    router.replace("/login");
  };

  if (!account && !error) return <div className="portal-loading"><LoaderCircle size={24} className="portal-spin" /><span>正在读取账户数据</span></div>;
  if (error) return <div className="portal-loading"><span>{error}</span><div><button onClick={loadAccount}>重新加载账户</button><button onClick={() => router.replace("/login")}>返回登录</button></div></div>;

  const currentPage = pages.find((item) => item.id === activePage) || pages[0];
  return <main className={`account-shell ${dark ? "is-dark" : ""}`}>
    <aside className="account-sidebar">
      <div className="portal-brand"><span><Zap size={18} fill="currentColor" /></span><strong>Vibeport</strong></div>
      <button className="account-new-project" type="button" onClick={() => router.push("/")}><Plus size={17} />创建新项目</button>
      <nav>{pages.map(({ id, label, icon: Icon }) => <button className={activePage === id ? "active" : ""} key={id} onClick={() => setActivePage(id)}><Icon size={17} />{label}</button>)}</nav>
      <button className="account-workspace-link" onClick={() => router.push("/")}><Code2 size={16} /><span>返回创作工作台</span><ArrowRight size={14} /></button>
      <div className="account-profile"><Avatar account={account} /><div><strong>{account.displayName}</strong><small>{account.email}</small></div></div>
      <button className="user-logout" onClick={logout}><LogOut size={16} />退出登录</button>
    </aside>
    <section className="account-main">
      <header><div><small>{account.siteName}</small><strong>{currentPage.label}</strong></div><div className="account-header-actions"><button className="account-theme-button" type="button" onClick={() => setDark((value) => !value)} aria-label={dark ? "切换浅色模式" : "切换深色模式"} title={dark ? "浅色模式" : "深色模式"}>{dark ? <Sun size={15} /> : <Moon size={15} />}</button><span className="account-site"><i />{account.hostname}</span></div></header>
      <div className="account-content">
        {activePage === "overview" && <Overview account={account} usage={usage} marketingActivities={marketingActivities} />}
        {activePage === "analytics" && <Analytics account={account} usage={usage} />}
        {activePage === "logs" && <UsageLogs account={account} usage={usage} />}
        {activePage === "wallet" && <Wallet account={account} />}
        {activePage === "profile" && <Profile account={account} setAccount={setAccount} notify={setNotice} />}
      </div>
    </section>
    {notice && <div className="portal-toast"><ShieldCheck size={15} />{notice}</div>}
  </main>;
}

function Overview({ account, usage, marketingActivities }) {
  const activityPanel = <MarketingActivities account={account} activities={marketingActivities} />;
  return <div className="account-page-stack">
    {activityPanel}
    <div className="account-greeting"><span>账户概览</span><h1>你好，{account.displayName}</h1><p>查看余额、用量与当前账户状态。</p></div>
    <section className="account-metrics">
      <article><div className="account-metric-icon green"><WalletCards size={18} /></div><span>当前余额</span><strong>¥{amount(account.totalBalance)}</strong><small>现金 ¥{amount(account.cashBalance)} · 赠送 ¥{amount(account.giftBalance)}</small></article>
      <article><div className="account-metric-icon amber"><CircleDollarSign size={18} /></div><span>近 30 天消耗</span><strong>¥{amount(usage?.totals?.spend)}</strong><small>按实际模型调用结算</small></article>
      <article><div className="account-metric-icon blue"><Activity size={18} /></div><span>近 30 天请求</span><strong>{integer(usage?.totals?.calls)}</strong><small>{integer(usage?.totals?.tokens)} tokens</small></article>
      <article><div className="account-metric-icon violet"><Gauge size={18} /></div><span>账户身份</span><strong className="metric-role">{roleName(account)}</strong><small>{account.vip?.active ? `有效期至 ${time(account.vip.expiresAt)}` : "当前站点默认用户组"}</small></article>
    </section>
    <div className="overview-panels">
      <section className="account-panel overview-usage"><div className="account-panel-head"><div><span className="panel-icon blue"><Database size={17} /></span><span><h2>用量快照</h2><p>近 30 天统计</p></span></div></div><div className="usage-snapshot"><span><small>输入 Token</small><strong>{integer(usage?.totals?.inputTokens)}</strong></span><span><small>输出 Token</small><strong>{integer(usage?.totals?.outputTokens)}</strong></span><span><small>使用模型</small><strong>{usage?.models?.length || 0}</strong></span></div></section>
      <section className="account-panel overview-status"><div className="account-panel-head"><div><span className="panel-icon green"><ShieldCheck size={17} /></span><span><h2>账户状态</h2><p>身份与所属站点</p></span></div></div><div className="status-rows"><span><small>登录邮箱</small><strong>{account.email}</strong></span><span><small>所属站点</small><strong>{account.siteName}</strong></span><span><small>状态</small><strong className="account-active"><i />正常</strong></span></div></section>
    </div>
  </div>;
}

function activityReward(activity) {
  const config = activity.config || {};
  if (activity.type === "REGISTER_TRIAL") return `注册后获得 ¥${amount(config.credit)} 赠送额度`;
  if (activity.type === "DAILY_CHECKIN") return `每日签到 ¥${amount(config.minReward)}–¥${amount(config.maxReward)} 赠送额度`;
  if (activity.type === "FIRST_TOPUP") return `首次充值赠送 ¥${amount(config.bonusCredit)} 赠送额度`;
  if (activity.type === "REFERRAL") return `邀请人 ¥${amount(config.inviterCredit)} · 新用户 ¥${amount(config.newUserCredit)}`;
  return "活动奖励详情请以当前站点规则为准";
}

function MarketingActivities({ account, activities }) {
  const [copied, setCopied] = useState(false);
  if (!activities?.length && !account.referral?.code) return null;
  const copyReferral = async () => {
    if (!account.referral?.code || !navigator.clipboard) return;
    await navigator.clipboard.writeText(account.referral.code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return <section className="marketing-user-panel account-panel">
    <div className="account-panel-head"><div><span className="panel-icon green"><Activity size={17} /></span><span><h2>营销活动</h2><p>当前站点正在生效的活动与邀请奖励</p></span></div></div>
    <div className="marketing-user-list">{activities.map((activity) => <article key={activity.type}><span className="marketing-user-icon"><GiftIcon type={activity.type} /></span><div><strong>{activity.title}</strong><small>{activity.description}</small><em>{activityReward(activity)}</em></div></article>)}</div>
    {account.referral?.code && <div className="referral-user-card"><div className="referral-user-title"><span className="marketing-user-icon blue"><UserPlus size={16} /></span><span><strong>我的邀请码</strong><small>分享给新用户，邀请进度会实时记录</small></span></div><code>{account.referral.code}</code><button type="button" onClick={copyReferral}><Copy size={14} />{copied ? "已复制" : "复制"}</button><b>已邀请 {integer(account.referral.completedCount)} 人</b></div>}
  </section>;
}

function GiftIcon({ type }) {
  return type === "REFERRAL" ? <UserPlus size={16} /> : type === "DAILY_CHECKIN" ? <CalendarDays size={16} /> : <CircleDollarSign size={16} />;
}

function Analytics({ account, usage }) {
  const maxSpend = Math.max(...(usage?.daily || []).map((item) => Number(item.spend)), 0.01);
  const totalSpend = Number(usage?.totals?.spend || 0);
  return <div className="account-page-stack">
    <div className="account-greeting"><span>数据分析</span><h1>数据看板</h1><p>统计周期为最近 {usage?.periodDays || 30} 天，仅包含你自己的调用数据。</p></div>
    <section className="analytics-summary">
      <article><span><ListChecks size={16} /></span><small>总请求数</small><strong>{integer(usage?.totals?.calls)}</strong></article>
      <article><span className="green"><CircleDollarSign size={16} /></span><small>总消耗</small><strong>¥{amount(usage?.totals?.spend)}</strong></article>
      <article><span className="violet"><Database size={16} /></span><small>总 Token</small><strong>{integer(usage?.totals?.tokens)}</strong></article>
      <article><span className="amber"><Gauge size={16} /></span><small>使用模型</small><strong>{usage?.models?.length || 0}</strong></article>
    </section>
    <section className="account-panel chart-panel"><div className="account-panel-head"><div><span className="panel-icon green"><BarChart3 size={17} /></span><span><h2>每日消耗趋势</h2><p>按调用日期汇总费用</p></span></div><em>¥{amount(totalSpend)}</em></div>{usage?.daily?.length ? <div className="usage-chart">{usage.daily.map((item) => <div className="chart-column" key={item.date}><span className="chart-value">¥{amount(item.spend)}</span><i style={{ height: `${Math.max(5, Number(item.spend) / maxSpend * 100)}%` }} /><small>{item.date.slice(5)}</small></div>)}</div> : <EmptyData text="还没有可分析的调用数据" />}</section>
    <section className="account-panel model-analysis"><div className="account-panel-head"><div><span className="panel-icon violet"><Database size={17} /></span><span><h2>模型调用分析</h2><p>不同模型的请求和费用占比</p></span></div></div>{usage?.models?.length ? <div className="model-analysis-list">{usage.models.map((model) => { const ratio = totalSpend ? Number(model.spend) / totalSpend * 100 : 0; return <article key={model.modelId}><span><strong>{model.modelName}</strong><small>{integer(model.calls)} 次 · {integer(model.inputTokens + model.outputTokens)} tokens</small></span><div><i><b style={{ width: `${Math.max(2, ratio)}%` }} /></i><em>{ratio.toFixed(1)}%</em><strong>¥{amount(model.spend)}</strong></div></article>; })}</div> : <EmptyData text="暂无模型调用记录" />}</section>
  </div>;
}

function UsageLogs({ account, usage }) {
  const [query, setQuery] = useState("");
  const rows = useMemo(() => (usage?.records || []).filter((record) => `${record.modelName}${record.id}`.toLowerCase().includes(query.toLowerCase())), [usage?.records, query]);
  return <div className="account-page-stack">
    <div className="account-greeting"><span>调用记录</span><h1>使用日志</h1><p>只展示当前账户在 {account.siteName} 的最近 200 条模型调用。</p></div>
    <section className="account-panel usage-log-panel"><div className="usage-log-toolbar"><label><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索模型或请求编号" /></label><span>{rows.length} 条记录</span></div>{rows.length ? <div className="user-usage-table"><div className="user-usage-row table-head"><span>时间 / 请求编号</span><span>模型</span><span>输入 Token</span><span>输出 Token</span><span>费用</span></div>{rows.map((record) => <div className="user-usage-row" key={record.id}><span><strong>{time(record.createdAt)}</strong><small>{record.id}</small></span><strong>{record.modelName}</strong><span>{integer(record.inputTokens)}</span><span>{integer(record.outputTokens)}</span><em>¥{amount(record.charge)}</em></div>)}</div> : <EmptyData text={query ? "没有匹配的使用记录" : "还没有模型调用记录"} />}</section>
  </div>;
}

function Wallet({ account }) {
  const router = useRouter();
  return <div className="account-page-stack">
    <div className="account-greeting"><span>余额与充值</span><h1>我的钱包</h1><p>管理当前站点的现金余额、赠送额度与充值套餐。</p></div>
    <section className="wallet-hero account-panel"><div><small>总可用额度</small><strong>￥{amount(account.totalBalance)}</strong><span>现金 ￥{amount(account.cashBalance)} · 赠送 ￥{amount(account.giftBalance)}</span></div><button type="button" onClick={() => router.push("/")}><CircleDollarSign size={16} />前往充值</button></section>
    <div className="overview-panels"><section className="account-panel"><div className="account-panel-head"><div><span className="panel-icon green"><ShieldCheck size={17} /></span><span><h2>余额说明</h2><p>额度会按模型实际用量结算</p></span></div></div><div className="wallet-facts"><span><small>现金余额</small><strong>￥{amount(account.cashBalance)}</strong></span><span><small>赠送余额</small><strong>￥{amount(account.giftBalance)}</strong></span><span><small>当前身份</small><strong>{roleName(account)}</strong></span></div></section><section className="account-panel"><div className="account-panel-head"><div><span className="panel-icon blue"><CalendarDays size={17} /></span><span><h2>每日签到</h2><p>每天登录领取站点赠送额度</p></span></div></div><div className="wallet-note"><CalendarDays size={19} /><p>签到与充值入口位于创作工作台的账户中心，领取记录会同步到当前钱包。</p></div></section></div>
  </div>;
}

function Profile({ account, setAccount, notify }) {
  const [displayName, setDisplayName] = useState(account.displayName);
  const [avatarUrl, setAvatarUrl] = useState(account.avatarUrl || "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const result = await api("/api/account/profile", { method: "POST", body: JSON.stringify({ displayName, avatarUrl, currentPassword, newPassword }) });
      setAccount(result.account);
      setCurrentPassword("");
      setNewPassword("");
      notify("个人资料已安全保存");
      window.setTimeout(() => notify(""), 3200);
    } catch (reason) {
      notify(reason.message);
      window.setTimeout(() => notify(""), 3200);
    } finally { setSaving(false); }
  };
  return <div className="account-page-stack">
    <div className="account-greeting"><span>账户设置</span><h1>个人资料</h1><p>管理昵称、登录信息和账户安全。</p></div>
    <section className="profile-hero"><Avatar account={{ ...account, avatarUrl }} /><div><h2>{account.displayName}</h2><p>{roleName(account)} · {account.email}</p></div><em><i />账户正常</em></section>
    <div className="profile-layout">
      <form className="account-panel profile-form" onSubmit={save}><div className="account-panel-head"><div><span className="panel-icon blue"><UserRound size={17} /></span><span><h2>基础资料</h2><p>邮箱不可在此页面修改</p></span></div></div><label><span>显示昵称</span><input value={displayName} minLength={2} maxLength={30} onChange={(event) => setDisplayName(event.target.value)} /></label><label><span>头像链接（HTTPS）</span><input value={avatarUrl} maxLength={500} onChange={(event) => setAvatarUrl(event.target.value)} placeholder="https://.../avatar.png" /></label><label><span>登录邮箱</span><input value={account.email} disabled /></label><div className="profile-divider"><LockKeyhole size={15} /><span><strong>修改密码</strong><small>不修改密码时保持以下两项为空</small></span></div><label><span>当前密码</span><input type="password" value={currentPassword} autoComplete="current-password" onChange={(event) => setCurrentPassword(event.target.value)} placeholder="修改密码时必填" /></label><label><span>新密码</span><input type="password" value={newPassword} minLength={10} maxLength={128} autoComplete="new-password" onChange={(event) => setNewPassword(event.target.value)} placeholder="至少 10 位" /></label><button disabled={saving || displayName.trim().length < 2}>{saving ? <LoaderCircle size={15} className="portal-spin" /> : <Save size={15} />}保存资料</button></form>
      <aside className="account-panel profile-facts"><div className="account-panel-head"><div><span className="panel-icon green"><ShieldCheck size={17} /></span><span><h2>账户信息</h2><p>只读安全信息</p></span></div></div><span><small>账户编号</small><strong>{account.id}</strong></span><span><small>所属站点</small><strong>{account.siteName}</strong></span><span><small>站点域名</small><strong>{account.hostname}</strong></span><span><small>当前身份</small><strong>{roleName(account)}</strong></span><span><small>VIP 状态</small><strong>{account.vip?.active ? time(account.vip.expiresAt) : "未开通"}</strong></span><div className="profile-security-note"><ShieldCheck size={15} /><p>密码使用 scrypt 哈希保存，服务端不会返回密码或哈希内容。</p></div></aside>
    </div>
  </div>;
}

function EmptyData({ text }) {
  return <div className="account-empty"><CalendarDays size={20} /><span>{text}</span></div>;
}
