"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, ArrowDownRight, ArrowUpRight, BadgeDollarSign, Boxes, Building2, CalendarCheck2,
  Check, ChevronDown, ChevronRight, CircleGauge, CircleUserRound, ClipboardCopy, Coins, CreditCard, Database, Download,
  ExternalLink, Eye, EyeOff, Gauge, KeyRound, Layers3, LoaderCircle, LockKeyhole, Pencil,
  LogOut, Mail, Menu, Megaphone, Network, Plus, RefreshCw, Save, Search, Settings2, ShieldCheck,
  Sparkles, Store, TicketCheck, ToggleLeft, ToggleRight, Trash2, UsersRound, WalletCards,
  Wifi, WifiOff, X, Zap
} from "lucide-react";

const nav = [
  { id: "dashboard", label: "经营概览", icon: CircleGauge },
  { id: "sites", label: "代理与分站", icon: Network },
  { id: "channels", label: "AI 渠道", icon: Database },
  { id: "models", label: "模型定价", icon: Sparkles },
  { id: "finance", label: "资金与账本", icon: WalletCards },
  { id: "codes", label: "兑换码", icon: TicketCheck },
  { id: "packages", label: "充值套餐", icon: Boxes },
  { id: "marketing", label: "营销活动", icon: Activity },
  { id: "users", label: "客户管理", icon: UsersRound },
  { id: "payments", label: "支付渠道", icon: CreditCard },
  { id: "licenses", label: "授权管理", icon: ShieldCheck },
  { id: "announcements", label: "站点公告", icon: Megaphone },
  { id: "settings", label: "站点设置", icon: Settings2 }
];

const hiddenNavByRole = { SUPER_ADMIN: new Set(["licenses"]), ADMIN: new Set(["sites", "channels", "licenses"]) };
const identityLabels = {
  ULTIMATE_ADMIN: { title: "终极管理员", subtitle: "全局控制平面" },
  SUPER_ADMIN: { title: "超级管理员", subtitle: "授权站点控制中心" },
  ADMIN: { title: "分站管理员", subtitle: "本站经营后台" }
};

const typeNames = { ROOT_AGENT: "主代理", AGENT: "代理", STATION: "分站" };
const eventNames = { SEED: "初始入账", USER_TOPUP: "用户充值", SERVICE_TOPUP: "服务预存", MODEL_USAGE: "用户调用", UPSTREAM_SETTLEMENT: "上游结算" };
const orderNames = { USER_TOPUP: "用户充值", SERVICE_TOPUP: "服务余额充值", SITE_CREATION: "创建分站", AGENT_UPGRADE: "代理升级", VIP_PURCHASE: "VIP 套餐", CREDIT_PACKAGE: "额度套餐" };
const defaultAiUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const aiProviders = [
  { code: "OPENAI_COMPATIBLE", name: "自定义兼容", mark: "API", baseUrl: "", hint: "OpenAI 协议" },
  { code: "OPENAI", name: "OpenAI", mark: "OA", baseUrl: "https://api.openai.com/v1", hint: "官方接口" },
  { code: "ANTHROPIC", name: "Anthropic", mark: "AN", baseUrl: "https://api.anthropic.com/v1", hint: "Claude 系列" },
  { code: "GEMINI", name: "Gemini", mark: "GE", baseUrl: "https://generativelanguage.googleapis.com/v1beta", hint: "Google AI" },
  { code: "AZURE_OPENAI", name: "Azure OpenAI", mark: "AZ", baseUrl: "", hint: "Azure 部署" },
  { code: "DEEPSEEK", name: "DeepSeek", mark: "DS", baseUrl: "https://api.deepseek.com/v1", hint: "官方接口" },
  { code: "MOONSHOT", name: "Kimi", mark: "KI", baseUrl: "https://api.moonshot.cn/v1", hint: "Moonshot AI" },
  { code: "QWEN", name: "通义千问", mark: "QW", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", hint: "阿里云百炼" },
  { code: "ZHIPU", name: "智谱 GLM", mark: "GL", baseUrl: "https://open.bigmodel.cn/api/paas/v4", hint: "智谱开放平台" },
  { code: "MINIMAX", name: "MiniMax", mark: "MM", baseUrl: "https://api.minimax.chat/v1", hint: "官方接口" },
  { code: "SILICONFLOW", name: "硅基流动", mark: "SF", baseUrl: "https://api.siliconflow.cn/v1", hint: "模型聚合" },
  { code: "OPENROUTER", name: "OpenRouter", mark: "OR", baseUrl: "https://openrouter.ai/api/v1", hint: "模型聚合" },
  { code: "DOUBAO", name: "豆包", mark: "DB", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", hint: "火山方舟" }
];

async function request(path, options = {}) {
  const controller = new AbortController();
  const { timeoutMs = 10_000, ...fetchOptions } = options;
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...fetchOptions,
      signal: controller.signal,
      headers: fetchOptions.body ? { "Content-Type": "application/json", ...(fetchOptions.headers || {}) } : fetchOptions.headers
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "请求失败");
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("服务连接超时，请检查核心服务是否运行");
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

function money(value) {
  return `¥${Number(value || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function time(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function IconButton({ label, children, onClick, danger = false }) {
  return <button type="button" className={`admin-icon-button ${danger ? "danger" : ""}`} title={label} aria-label={label} onClick={onClick}>{children}</button>;
}

function Status({ active, activeText = "运行中", inactiveText = "已暂停" }) {
  return <span className={`status-pill ${active ? "active" : "inactive"}`}><i />{active ? activeText : inactiveText}</span>;
}

export default function AdminPage() {
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState("dashboard");
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState("");
  const [data, setData] = useState({});
  const [busy, setBusy] = useState(false);
  const loadRequestId = useRef(0);
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);

  const selectedSite = useMemo(() => sites.find((site) => site.id === siteId) || sites[0], [sites, siteId]);
  const visibleNav = useMemo(() => nav.filter((item) => !hiddenNavByRole[me?.role]?.has(item.id)), [me?.role]);
  const notify = (message) => {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 2800);
  };

  const load = useCallback(async (currentTab = tab, currentSite = siteId) => {
    if (!me) return;
    const requestId = ++loadRequestId.current;
    const scopedSite = currentSite || me.scopeSiteId || "site_root_agent";
    setBusy(true);
    try {
      const [siteResult, dashboard, licenseResult] = await Promise.all([
        request("/api/sites"),
        request(`/api/dashboard?siteId=${encodeURIComponent(scopedSite)}`),
        request("/api/commercial-license")
      ]);
      setSites(siteResult.sites);
      const endpoints = {
        sites: `/api/sites/${scopedSite}/tree`,
        channels: `/api/ai-channels?siteId=${encodeURIComponent(scopedSite)}`,
        models: `/api/sites/${scopedSite}/model-prices`,
        finance: `/api/sites/${scopedSite}/ledger`,
        codes: `/api/sites/${scopedSite}/redeem-code-batches`,
        packages: `/api/sites/${scopedSite}/recharge-packages`,
        marketing: `/api/sites/${scopedSite}/marketing-activities`,
        users: `/api/sites/${scopedSite}/users`,
        payments: `/api/sites/${scopedSite}/payment-channels`,
        licenses: "/api/license-service/activations",
        announcements: `/api/admin/announcements?siteId=${encodeURIComponent(scopedSite)}`
      };
      const detail = endpoints[currentTab] ? await request(endpoints[currentTab]) : {};
      if (currentTab === "finance") {
        const [orders, usage] = await Promise.all([request(`/api/sites/${scopedSite}/orders`), request(`/api/sites/${scopedSite}/usage`)]);
        Object.assign(detail, orders, usage);
      }
      const stale = requestId !== loadRequestId.current;
      if (stale) return;
      setData({ dashboard, license: licenseResult.license, ...detail });
    } catch (error) {
      const stale = requestId !== loadRequestId.current;
      if (stale) return;
      if (error.status === 401) setMe(null);
      else notify(error.message);
    } finally {
      if (requestId === loadRequestId.current) setBusy(false);
    }
  }, [me, siteId, tab]);

  useEffect(() => {
    request("/api/auth/me").then((result) => {
      setMe(result.user);
      setSiteId(result.user.scopeSiteId || "site_root_agent");
    }).catch(() => setMe(null));
  }, []);

  useEffect(() => {
    if (!me) return undefined;
    let cancelled = false;
    Promise.resolve().then(() => { if (!cancelled) load(tab, siteId); });
    return () => { cancelled = true; };
  }, [me, tab, siteId, load]);

  const mutate = async (path, payload, success) => {
    try {
      await request(path, { method: "POST", body: JSON.stringify(payload) });
      notify(success);
      await load(tab, siteId);
    } catch (error) { notify(error.message); }
  };

  if (!me) return <Login onLogin={(user) => { setMe(user); setSiteId(user.scopeSiteId || "site_root_agent"); setTab("dashboard"); }} />;

  const currentNav = visibleNav.find((item) => item.id === tab) || visibleNav[0];
  const identity = identityLabels[me.role] || identityLabels.ADMIN;
  return <main className={`admin-shell role-${me.role.toLowerCase()}`}>
    <aside className={`admin-sidebar ${mobileNav ? "open" : ""}`}>
      <div className="admin-brand"><span><Zap size={17} fill="currentColor" /></span><div><strong>Vibeport</strong><small>CONTROL PLANE</small></div><IconButton label="关闭导航" onClick={() => setMobileNav(false)}><X size={18} /></IconButton></div>
      <div className="scope-card"><small>当前身份</small><strong><ShieldCheck size={15} /> {identity.title}</strong><span>{identity.subtitle}</span></div>
      <nav>{visibleNav.map((item) => <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => { setTab(item.id); setMobileNav(false); }}><item.icon size={17} /><span>{item.label}</span>{item.id === "sites" && <b>{sites.length || ""}</b>}</button>)}</nav>
      <div className="side-system"><span><i /> 核心服务正常</span><small>SQLite · 本地节点</small></div>
      <button className="logout-button" onClick={async () => { await request("/api/auth/logout", { method: "POST", body: "{}" }); setMe(null); }}><LogOut size={16} /> 退出后台</button>
    </aside>
    {mobileNav && <button className="nav-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}

    <section className="admin-main">
      <header className="admin-topbar">
        <IconButton label="打开导航" onClick={() => setMobileNav(true)}><Menu size={19} /></IconButton>
        <div className="page-title"><small>运营中心 / {currentNav.label}</small><h1>{currentNav.label}</h1></div>
        <div className="topbar-spacer" />
        <label className="site-switcher"><Store size={15} /><span><small>管理范围</small><select value={siteId} onChange={(event) => setSiteId(event.target.value)}>{sites.map((site) => <option key={site.id} value={site.id}>{site.display_name} · {site.hostname}</option>)}</select></span><ChevronDown size={14} /></label>
        <IconButton label="刷新数据" onClick={() => load()}><RefreshCw size={17} className={busy ? "spin" : ""} /></IconButton>
        <div className="admin-user" title={me.displayName}>{String(me.displayName || me.username).slice(0, 1).toUpperCase()}</div>
      </header>

      <div className="admin-content">
        {tab === "dashboard" && <Dashboard dashboard={data.dashboard} sites={sites} onOpenSites={me.role === "ADMIN" ? null : () => setTab("sites")} />}
        {tab === "sites" && <SitesView sites={sites} mutate={mutate} onCreate={() => setCreateOpen(true)} />}
        {tab === "channels" && <ChannelsView key={siteId} channels={data.channels || []} site={selectedSite} reload={() => load("channels", siteId)} notify={notify} />}
        {tab === "models" && <ModelsView key={siteId} prices={data.prices || []} siteId={siteId} mutate={mutate} />}
        {tab === "finance" && <FinanceView entries={data.entries || []} orders={data.orders || []} usage={data.usage || []} />}
        {tab === "codes" && <RedeemCodesView key={siteId} site={selectedSite} batches={data.batches || []} reload={() => load("codes", siteId)} notify={notify} />}
        {tab === "packages" && <PackagesView key={siteId} site={selectedSite} packages={data.packages || []} orders={data.packageOrders || []} reload={() => load("packages", siteId)} notify={notify} />}
        {tab === "marketing" && <MarketingActivitiesView key={siteId} site={selectedSite} activities={data.activities || []} reload={() => load("marketing", siteId)} notify={notify} />}
        {tab === "users" && <UsersView users={data.users || []} />}
        {tab === "payments" && <PaymentsView channels={data.channels || []} siteId={siteId} mutate={mutate} />}
        {tab === "licenses" && <LicenseManagementView activations={data.activations || []} onIssue={async (payload) => { const result = await request("/api/license-service/issue", { method: "POST", body: JSON.stringify(payload) }); notify("商业授权已签发，请立即安全发送给客户"); await load("licenses", siteId); return result; }} onAction={(licenseId, action) => mutate(`/api/license-service/activations/${licenseId}`, { action }, action === "MIGRATE" ? "旧服务器绑定已释放" : "授权状态已更新")} />}
        {tab === "announcements" && <AnnouncementsStudioView key={siteId} announcements={data.announcements || []} site={selectedSite} mutate={mutate} me={me} />}
        {tab === "settings" && <SettingsView key={selectedSite?.id} site={selectedSite} mutate={mutate} me={me} license={data.license} />}
      </div>
    </section>
    {createOpen && <CreateSiteModal parent={selectedSite} onClose={() => setCreateOpen(false)} onCreate={async (payload) => { await request("/api/sites", { method: "POST", body: JSON.stringify(payload) }); setCreateOpen(false); notify("新站点已自动创建"); await load("sites", siteId); }} />}
    {notice && <div className="admin-toast"><Check size={15} />{notice}</div>}
  </main>;
}

function Login({ onLogin }) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const submit = async () => {
    setLoading(true); setError("");
    const submittedUsername = username.trim();
    const submittedPassword = password;
    try { const result = await request("/api/auth/login", { method: "POST", body: JSON.stringify({ username: submittedUsername, password: submittedPassword }) }); onLogin(result.user); }
    catch (reason) { setError(reason.message); }
    finally { setLoading(false); }
  };
  return <main className="login-screen"><section className="login-brand"><div className="login-logo"><Zap size={20} fill="currentColor" /></div><div><span>VIBEPORT CONTROL PLANE</span><h1>每个身份都有<br />清晰的经营边界。</h1><p>终极管理员、超级管理员与分站管理员共用一个入口，系统会自动隔离各自的数据和操作范围。</p></div><footer><ShieldCheck size={16} /> 管理密钥不会发送到任何分站</footer></section><section className="login-panel"><div className="admin-login-form" autoComplete="on" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); submit(); } }}><div className="login-kicker"><LockKeyhole size={17} /> 安全登录</div><h2>进入管理后台</h2><p>请输入为当前管理身份分配的账号。</p><label>管理员账号<input name="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="输入管理员账号" /></label><label>后台密码<div className="password-field"><input autoFocus name="password" autoComplete="current-password" type={show ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="输入后台密码" /><button type="button" title={show ? "隐藏密码" : "显示密码"} aria-label={show ? "隐藏密码" : "显示密码"} onClick={() => setShow(!show)}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></label>{error && <div className="login-error">{error}</div>}<button type="button" className="primary-button login-submit" onClick={submit} disabled={loading}>{loading ? <LoaderCircle size={17} className="spin" /> : <KeyRound size={17} />}验证并进入</button></div></section></main>;
}

function Dashboard({ dashboard, sites, onOpenSites }) {
  if (!dashboard) return <Loading />;
  const t = dashboard.totals;
  const metrics = [
    ["服务余额", money(t.serviceBalance), "上下游预存总额", WalletCards, "mint"],
    ["累计实收", money(t.paidRevenue), `${t.orders} 笔充值订单`, BadgeDollarSign, "blue"],
    ["客户账户", t.users.toLocaleString("zh-CN"), `钱包合计 ${money(t.userWallets)}`, UsersRound, "amber"],
    ["模型调用", t.calls.toLocaleString("zh-CN"), `${Number(t.tokens).toLocaleString("zh-CN")} tokens`, Activity, "coral"]
  ];
  const max = Math.max(...(dashboard.recentUsage || []).map((item) => item.tokens), 1);
  return <div className="view-stack"><div className="view-heading"><div><span>实时经营数据</span><h2>{dashboard.site.display_name}</h2><p>{dashboard.site.hostname} 及其全部下级节点</p></div><button className="secondary-button" onClick={onOpenSites}><Network size={16} />查看网络</button></div><section className="metric-grid">{metrics.map(([label, value, hint, Icon, color]) => <article className="metric-card" key={label}><div className={`metric-icon ${color}`}><Icon size={18} /></div><span>{label}</span><strong>{value}</strong><small>{hint}</small></article>)}</section><section className="dashboard-grid"><div className="chart-panel"><div className="section-head"><div><h3>调用趋势</h3><p>最近 7 个有调用记录的日期</p></div><span className="trend"><ArrowUpRight size={14} /> 实时结算</span></div><div className="bar-chart">{dashboard.recentUsage?.length ? dashboard.recentUsage.map((item) => <div className="bar-item" key={item.day}><span title={`${item.tokens} tokens`} style={{ height: `${Math.max(8, item.tokens / max * 100)}%` }} /><small>{item.day.slice(5)}</small></div>) : <div className="empty-chart"><Activity size={22} /><span>暂无调用数据</span></div>}</div></div><div className="network-panel"><div className="section-head"><div><h3>节点状态</h3><p>当前管理范围</p></div><Status active={dashboard.site.status === "ACTIVE"} /></div><div className="network-numbers"><div><strong>{t.stations}</strong><span>分站</span></div><div><strong>{t.agents}</strong><span>代理</span></div><div><strong>{t.activeSites}/{t.nodes}</strong><span>运行中</span></div></div><div className="balance-line"><span>待支付订单</span><strong>{money(t.pendingRevenue)}</strong></div><div className="balance-line"><span>调用收入</span><strong>{money(t.usageRevenue)}</strong></div></div></section><section className="recent-sites"><div className="section-head"><div><h3>最新站点</h3><p>主代理域名下的实际节点</p></div></div><div className="compact-site-list">{sites.slice(-5).reverse().map((site) => <div key={site.id}><span className="site-monogram">{site.display_name.slice(0, 1).toUpperCase()}</span><span><strong>{site.display_name}</strong><small>{site.hostname}</small></span><em>{typeNames[site.node_type]}</em><Status active={site.status === "ACTIVE"} /></div>)}</div></section></div>;
}

function SitesView({ sites, mutate, onCreate }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => new Set());
  const [selectedId, setSelectedId] = useState("");
  const [report, setReport] = useState(null);
  const [reportLoading, setReportLoading] = useState(false);
  const siteMap = useMemo(() => new Map(sites.map((site) => [site.id, site])), [sites]);
  const children = useMemo(() => {
    const result = new Map();
    for (const site of sites) {
      const parentId = site.parent_site_id || "__root__";
      result.set(parentId, [...(result.get(parentId) || []), site]);
    }
    return result;
  }, [sites]);
  const roots = sites.filter((site) => !site.parent_site_id || !siteMap.has(site.parent_site_id));
  const normalizedQuery = query.trim().toLowerCase();
  const visibleIds = useMemo(() => {
    if (!normalizedQuery) return null;
    const ids = new Set();
    for (const site of sites) {
      if (!`${site.display_name}${site.hostname}`.toLowerCase().includes(normalizedQuery)) continue;
      let current = site;
      while (current && !ids.has(current.id)) {
        ids.add(current.id);
        current = siteMap.get(current.parent_site_id);
      }
    }
    return ids;
  }, [normalizedQuery, siteMap, sites]);
  const toggle = (siteId) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(siteId)) next.delete(siteId); else next.add(siteId);
    return next;
  });
  const openReport = async (site) => {
    setSelectedId(site.id);
    setReportLoading(true);
    try {
      const result = await request(`/api/sites/${site.id}/report`);
      setReport(result.report);
    } catch {
      setReport(null);
    } finally {
      setReportLoading(false);
    }
  };
  const renderNode = (site, depth = 0) => {
    if (visibleIds && !visibleIds.has(site.id)) return null;
    const childSites = children.get(site.id) || [];
    const open = normalizedQuery || expanded.has(site.id);
    return <div className="agent-tree-branch" key={site.id}>
      <div className={`agent-tree-node ${selectedId === site.id ? "selected" : ""}`} role="button" tabIndex={0} onClick={() => openReport(site)} onKeyDown={(event) => { if (event.key === "Enter") openReport(site); }} style={{ marginLeft: `${Math.min(depth, 8) * 16}px` }}>
        <button className={`tree-toggle ${childSites.length ? "has-children" : ""}`} type="button" aria-label={open ? "收起下级站点" : "展开下级站点"} onClick={(event) => { event.stopPropagation(); if (childSites.length) toggle(site.id); }}>{childSites.length ? (open ? <ChevronDown size={15} /> : <ChevronRight size={15} />) : <span />}</button>
        <span className="site-monogram">{site.display_name.slice(0, 1).toUpperCase()}</span>
        <span className="tree-site-name"><strong>{site.display_name}</strong><small>{site.hostname}</small></span>
        <em className={`node-badge ${site.node_type.toLowerCase()}`}>{typeNames[site.node_type]}</em>
        {childSites.length > 0 && <span className="child-count">{childSites.length} 个直属下级</span>}
        <Status active={site.status === "ACTIVE"} />
        <div className="tree-node-actions" onClick={(event) => event.stopPropagation()}>
          <button className="text-button" onClick={() => mutate(`/api/sites/${site.id}/status`, { status: site.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE" }, site.status === "ACTIVE" ? "站点已暂停" : "站点已恢复")}>{site.status === "ACTIVE" ? "暂停" : "恢复"}</button>
          <a href={`http://${site.hostname}`} target="_blank" rel="noreferrer" title="访问站点"><ExternalLink size={14} /></a>
        </div>
      </div>
      {open && childSites.length > 0 && <div className="agent-tree-children">{childSites.map((child) => renderNode(child, depth + 1))}</div>}
    </div>;
  };
  return <div className="view-stack">
    <div className="view-heading"><div><span>代理层级</span><h2>代理与分站</h2><p>默认仅显示超级管理员，展开后查看旗下站点；点击任意节点打开经营报表。</p></div><button className="primary-button" onClick={onCreate}><Plus size={16} />创建节点</button></div>
    <div className="agent-report-layout">
      <section className="agent-tree-panel">
        <div className="agent-tree-head"><label><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索站点或域名" /></label><span>{sites.length} 个节点</span></div>
        <div className="agent-tree-list">{roots.map((site) => renderNode(site))}</div>
        <footer><ShieldCheck size={14} />点击箭头展开层级，点击站点名称查看报表</footer>
      </section>
      <SiteBusinessReport report={report} loading={reportLoading} />
    </div>
  </div>;
}

function SiteBusinessReport({ report, loading }) {
  if (loading) return <section className="site-report-panel report-placeholder"><LoaderCircle size={24} className="spin" /><h3>正在生成站点报表</h3><p>正在汇总营业额、Token 与客户数据</p></section>;
  if (!report) return <section className="site-report-panel report-placeholder"><CircleGauge size={25} /><h3>选择一个站点查看经营报表</h3><p>报表会统计该节点及其全部下级，普通分站则只显示本站数据。</p></section>;
  const summary = report.summary;
  const maxRevenue = Math.max(...report.daily.map((item) => item.revenue), 1);
  const maxTokens = Math.max(...report.daily.map((item) => item.tokens), 1);
  const maxModelTokens = Math.max(...report.models.map((item) => item.tokens), 1);
  const metrics = [
    ["累计营业额", money(summary.revenue), `${summary.orders} 笔客户订单`, BadgeDollarSign, "mint"],
    ["Token 消耗", Number(summary.tokens).toLocaleString("zh-CN"), `输入 ${Number(summary.inputTokens).toLocaleString("zh-CN")} · 输出 ${Number(summary.outputTokens).toLocaleString("zh-CN")}`, Activity, "coral"],
    ["模型调用", Number(summary.calls).toLocaleString("zh-CN"), `计费收入 ${money(summary.usageRevenue)}`, Sparkles, "blue"],
    ["客户账户", Number(summary.users).toLocaleString("zh-CN"), `钱包余额 ${money(summary.userWallets)}`, UsersRound, "amber"]
  ];
  return <section className="site-report-panel">
    <header className="site-report-head"><div><span>站点经营报表</span><h3>{report.site.display_name}</h3><p>{report.site.hostname} · {report.scope.includesDescendants ? `包含 ${report.scope.nodeCount - 1} 个下级节点` : "本站独立数据"}</p></div><Status active={report.site.status === "ACTIVE"} /></header>
    <div className="report-metrics">{metrics.map(([label, value, hint, Icon, color]) => <article key={label}><div className={`metric-icon ${color}`}><Icon size={16} /></div><span>{label}</span><strong>{value}</strong><small>{hint}</small></article>)}</div>
    <div className="report-charts">
      <article><div className="section-head"><div><h3>营业额趋势</h3><p>最近 14 天客户充值实收</p></div><strong>{money(summary.revenue)}</strong></div><div className="report-bar-chart revenue">{report.daily.map((item) => <div key={item.day} title={`${item.day} · ${money(item.revenue)}`}><i style={{ height: `${item.revenue ? Math.max(8, item.revenue / maxRevenue * 100) : 2}%` }} /><small>{item.day.slice(5)}</small></div>)}</div></article>
      <article><div className="section-head"><div><h3>Token 消耗趋势</h3><p>最近 14 天输入与输出合计</p></div><strong>{Number(summary.tokens).toLocaleString("zh-CN")}</strong></div><div className="report-bar-chart tokens">{report.daily.map((item) => <div key={item.day} title={`${item.day} · ${item.tokens} tokens`}><i style={{ height: `${item.tokens ? Math.max(8, item.tokens / maxTokens * 100) : 2}%` }} /><small>{item.day.slice(5)}</small></div>)}</div></article>
    </div>
    <div className="report-lower-grid">
      <article className="model-usage-report"><div className="section-head"><div><h3>模型消耗排行</h3><p>按 Token 使用量排序</p></div></div>{report.models.length ? report.models.map((model) => <div className="model-usage-row" key={model.model_id}><span><strong>{model.display_name}</strong><small>{model.calls} 次 · {money(model.revenue)}</small></span><div><i style={{ width: `${Math.max(3, model.tokens / maxModelTokens * 100)}%` }} /></div><b>{Number(model.tokens).toLocaleString("zh-CN")}</b></div>) : <div className="report-empty">暂无模型调用</div>}</article>
      <article className="report-summary-card"><div className="section-head"><div><h3>资金摘要</h3><p>当前范围实时汇总</p></div></div><div><span>服务余额</span><strong>{money(summary.serviceBalance)}</strong></div><div><span>待支付订单</span><strong>{money(summary.pendingRevenue)}</strong></div><div><span>调用计费收入</span><strong>{money(summary.usageRevenue)}</strong></div><div><span>站点数量</span><strong>{report.scope.nodeCount}</strong></div></article>
    </div>
    {report.nodes.length > 1 && <article className="report-node-table"><div className="section-head"><div><h3>下级站点贡献</h3><p>营业额、Token 与客户数据对比</p></div></div><div className="data-table"><div className="table-row table-header"><span>站点</span><span>营业额</span><span>订单</span><span>Token</span><span>调用</span><span>客户</span></div>{report.nodes.map((node) => <div className="table-row" key={node.id}><span><strong>{node.display_name}</strong><small>{node.hostname}</small></span><strong>{money(node.revenue)}</strong><span>{node.orders}</span><span>{Number(node.tokens).toLocaleString("zh-CN")}</span><span>{node.calls}</span><span>{node.users}</span></div>)}</div></article>}
  </section>;
}

function channelForm(channel) {
  return {
    id: channel?.id,
    name: channel?.name || "",
    provider: channel?.provider || "OPENAI_COMPATIBLE",
    baseUrl: channel?.baseUrl || "",
    apiKeys: "",
    priority: channel?.priority ?? 10,
    weight: channel?.weight ?? 100,
    timeoutMs: channel?.timeoutMs ?? 60000,
    upstreamFormat: channel?.upstreamFormat || "RESPONSES",
    userAgent: channel?.userAgent || defaultAiUserAgent,
    enabled: channel ? channel.status !== "DISABLED" : true,
    models: (channel?.models || []).map((model, index) => ({
      routeId: model.routeId || `existing-${index}`,
      catalogModelId: model.catalogModelId || null,
      displayName: model.displayName || "",
      upstreamModelId: model.upstreamModelId || "",
      contextWindow: model.contextWindow || 128000,
      enabled: model.enabled !== false
    }))
  };
}

function ModelPicker({ value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const query = value.trim().toLowerCase();
  const filtered = options.filter((model) => !query || model.toLowerCase().includes(query)).slice(0, 100);
  return <div className={`model-picker ${open ? "open" : ""}`} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <input value={value} onFocus={() => setOpen(true)} onChange={(event) => { onChange(event.target.value); setOpen(true); }} placeholder="选择或输入上游模型 ID" />
    <button type="button" title="选择已获取模型" aria-label="选择已获取模型" onClick={() => setOpen(!open)}><ChevronDown size={15} /></button>
    {open && <div className="model-picker-menu">{filtered.length ? filtered.map((model) => <button type="button" key={model} onClick={() => { onChange(model); setOpen(false); }}>{model}{model === value && <Check size={13} />}</button>) : <span>{options.length ? "没有匹配的模型" : "请先获取模型列表"}</span>}</div>}
  </div>;
}

function ChannelsView({ channels, site, reload, notify }) {
  const [activeId, setActiveId] = useState("new");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connectionResult, setConnectionResult] = useState(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState([]);
  const [showApiKeys, setShowApiKeys] = useState(false);
  const [form, setForm] = useState(() => channelForm(null));
  const selectChannel = (channel) => {
    setActiveId(channel?.id || "new");
    setForm(channelForm(channel));
    setDiscoveredModels(channel?.discoveredModels || []);
    setConnectionResult(null);
    setShowApiKeys(false);
  };

  if (site?.node_type === "STATION") return <div className="view-stack"><div className="view-heading"><div><span>服务端凭据隔离</span><h2>AI 渠道</h2><p>普通分站使用上级提供的模型，不保存上游 API Key。</p></div></div><div className="channel-boundary"><ShieldCheck size={22} /><h3>当前节点没有渠道管理权限</h3><p>请切换到主代理或代理节点。</p></div></div>;

  const save = async () => {
    setSaving(true);
    try {
      const apiKeys = form.apiKeys.split(/[\s,]+/).map((key) => key.trim()).filter(Boolean);
      const payload = { ...form, siteId: site.id, discoveredModels, apiKeys: apiKeys.length ? apiKeys : undefined };
      const result = await request("/api/ai-channels", { method: "POST", body: JSON.stringify(payload) });
      setActiveId(result.channel.id);
      setForm(channelForm(result.channel));
      setDiscoveredModels(result.channel.discoveredModels || []);
      notify("AI 渠道已加密保存");
      await reload();
    } catch (error) { notify(error.message); }
    finally { setSaving(false); }
  };
  const health = async () => {
    if (!form.id) return;
    setChecking(true);
    try {
      const result = await request(`/api/ai-channels/${form.id}/health`, { method: "POST", body: "{}" });
      notify(result.healthy ? `通道正常 · ${result.modelCount} 个模型 · ${result.latencyMs} ms` : `通道测速失败：${result.error}`);
      await reload();
    } catch (error) { notify(error.message); }
    finally { setChecking(false); }
  };
  const remove = async () => {
    if (!form.id || !window.confirm(`确定删除渠道“${form.name}”吗？`)) return;
    try {
      await request(`/api/ai-channels/${form.id}`, { method: "DELETE" });
      selectChannel(null);
      notify("AI 渠道已删除");
      await reload();
    } catch (error) { notify(error.message); }
  };
  const updateModel = (routeId, changes) => setForm({ ...form, models: form.models.map((model) => model.routeId === routeId ? { ...model, ...changes } : model) });
  const addModel = () => {
    const firstUnused = discoveredModels.find((candidate) => !form.models.some((model) => model.upstreamModelId === candidate)) || "";
    setForm({ ...form, models: [...form.models, { routeId: `new-${Date.now()}-${form.models.length}`, catalogModelId: null, displayName: firstUnused, upstreamModelId: firstUnused, contextWindow: 128000, enabled: true }] });
  };
  const removeModel = (routeId) => setForm({ ...form, models: form.models.filter((model) => model.routeId !== routeId) });
  const chooseProvider = (provider) => {
    const currentProvider = aiProviders.find((item) => item.code === form.provider);
    const mayReplaceName = !form.name || form.name === `${currentProvider?.name}渠道`;
    setForm({
      ...form,
      provider: provider.code,
      baseUrl: provider.baseUrl,
      name: mayReplaceName ? `${provider.name}渠道` : form.name
    });
    setDiscoveredModels([]);
    setConnectionResult(null);
  };
  const currentConnectionPayload = () => {
    const apiKey = form.apiKeys.split(/[\s,]+/).map((key) => key.trim()).find(Boolean);
    if (!form.baseUrl.trim()) throw new Error("请先填写 Base URL");
    if (!apiKey && !form.id) throw new Error("请先填写 API Key");
    return {
      channelId: form.id,
      siteId: site.id,
      provider: form.provider,
      baseUrl: form.baseUrl,
      apiKey,
      timeoutMs: Math.min(Number(form.timeoutMs) || 15_000, 15_000),
      userAgent: form.userAgent
    };
  };
  const testConnection = async () => {
    setTesting(true);
    setConnectionResult(null);
    try {
      const result = await request("/api/ai-channels/test-connection", {
        method: "POST",
        timeoutMs: 18_000,
        body: JSON.stringify(currentConnectionPayload())
      });
      setConnectionResult(result);
      setForm((current) => ({ ...current, baseUrl: result.baseUrl }));
      notify(`API 连接正常 · ${result.latencyMs} ms`);
    } catch (error) { notify(error.message); }
    finally { setTesting(false); }
  };
  const discoverModels = async () => {
    setDiscovering(true);
    try {
      const result = await request("/api/ai-channels/discover-models", {
        method: "POST",
        timeoutMs: 18_000,
        body: JSON.stringify(currentConnectionPayload())
      });
      setDiscoveredModels(result.models);
      setForm((current) => ({
        ...current,
        baseUrl: result.baseUrl,
        models: current.models.map((model) => {
          const lookup = new Map(result.models.map((item) => [item.toLowerCase(), item]));
          const match = lookup.get(model.upstreamModelId.toLowerCase());
          return match ? { ...model, upstreamModelId: match } : model;
        })
      }));
      notify(`已获取 ${result.count} 个可用模型`);
    } catch (error) { notify(error.message); }
    finally { setDiscovering(false); }
  };

  return <div className="view-stack">
    <div className="view-heading">
      <div><span>仅管理后台可见</span><h2>AI 渠道</h2><p>管理上游凭据、请求协议和模型路由。</p></div>
      <button className="primary-button" onClick={() => selectChannel(null)}><Plus size={16} />添加渠道</button>
    </div>
    <div className="ai-channel-layout">
      <aside className="ai-channel-list">
        <div className="channel-list-head"><strong>上游渠道</strong><span>{channels.length}</span></div>
        {channels.length ? channels.map((channel) => <button key={channel.id} className={activeId === channel.id ? "active" : ""} onClick={() => selectChannel(channel)}>
          <span className={`channel-health ${channel.status.toLowerCase()}`}>{channel.status === "ACTIVE" ? <Wifi size={16} /> : <WifiOff size={16} />}</span>
          <span><strong>{channel.name}</strong><small>{channel.models.length} 个模型 · {channel.keyCount} 个 Key</small></span>
          <Status active={channel.status === "ACTIVE"} activeText="可用" inactiveText={channel.status === "DEGRADED" ? "异常" : "停用"} />
        </button>) : <div className="channel-empty"><Database size={22} /><span>还没有 AI 渠道</span></div>}
        <button className="new-channel-row" onClick={() => selectChannel(null)}><Plus size={15} />新建渠道</button>
      </aside>

      <section className="ai-channel-editor">
        <header>
          <div><span>{form.id ? "编辑渠道" : "新渠道"}</span><h3>{form.name || "自定义兼容渠道"}</h3></div>
          <button className={`large-toggle ${form.enabled ? "on" : ""}`} onClick={() => setForm({ ...form, enabled: !form.enabled })}><span><i /></span>{form.enabled ? "启用" : "停用"}</button>
        </header>

        <div className="provider-picker">
          <div className="provider-picker-head"><strong>选择供应商</strong><span>选择预设后自动填充接口地址，也可继续修改</span></div>
          <div className="provider-preset-grid">{aiProviders.map((provider) => <button key={provider.code} className={form.provider === provider.code ? "active" : ""} onClick={() => chooseProvider(provider)}>
            <i>{provider.mark}</i><span><strong>{provider.name}</strong><small>{provider.hint}</small></span>{form.provider === provider.code && <Check size={14} />}
          </button>)}</div>
        </div>

        <div className="channel-fields">
          <label><span>渠道名称</span><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：官方主通道" /></label>
          <label><span>接口类型</span><select value={form.provider} onChange={(event) => chooseProvider(aiProviders.find((item) => item.code === event.target.value))}>{aiProviders.map((provider) => <option key={provider.code} value={provider.code}>{provider.name}</option>)}</select></label>
          <label><span>上游格式</span><select value={form.upstreamFormat} onChange={(event) => setForm({ ...form, upstreamFormat: event.target.value })}>
            <option value="RESPONSES">Responses API</option>
            <option value="CHAT_COMPLETIONS">Chat Completions</option>
            <option value="ANTHROPIC_MESSAGES">Anthropic Messages</option>
          </select></label>
          <label className="wide"><span>Base URL <b>可填根地址，自动识别 /v1</b></span><input value={form.baseUrl} onChange={(event) => { setForm({ ...form, baseUrl: event.target.value }); setConnectionResult(null); }} placeholder="https://api.example.com 或 https://api.example.com/v1" /></label>
          <label className="wide api-key-setting"><span>API Key {form.id && <b>已保存 {channels.find((item) => item.id === form.id)?.keyCount || 0} 个，留空则不修改</b>}</span><div className="api-key-field"><input type={showApiKeys ? "text" : "password"} autoComplete="new-password" value={form.apiKeys} onChange={(event) => { setForm({ ...form, apiKeys: event.target.value }); setConnectionResult(null); }} placeholder="输入 Key；多个 Key 用逗号分隔" /><button type="button" title={showApiKeys ? "隐藏 Key" : "显示 Key"} aria-label={showApiKeys ? "隐藏 API Key" : "显示 API Key"} onClick={() => setShowApiKeys(!showApiKeys)}>{showApiKeys ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></label>
          <label className="wide"><span>自定义 User-Agent <b>部分中转站会校验客户端标识</b></span><input value={form.userAgent} onChange={(event) => setForm({ ...form, userAgent: event.target.value })} maxLength={300} /></label>
          <label><span>优先级</span><input type="number" min="0" max="1000" value={form.priority} onChange={(event) => setForm({ ...form, priority: Number(event.target.value) })} /></label>
          <label><span>权重</span><input type="number" min="1" max="1000" value={form.weight} onChange={(event) => setForm({ ...form, weight: Number(event.target.value) })} /></label>
          <label><span>超时时间（毫秒）</span><input type="number" min="1000" max="120000" value={form.timeoutMs} onChange={(event) => setForm({ ...form, timeoutMs: Number(event.target.value) })} /></label>
        </div>

        <div className="channel-models">
          <div className="channel-models-head">
            <span><strong>模型映射</strong><small>显示名称用于本站菜单，实际请求模型发送给上游</small></span>
            <div>
              {connectionResult && <em>连接正常 · {connectionResult.latencyMs} ms · {connectionResult.modelCount} 个模型</em>}
              {!connectionResult && discoveredModels.length > 0 && <em>已获取 {discoveredModels.length} 个模型</em>}
              <button className="discover-models-button" disabled={testing || discovering} onClick={testConnection}>{testing ? <LoaderCircle size={14} className="spin" /> : <Activity size={14} />}测试连接</button>
              <button className="discover-models-button" disabled={discovering || testing} onClick={discoverModels}>{discovering ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}获取模型列表</button>
              <button className="add-model-button" onClick={addModel}><Plus size={14} />添加模型</button>
            </div>
          </div>
          <div className="model-route-header"><span>菜单显示名</span><span>实际请求模型</span><span>上下文窗口</span><span>状态</span><span>操作</span></div>
          {form.models.length ? form.models.map((model) => <div className="channel-model-row" key={model.routeId}>
            <input value={model.displayName} onChange={(event) => updateModel(model.routeId, { displayName: event.target.value })} placeholder="例如：GPT-5.6" maxLength={80} />
            <ModelPicker value={model.upstreamModelId} options={discoveredModels} onChange={(value) => updateModel(model.routeId, { upstreamModelId: value })} />
            <input type="number" min="1" max="10000000" value={model.contextWindow} onChange={(event) => updateModel(model.routeId, { contextWindow: Number(event.target.value) })} aria-label={`${model.displayName || "模型"}上下文窗口`} />
            <button className={`model-check ${model.enabled ? "checked" : ""}`} title={model.enabled ? "停用模型" : "启用模型"} aria-label={`${model.enabled ? "停用" : "启用"}${model.displayName || "模型"}`} onClick={() => updateModel(model.routeId, { enabled: !model.enabled })}>{model.enabled && <Check size={13} />}</button>
            <IconButton label={`删除${model.displayName || "模型"}`} danger onClick={() => removeModel(model.routeId)}><Trash2 size={15} /></IconButton>
          </div>) : <div className="model-route-empty"><Layers3 size={20} /><span>还没有模型映射</span><button onClick={addModel}><Plus size={14} />添加第一个模型</button></div>}
        </div>

        <footer>
          {form.id && <><button className="danger-button" onClick={remove}><Trash2 size={15} />删除</button><button className="secondary-button" disabled={checking} onClick={health}>{checking ? <LoaderCircle size={15} className="spin" /> : <Gauge size={15} />}通道测速</button></>}
          <div />
          <button className="primary-button" disabled={saving} onClick={save}>{saving ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}保存渠道</button>
        </footer>
      </section>
    </div>
  </div>;
}

function ModelsView({ prices, siteId, mutate }) {
  const [forms, setForms] = useState(() => Object.fromEntries(prices.map((price) => [price.model_id, { retailMultiplier: price.retail_multiplier, childMultiplier: price.child_multiplier, enabled: Boolean(price.enabled) }])));
  const [openModels, setOpenModels] = useState(() => new Set());
  const multiplierLabel = (value) => Number(value || 0).toFixed(3);
  const previewPrice = (base, multiplier) => money(Number(base || 0) * Number(multiplier || 0));
  const toggleModel = (modelId) => setOpenModels((current) => {
    const next = new Set(current);
    if (next.has(modelId)) next.delete(modelId); else next.add(modelId);
    return next;
  });
  return <div className="view-stack">
    <div className="view-heading"><div><span>AI 渠道模型计费</span><h2>模型定价</h2><p>只需设置两个倍率：用户倍率决定本站售价，下级倍率决定代理与分站的结算价。</p></div></div>
    <div className="model-price-list">
      {prices.length ? prices.map((price) => {
        const form = forms[price.model_id] || {};
        const open = openModels.has(price.model_id);
        const sourceLabel = price.channel_names?.length ? price.channel_names.join(" · ") : price.source === "OFFICIAL" ? "官方模型池" : "上级渠道模型";
        return <article className={open ? "open" : ""} key={price.model_id}>
          <header role="button" tabIndex={0} onClick={() => toggleModel(price.model_id)} onKeyDown={(event) => { if (event.key === "Enter") toggleModel(price.model_id); }}>
            <div className="model-symbol"><Sparkles size={17} /></div>
            <div><h3>{price.display_name}</h3><span>{sourceLabel}</span></div>
            <span className="model-price-summary">用户 ×{multiplierLabel(form.retailMultiplier)} · 下级 ×{multiplierLabel(form.childMultiplier)}</span>
            <button className={`inline-toggle ${form.enabled ? "on" : ""}`} onClick={(event) => { event.stopPropagation(); setForms({ ...forms, [price.model_id]: { ...form, enabled: !form.enabled } }); }}>{form.enabled ? <ToggleRight size={25} /> : <ToggleLeft size={25} />}{form.enabled ? "已上架" : "已隐藏"}</button>
            <button className="model-expand-button" aria-label={open ? `收起 ${price.display_name}` : `展开 ${price.display_name}`} onClick={(event) => { event.stopPropagation(); toggleModel(price.model_id); }}>{open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}</button>
          </header>
          {open && <div className="multiplier-editor">
            <div className="multiplier-fields">
              <label><span>用户倍率 <i>本站用户零售价</i></span><div><b>×</b><input type="number" min="0.01" max="100" step="0.001" value={form.retailMultiplier ?? ""} onChange={(event) => setForms({ ...forms, [price.model_id]: { ...form, retailMultiplier: event.target.value } })} /></div></label>
              <label><span>下级倍率 <i>代理 / 分站批发价</i></span><div><b>×</b><input type="number" min="0.01" max="100" step="0.001" value={form.childMultiplier ?? ""} onChange={(event) => setForms({ ...forms, [price.model_id]: { ...form, childMultiplier: event.target.value } })} /></div></label>
              <button className="save-price-button" title="保存倍率" aria-label="保存倍率" onClick={() => mutate(`/api/sites/${siteId}/model-prices/${price.model_id}`, form, `${price.display_name} 倍率已保存`)}><Save size={15} />保存倍率</button>
            </div>
            {!price.pricing_ready && <div className="base-price-warning">该渠道没有返回官方基础价。倍率可以先保存，但需要补充基础价后才能正确计费。</div>}
            <div className="price-preview-grid">
              <div className="price-preview-card base"><span>{price.base_source === "UPSTREAM" ? "上级批发基准" : "官方基础价格"}</span><strong>输入 {money(price.base_input)}<i>/ 1M tokens</i></strong><strong>输出 {money(price.base_output)}<i>/ 1M tokens</i></strong></div>
              <div className="price-preview-card retail"><span>用户实际售价 <em>×{multiplierLabel(form.retailMultiplier)}</em></span><strong>输入 {previewPrice(price.base_input, form.retailMultiplier)}<i>/ 1M tokens</i></strong><strong>输出 {previewPrice(price.base_output, form.retailMultiplier)}<i>/ 1M tokens</i></strong></div>
              <div className="price-preview-card child"><span>下级结算价格 <em>×{multiplierLabel(form.childMultiplier)}</em></span><strong>输入 {previewPrice(price.base_input, form.childMultiplier)}<i>/ 1M tokens</i></strong><strong>输出 {previewPrice(price.base_output, form.childMultiplier)}<i>/ 1M tokens</i></strong></div>
            </div>
          </div>}
        </article>;
      }) : <div className="model-price-empty"><Sparkles size={23} /><h3>还没有可定价的模型</h3><p>请先到“AI 渠道”获取模型、添加模型映射并保存渠道。</p></div>}
    </div>
  </div>;
}

function FinanceView({ entries, orders, usage }) {
  const [mode, setMode] = useState("ledger");
  return <div className="view-stack"><div className="view-heading"><div><span>不可变流水</span><h2>资金与账本</h2><p>用户付款进入站长账户，服务余额只用于向上游结算。</p></div></div><div className="segmented"><button className={mode === "ledger" ? "active" : ""} onClick={() => setMode("ledger")}>账本流水 <b>{entries.length}</b></button><button className={mode === "orders" ? "active" : ""} onClick={() => setMode("orders")}>充值订单 <b>{orders.length}</b></button><button className={mode === "usage" ? "active" : ""} onClick={() => setMode("usage")}>调用明细 <b>{usage.length}</b></button></div>{mode === "ledger" && <div className="data-table finance-table"><div className="table-row table-header"><span>时间</span><span>业务</span><span>账户</span><span>说明</span><span>变动</span></div>{entries.map((entry) => <div className="table-row" key={entry.id}><span>{time(entry.created_at)}</span><strong>{eventNames[entry.event_type] || entry.event_type}</strong><span>{entry.bucket === "USER_WALLET" ? "用户钱包" : "服务余额"}</span><span>{entry.note}</span><em className={entry.amount >= 0 ? "amount-in" : "amount-out"}>{entry.amount >= 0 ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}{money(Math.abs(entry.amount))}</em></div>)}</div>}{mode === "orders" && <div className="data-table order-table"><div className="table-row table-header"><span>订单号 / 时间</span><span>类型</span><span>站点</span><span>渠道</span><span>实付 / 到账</span><span>状态</span></div>{orders.map((order) => <div className="table-row" key={order.id}><span><strong>{order.id}</strong><small>{time(order.created_at)}</small></span><span>{orderNames[order.order_type] || order.order_type}</span><span>{order.site_name}<small>{order.user_email}</small></span><span>{order.provider}</span><strong>{money(order.amount)} / {money(order.credit)}</strong><Status active={order.status === "PAID"} activeText="已支付" inactiveText={order.status === "PENDING" ? "待支付" : order.status} /></div>)}</div>}{mode === "usage" && <div className="data-table usage-table"><div className="table-row table-header"><span>时间</span><span>模型</span><span>用户</span><span>输入</span><span>输出</span><span>用户费用</span></div>{usage.map((record) => <div className="table-row" key={record.id}><span>{time(record.created_at)}</span><strong>{record.model_name}</strong><span>{record.user_email}<small>{record.hostname}</small></span><span>{record.input_tokens.toLocaleString("zh-CN")}</span><span>{record.output_tokens.toLocaleString("zh-CN")}</span><strong>{money(record.user_charge)}</strong></div>)}</div>}</div>;
}

function RedeemCodesView({ site, batches, reload, notify }) {
  const [form, setForm] = useState({ name: "日常充值码", creditType: "CASH", amount: 10, quantity: 10, expiresInDays: 30 });
  const [generating, setGenerating] = useState(false);
  const [issued, setIssued] = useState(null);
  const createBatch = async () => {
    setGenerating(true);
    try {
      const result = await request("/api/redeem-code-batches", { method: "POST", body: JSON.stringify({ ...form, siteId: site.id, amount: Number(form.amount), quantity: Number(form.quantity), expiresInDays: Number(form.expiresInDays) }) });
      setIssued(result);
      notify(`已生成 ${result.codes.length} 个兑换码，请立即保存`);
      await reload();
    } catch (error) { notify(error.message); }
    finally { setGenerating(false); }
  };
  const codeText = issued?.codes?.join("\n") || "";
  const copyCodes = async () => {
    try { await navigator.clipboard.writeText(codeText); notify("兑换码已复制到剪贴板"); }
    catch { notify("复制失败，请手动选择并复制"); }
  };
  const downloadCodes = () => {
    if (!issued) return;
    const rows = ["code,amount,credit_type,batch", ...issued.codes.map((code) => `"${code}",${issued.batch.amount},${issued.batch.creditType},"${issued.batch.name.replaceAll('"', '""')}"`)];
    const blob = new Blob([`\uFEFF${rows.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${issued.batch.name}-兑换码.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const revoke = async (batch) => {
    if (!window.confirm(`确定作废“${batch.name}”剩余的 ${batch.unusedCount} 个兑换码吗？已兑换额度不会追回。`)) return;
    try {
      await request(`/api/redeem-code-batches/${batch.id}/revoke`, { method: "POST", body: JSON.stringify({ siteId: site.id }) });
      notify("批次剩余兑换码已作废");
      await reload();
    } catch (error) { notify(error.message); }
  };
  return <div className="view-stack">
    <div className="view-heading"><div><span>哈希存储 · 一次性导出</span><h2>兑换码</h2><p>为 {site?.display_name} 批量生成现金或赠送额度兑换码。</p></div></div>
    <div className="redeem-admin-layout">
      <section className="redeem-create-panel"><div className="section-head"><div><h3>生成新批次</h3><p>每个兑换码只能成功使用一次</p></div><TicketCheck size={19} /></div><div className="redeem-form-grid"><label><span>批次名称</span><input value={form.name} maxLength={60} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label><label><span>到账类型</span><select value={form.creditType} onChange={(event) => setForm({ ...form, creditType: event.target.value })}><option value="CASH">现金额度 · 永久有效</option><option value="GIFT">赠送额度 · 限期有效</option></select></label><label><span>每码额度</span><input type="number" min="0.01" max="100000" step="0.01" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></label><label><span>生成数量</span><input type="number" min="1" max="500" value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} /></label>{form.creditType === "GIFT" && <label className="full"><span>赠送额度有效期（天）</span><input type="number" min="1" max="3650" value={form.expiresInDays} onChange={(event) => setForm({ ...form, expiresInDays: event.target.value })} /></label>}</div><button className="primary-button redeem-generate" disabled={generating} onClick={createBatch}>{generating ? <LoaderCircle size={15} className="spin" /> : <TicketCheck size={15} />}生成兑换码</button><p className="redeem-security-note"><ShieldCheck size={14} />明文只在生成成功后返回一次，关闭结果后无法从数据库恢复。</p></section>
      {issued ? <section className="issued-codes-panel"><div className="section-head"><div><h3>立即保存这批兑换码</h3><p>{issued.batch.name} · {issued.codes.length} 个 · 每码 {money(issued.batch.amount)}</p></div><button className="text-button" onClick={() => setIssued(null)}>关闭结果</button></div><textarea readOnly value={codeText} aria-label="新生成的兑换码" /><div className="issued-actions"><button className="secondary-button" onClick={copyCodes}><ClipboardCopy size={15} />复制全部</button><button className="primary-button" onClick={downloadCodes}><Download size={15} />导出 CSV</button></div></section> : <section className="issued-placeholder"><ShieldCheck size={22} /><h3>明文安全区</h3><p>新生成的兑换码将在这里显示一次。</p></section>}
    </div>
    <section className="redeem-batches"><div className="section-head"><div><h3>历史批次</h3><p>只展示状态统计，不返回兑换码明文</p></div><span>{batches.length} 个批次</span></div>{batches.length ? <div className="redeem-batch-list">{batches.map((batch) => <article key={batch.id}><div className="batch-main"><span className={`batch-icon ${batch.creditType.toLowerCase()}`}><TicketCheck size={17} /></span><span><strong>{batch.name}</strong><small>{batch.creditType === "CASH" ? "现金额度" : `赠送额度 · ${batch.expiresInDays} 天`} · 每码 {money(batch.amount)}</small></span></div><div className="batch-count"><strong>{batch.unusedCount}</strong><small>未使用</small></div><div className="batch-count"><strong>{batch.redeemedCount}</strong><small>已兑换</small></div><div className="batch-count"><strong>{batch.revokedCount}</strong><small>已作废</small></div><Status active={batch.status === "ACTIVE"} activeText="发放中" inactiveText="已作废" />{batch.status === "ACTIVE" && batch.unusedCount > 0 ? <button className="danger-button" onClick={() => revoke(batch)}><Trash2 size={14} />作废剩余</button> : <span className="batch-finished">已结束</span>}</article>)}</div> : <div className="empty-list"><TicketCheck size={22} /><span>还没有兑换码批次</span></div>}</section>
  </div>;
}

function packageForm(item) {
  return { id: item?.id, packageType: item?.packageType || "VIP", name: item?.name || "", description: item?.description || "", price: item?.price ?? 29, vipPrice: item?.vipPrice ?? 25, credit: item?.credit ?? 30, durationDays: item?.durationDays ?? 30, enabled: item?.enabled !== false, sortOrder: item?.sortOrder ?? 0 };
}

function PackagesView({ site, packages, orders, reload, notify }) {
  const [form, setForm] = useState(() => packageForm(null));
  const [saving, setSaving] = useState(false);
  const select = (item) => setForm(packageForm(item));
  const save = async () => {
    setSaving(true);
    try {
      const result = await request("/api/recharge-packages", { method: "POST", body: JSON.stringify({ ...form, siteId: site.id, price: Number(form.price), vipPrice: Number(form.vipPrice), credit: Number(form.credit), durationDays: Number(form.durationDays), sortOrder: Number(form.sortOrder) }) });
      setForm(packageForm(result.package));
      notify("充值套餐已保存");
      await reload();
    } catch (error) { notify(error.message); }
    finally { setSaving(false); }
  };
  const toggle = async (item) => {
    try {
      await request("/api/recharge-packages", { method: "POST", body: JSON.stringify({ ...packageForm(item), siteId: site.id, enabled: !item.enabled }) });
      notify(item.enabled ? "套餐已下架" : "套餐已上架");
      await reload();
    } catch (error) { notify(error.message); }
  };
  const confirmOrder = async (order) => {
    if (!window.confirm(`确认订单 ${order.id} 已收到 ${money(order.amount)} 吗？确认后将立即发放权益。`)) return;
    try {
      await request(`/api/payment-orders/${order.id}/confirm`, { method: "POST", body: "{}" });
      notify("订单已确认并发放权益");
      await reload();
    } catch (error) { notify(error.message); }
  };
  return <div className="view-stack"><div className="view-heading"><div><span>会员与额度商品</span><h2>充值套餐</h2><p>每个站点独立设置 VIP 月卡、包含额度和会员专享价格。</p></div><button className="primary-button" onClick={() => setForm(packageForm(null))}><Plus size={16} />新建套餐</button></div><div className="package-admin-layout"><section className="package-list-panel"><div className="section-head"><div><h3>已配置套餐</h3><p>{site?.display_name} · {packages.length} 个</p></div></div><div className="package-list">{packages.map((item) => <article className={form.id === item.id ? "active" : ""} key={item.id}><button className="package-select" onClick={() => select(item)}><span className={`package-symbol ${item.packageType.toLowerCase()}`}>{item.packageType === "VIP" ? <Sparkles size={17} /> : <Coins size={17} />}</span><span><strong>{item.name}</strong><small>{item.packageType === "VIP" ? `${item.durationDays} 天 · 含 ${money(item.credit)} 额度` : `${money(item.credit)} 额度 · VIP ${money(item.vipPrice)}`}</small></span><strong>{money(item.price)}</strong></button><button className={`inline-toggle ${item.enabled ? "on" : ""}`} onClick={() => toggle(item)}>{item.enabled ? <ToggleRight size={23} /> : <ToggleLeft size={23} />}{item.enabled ? "已上架" : "已下架"}</button></article>)}</div></section><section className="package-editor"><div className="section-head"><div><h3>{form.id ? "编辑套餐" : "新建套餐"}</h3><p>订单创建时会锁定当前价格与额度</p></div><button className={`large-toggle ${form.enabled ? "on" : ""}`} onClick={() => setForm({ ...form, enabled: !form.enabled })}><span><i /></span>{form.enabled ? "上架" : "下架"}</button></div><div className="package-type-switch"><button className={form.packageType === "VIP" ? "active" : ""} onClick={() => setForm({ ...form, packageType: "VIP" })}><Sparkles size={16} />VIP 套餐</button><button className={form.packageType === "CREDITS" ? "active" : ""} onClick={() => setForm({ ...form, packageType: "CREDITS" })}><Coins size={16} />额度包</button></div><div className="package-form"><label><span>套餐名称</span><input value={form.name} maxLength={60} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={form.packageType === "VIP" ? "例如：VIP 月卡" : "例如：100 额度包"} /></label><label><span>排序</span><input type="number" min="0" max="10000" value={form.sortOrder} onChange={(event) => setForm({ ...form, sortOrder: event.target.value })} /></label><label><span>普通售价</span><input type="number" min="0.01" step="0.01" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} /></label>{form.packageType === "CREDITS" ? <label><span>VIP 专享价</span><input type="number" min="0.01" step="0.01" value={form.vipPrice} onChange={(event) => setForm({ ...form, vipPrice: event.target.value })} /></label> : <label><span>有效天数</span><input type="number" min="1" max="3650" value={form.durationDays} onChange={(event) => setForm({ ...form, durationDays: event.target.value })} /></label>}<label className="full"><span>{form.packageType === "VIP" ? "每期包含额度" : "到账现金额度"}</span><input type="number" min="0.01" step="0.01" value={form.credit} onChange={(event) => setForm({ ...form, credit: event.target.value })} /></label><label className="full"><span>套餐说明</span><textarea value={form.description} maxLength={180} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="展示给用户的简短说明" /></label></div><button className="primary-button package-save" disabled={saving} onClick={save}>{saving ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}保存套餐</button></section></div><section className="package-orders"><div className="section-head"><div><h3>套餐订单</h3><p>手动支付订单确认后立即发放会员或额度</p></div><span>{orders.length} 笔</span></div><div className="package-order-list">{orders.length ? orders.map((order) => <article key={order.id}><span><strong>{order.packageName}</strong><small>{order.userName} · {order.userEmail}</small></span><span><strong>{money(order.amount)}</strong><small>到账 {money(order.credit)}</small></span><span><strong>{order.provider}</strong><small>{time(order.createdAt)}</small></span><Status active={order.status === "PAID"} activeText="已支付" inactiveText="待确认" />{order.status === "PENDING" ? <button className="primary-button" onClick={() => confirmOrder(order)}><Check size={14} />确认收款</button> : <span className="order-done">权益已发放</span>}</article>) : <div className="empty-list"><CreditCard size={21} /><span>还没有套餐订单</span></div>}</div></section></div>;
}

function UsersView({ users }) {
  const [query, setQuery] = useState("");
  const rows = users.filter((user) => `${user.email}${user.display_name}${user.hostname}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="view-stack"><div className="view-heading"><div><span>客户资产</span><h2>客户管理</h2><p>查看各分站用户、身份以及现金与赠送额度。</p></div></div><div className="table-toolbar"><label><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索邮箱、昵称或站点" /></label><span>{rows.length} 位客户</span></div><div className="data-table users-table"><div className="table-row table-header"><span>客户</span><span>所属站点</span><span>身份</span><span>现金 / 赠送</span><span>注册时间</span></div>{rows.map((user) => <div className="table-row" key={user.id}><div className="user-cell"><span>{user.display_name.slice(0, 1).toUpperCase()}</span><div><strong>{user.display_name}</strong><small>{user.email}</small></div></div><span>{user.site_name}<small>{user.hostname}</small></span><em className={`role-badge ${user.vip_active ? "vip" : ""}`} title={user.vip_active ? `有效期至 ${time(user.vip_expires_at)}` : undefined}>{user.role === "SITE_OWNER" ? "站长" : user.vip_active ? "VIP" : "普通用户"}</em><span><strong>{money(user.wallet)}</strong><small>赠送 {money(user.gift_balance)} · 已用 {money(user.gift_used)}</small></span><span>{time(user.created_at)}</span></div>)}</div></div>;
}

function PaymentsView({ channels, siteId, mutate }) {
  const [provider, setProvider] = useState("EPAY");
  const [form, setForm] = useState({ displayName: "易支付", merchantId: "", apiUrl: "", secret: "", enabled: true });
  const save = () => mutate(`/api/sites/${siteId}/payment-channels`, { provider, displayName: form.displayName, merchantId: form.merchantId, credentials: { apiUrl: form.apiUrl, secret: form.secret }, enabled: form.enabled }, `${provider} 渠道配置已加密保存`);
  return <div className="view-stack"><div className="view-heading"><div><span>收款直接到账</span><h2>支付渠道</h2><p>每个站点使用自己的商户账户，平台只保留订单记录。</p></div></div><div className="payment-layout"><section className="channel-list"><div className="section-head"><div><h3>已配置渠道</h3><p>密钥永不通过接口返回</p></div></div>{channels.length ? channels.map((channel) => <button key={channel.id} onClick={() => setProvider(channel.provider)}><span className={`channel-logo ${channel.provider.toLowerCase()}`}><CreditCard size={17} /></span><span><strong>{channel.displayName}</strong><small>{channel.provider} · 商户 {channel.merchantRef}</small></span><Status active={channel.enabled} activeText="已启用" inactiveText="已停用" /></button>) : <div className="empty-list"><CreditCard size={22} /><span>暂未配置在线支付</span></div>}</section><section className="channel-form"><div className="section-head"><div><h3>配置收款渠道</h3><p>AES-256-GCM 加密存储</p></div><div className="provider-tabs"><button className={provider === "EPAY" ? "active" : ""} onClick={() => { setProvider("EPAY"); setForm({ ...form, displayName: "易支付" }); }}>易支付</button><button className={provider === "CODEPAY" ? "active" : ""} onClick={() => { setProvider("CODEPAY"); setForm({ ...form, displayName: "码支付" }); }}>码支付</button></div></div><div className="form-grid"><label><span>显示名称</span><input value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} /></label><label><span>商户 ID</span><input value={form.merchantId} onChange={(event) => setForm({ ...form, merchantId: event.target.value })} placeholder="仅保存后四位用于展示" /></label><label className="full"><span>网关地址</span><input value={form.apiUrl} onChange={(event) => setForm({ ...form, apiUrl: event.target.value })} placeholder="https://pay.example.com/submit.php" /></label><label className="full"><span>商户密钥</span><input type="password" value={form.secret} onChange={(event) => setForm({ ...form, secret: event.target.value })} placeholder="保存后不可读取，只能覆盖" /></label></div><div className="form-footer"><button className="inline-toggle" onClick={() => setForm({ ...form, enabled: !form.enabled })}>{form.enabled ? <ToggleRight size={24} /> : <ToggleLeft size={24} />}{form.enabled ? "保存后启用" : "保存后停用"}</button><button className="primary-button" onClick={save}><Save size={16} />加密保存</button></div></section></div></div>;
}

function AnnouncementsView({ announcements, site, mutate, me }) {
  const [form, setForm] = useState({ id: "", title: "", content: "", scope: "LOCAL", enabled: true });
  const save = () => mutate("/api/announcements", { ...form, siteId: site.id }, form.id ? "公告已更新" : "公告已发布");
  return <div className="view-stack"><div className="view-heading"><div><span>管理后台通知</span><h2>站点公告</h2><p>公告只展示给本站及接收下发的代理/分站管理员，不会显示给旗下普通客户。</p></div></div><section className="settings-section"><div className="checkin-setting-body"><div className="checkin-setting-grid"><label><span>公告标题</span><input value={form.title} maxLength={80} onChange={(event) => setForm({ ...form, title: event.target.value })} /></label><label><span>下发范围</span><select value={form.scope} disabled={me.role === "ADMIN"} onChange={(event) => setForm({ ...form, scope: event.target.value })}><option value="LOCAL">仅本站管理员后台</option><option value="DESCENDANTS">下发到所有下级管理员后台</option></select></label><label className="full"><span>公告内容</span><textarea value={form.content} maxLength={1000} onChange={(event) => setForm({ ...form, content: event.target.value })} placeholder="输入管理员可见的公告内容" /></label></div><button className="primary-button" disabled={form.title.trim().length < 2 || form.content.trim().length < 2} onClick={save}><Save size={16} />{form.id ? "保存修改" : "发布公告"}</button></div></section><section className="package-orders"><div className="section-head"><div><h3>当前可见公告</h3><p>包含本站公告与上级下发公告</p></div><span>{announcements.length} 条</span></div><div className="package-order-list">{announcements.length ? announcements.map((item) => <article key={item.id}><span><strong>{item.title}</strong><small>{item.siteName || site.display_name} · {item.scope === "DESCENDANTS" ? "已下发" : "仅本站"}</small></span><span><small>{item.content}</small></span><button className="secondary-button" onClick={() => setForm({ id: item.id, title: item.title, content: item.content, scope: item.scope, enabled: true })}>编辑</button></article>) : <div className="empty-list"><Megaphone size={21} /><span>暂无管理员公告</span></div>}</div></section></div>;
}

function LicenseManagementView({ activations, onIssue, onAction }) {
  const [form, setForm] = useState({ issuedTo: "", hostnames: "", expiresDays: "0", activationUrl: "" });
  const [features, setFeatures] = useState(new Set(["CUSTOM_UPSTREAMS", "SUBSITES"]));
  const [license, setLicense] = useState("");
  const [busy, setBusy] = useState(false);
  const issue = async (event) => { event.preventDefault(); setBusy(true); try { const result = await onIssue({ ...form, hostnames: form.hostnames.split(/\s|,/).filter(Boolean), expiresDays: Number(form.expiresDays), features: [...features] }); setLicense(result.license); } finally { setBusy(false); } };
  const action = (item, type) => { if (window.confirm(`${type === "MIGRATE" ? "释放旧服务器绑定" : type === "REVOKE" ? "吊销" : type === "SUSPEND" ? "暂停" : "恢复"}授权 ${item.licenseId}？`)) onAction(item.licenseId, type); };
  return <div className="view-stack"><div className="view-heading"><div><span>私有授权服务</span><h2>商业授权管理</h2><p>签发后首次激活会绑定客户域名和一台服务器安装身份。</p></div></div><section className="license-issue-layout"><form className="license-issue-form" onSubmit={issue}><h3>签发商业授权</h3><label><span>客户名称</span><input required value={form.issuedTo} onChange={(event) => setForm({ ...form, issuedTo: event.target.value })} placeholder="例如：星海科技" /></label><label><span>绑定域名</span><input required value={form.hostnames} onChange={(event) => setForm({ ...form, hostnames: event.target.value })} placeholder="agent.example.com, *.agent.example.com" /></label><label><span>有效天数 <i>0 代表永久</i></span><input type="number" min="0" max="3650" value={form.expiresDays} onChange={(event) => setForm({ ...form, expiresDays: event.target.value })} /></label><label><span>授权服务地址 <i>留空使用本机 PUBLIC_APP_URL</i></span><input value={form.activationUrl} onChange={(event) => setForm({ ...form, activationUrl: event.target.value })} placeholder="https://license.example.com/api/license-service/activate" /></label><div className="license-feature-picks">{[["CUSTOM_UPSTREAMS", "自定义 AI 上游"], ["SUBSITES", "代理与分站"]].map(([id, label]) => <button type="button" key={id} className={features.has(id) ? "selected" : ""} onClick={() => setFeatures((current) => { const next = new Set(current); next.has(id) ? next.delete(id) : next.add(id); return next; })}><Check size={14} />{label}</button>)}</div><button className="primary-button" disabled={busy || !features.size}>{busy ? "签发中" : "签发授权码"}</button></form>{license && <div className="issued-license"><span>仅此一次显示完整授权码</span><textarea readOnly value={license} /><button className="secondary-button" onClick={() => navigator.clipboard?.writeText(license)}><ClipboardCopy size={15} />复制授权码</button></div>}</section><section className="license-activation-list"><div className="section-head"><div><h3>已绑定服务器</h3><p>迁移会释放旧安装身份；暂停或吊销将在当前租约到期后生效。</p></div><span>{activations.length} 条</span></div>{activations.length ? activations.map((item) => <article key={item.licenseId}><div><strong>{item.licenseId}</strong><small>{item.hostname} · 安装 {item.installationFingerprint}</small></div><div><small>激活 {time(item.activatedAt)} · 最近 {time(item.lastSeenAt)} · {item.lastIp || "-"}</small><em className={`license-status ${item.status.toLowerCase()}`}>{item.status}</em></div><div className="license-actions"><button onClick={() => action(item, "MIGRATE")}>迁移</button>{item.status === "ACTIVE" ? <button onClick={() => action(item, "SUSPEND")}>暂停</button> : <button onClick={() => action(item, "RESUME")}>恢复</button>}<button className="danger" onClick={() => action(item, "REVOKE")}>吊销</button></div></article>) : <div className="empty-list"><ShieldCheck size={21} /><span>还没有客户完成在线激活</span></div>}</section></div>;
}

function AnnouncementsStudioView({ announcements, site, mutate, me }) {
  const [form, setForm] = useState({ id: "", title: "", content: "", scope: "LOCAL", enabled: true });
  const save = () => mutate("/api/announcements", { ...form, siteId: site.id }, form.id ? "公告已更新" : "公告已发布");
  const reset = () => setForm({ id: "", title: "", content: "", scope: "LOCAL", enabled: true });
  const titleLength = form.title.length;
  const contentLength = form.content.length;
  const isValid = form.title.trim().length >= 2 && form.content.trim().length >= 2;
  const previewTitle = form.title.trim() || "公告标题预览";
  const previewContent = form.content.trim() || "在这里预览管理员最终看到的公告内容。保持简短、明确，重要信息放在第一句。";
  return <div className="view-stack announcement-view">
    <div className="view-heading announcement-heading"><div><span>管理后台通知</span><h2>站点公告</h2><p>给管理员发布站点动态。公告不会显示给普通注册用户。</p></div><div className="announcement-heading-stat"><span><Megaphone size={16} /></span><div><strong>{announcements.length}</strong><small>当前可见公告</small></div></div></div>
    <section className="announcement-studio">
      <div className="announcement-editor">
        <div className="announcement-kicker">COMPOSE NOTICE</div>
        <div className="announcement-editor-head"><div><h3>{form.id ? "编辑公告" : "创建新公告"}</h3><p>内容会实时同步到右侧预览。</p></div>{form.id && <button className="announcement-reset" type="button" onClick={reset}><Plus size={14} />新建公告</button>}</div>
        <div className="announcement-form">
          <label className="announcement-title-field"><span>公告标题 <em>{titleLength}/80</em></span><input value={form.title} maxLength={80} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="例如：本周模型服务维护通知" /></label>
          <div className="announcement-scope-field"><span>下发范围</span><div className="announcement-scope-options"><button type="button" className={form.scope === "LOCAL" ? "active" : ""} onClick={() => setForm({ ...form, scope: "LOCAL" })}><span className="announcement-scope-dot local" /><span><strong>仅本站</strong><small>只在当前站点后台显示</small></span></button><button type="button" disabled={me.role === "ADMIN"} className={form.scope === "DESCENDANTS" ? "active" : ""} onClick={() => setForm({ ...form, scope: "DESCENDANTS" })}><span className="announcement-scope-dot descendants" /><span><strong>下发下级</strong><small>同步给所有下级管理员</small></span>{me.role === "ADMIN" && <em>上级控制</em>}</button></div></div>
          <label className="announcement-content-field"><span>公告内容 <em>{contentLength}/1000</em></span><textarea value={form.content} maxLength={1000} onChange={(event) => setForm({ ...form, content: event.target.value })} placeholder="写下管理员需要知道的变更、活动或维护信息……" /></label>
        </div>
        <footer className="announcement-editor-footer"><span><i className={`announcement-save-state ${isValid ? "ready" : ""}`} />{form.id ? "编辑模式" : "草稿未发布"}</span><button className="primary-button announcement-save" disabled={!isValid} onClick={save}><Save size={15} />{form.id ? "保存修改" : "发布公告"}</button></footer>
      </div>
      <aside className="announcement-preview-panel"><div className="announcement-kicker">LIVE PREVIEW</div><div className="announcement-preview-head"><div><h3>管理员看到的样子</h3><p>发布前确认内容层级和下发范围。</p></div><Eye size={17} /></div><article className="announcement-preview-card"><div className="announcement-preview-meta"><span><i />站点公告</span><time>刚刚</time></div><h4>{previewTitle}</h4><p>{previewContent}</p><footer><span>{site?.display_name || "当前站点"}</span><b>{form.scope === "DESCENDANTS" ? "已下发下级" : "仅本站可见"}</b></footer></article><div className="announcement-preview-note"><ShieldCheck size={14} /><span>仅管理员可见，不会出现在普通用户前台。</span></div></aside>
    </section>
    <section className="announcement-history"><div className="announcement-history-head"><div><span className="announcement-kicker">NOTICE HISTORY</span><h3>当前可见公告</h3><p>包含本站公告与上级下发公告。</p></div><strong>{announcements.length}<small>条</small></strong></div><div className="announcement-history-list">{announcements.length ? announcements.map((item) => <article className="announcement-history-item" key={item.id}><span className="announcement-history-icon"><Megaphone size={15} /></span><div className="announcement-history-main"><div><strong>{item.title}</strong><span>{item.siteName || site.display_name} · {item.scope === "DESCENDANTS" ? "已下发下级" : "仅本站"}</span></div><p>{item.content}</p><small>{time(item.updatedAt || item.createdAt) || "已发布"}</small></div><button className="announcement-edit" onClick={() => setForm({ id: item.id, title: item.title, content: item.content, scope: item.scope, enabled: true })}><Pencil size={14} />编辑</button></article>) : <div className="empty-list"><Megaphone size={21} /><span>暂无管理员公告</span><small>发布第一条公告后，会显示在这里。</small></div>}</div></section>
  </div>;
}

function CommercialLicenseCard({ license, onActivate }) {
  if (!license) return null;
  const features = license.features || [];
  return <section className={`commercial-license-card ${license.valid ? "valid" : "invalid"}`}><div className="license-mark"><ShieldCheck size={20} /></div><div><span>{license.development ? "开发环境已解锁" : license.valid ? "商业授权有效" : "免费版授权状态"}</span><h3>{license.valid ? (license.issuedTo || "已验证授权") : "未启用商业功能"}</h3><p>{license.valid ? `${license.licenseId || ""}${license.leaseExpiresAt ? ` · 在线租约至 ${new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" }).format(new Date(license.leaseExpiresAt))}` : " · 请完成在线激活"}` : "自定义 AI 上游与代理 / 分站功能在生产环境需要有效授权。"}</p></div><div className="license-features"><small className={features.includes("CUSTOM_UPSTREAMS") ? "enabled" : ""}>自定义上游</small><small className={features.includes("SUBSITES") ? "enabled" : ""}>代理与分站</small>{!license.development && license.activationUrl && <button onClick={onActivate}>在线激活</button>}</div></section>;
}

const marketingActivityMeta = {
  REGISTER_TRIAL: { label: "注册试用", hint: "新用户注册后发放一次性赠送额度", fields: [{ key: "credit", label: "赠送额度", step: "0.01" }, { key: "expiresHours", label: "有效期（小时）", step: "1" }] },
  DAILY_CHECKIN: { label: "每日签到", hint: "每天签到领取额度，连续签到可获得加成", fields: [{ key: "minReward", label: "最低额度", step: "0.01" }, { key: "maxReward", label: "最高额度", step: "0.01" }, { key: "streakBonusPercent", label: "连续加成（%）", step: "1" }, { key: "streakCapDays", label: "加成封顶天数", step: "1" }] },
  FIRST_TOPUP: { label: "首充赠送", hint: "首次成功充值后额外发放赠送额度", fields: [{ key: "bonusCredit", label: "赠送额度", step: "0.01" }, { key: "expiresDays", label: "有效期（天）", step: "1" }, { key: "minimumOrderAmount", label: "最低充值金额", step: "0.01" }] },
  REFERRAL: { label: "邀请注册", hint: "邀请新用户注册，双方都可获得赠送额度", fields: [{ key: "inviterCredit", label: "邀请人额度", step: "0.01" }, { key: "newUserCredit", label: "新用户额度", step: "0.01" }, { key: "expiresDays", label: "有效期（天）", step: "1" }] }
};

function localDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (item) => String(item).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function MarketingActivitiesView({ site, activities, reload, notify }) {
  const [forms, setForms] = useState(() => Object.fromEntries(activities.map((activity) => [activity.type, { ...activity, config: { ...(activity.config || {}) }, startsAt: localDateTime(activity.startsAt), endsAt: localDateTime(activity.endsAt) }])));
  const [saving, setSaving] = useState("");
  const [error, setError] = useState("");
  const update = (type, patch) => setForms((current) => ({ ...current, [type]: { ...current[type], ...patch } }));
  const updateConfig = (type, key, value) => setForms((current) => ({ ...current, [type]: { ...current[type], config: { ...current[type].config, [key]: value } } }));
  const save = async (type) => {
    const form = forms[type];
    if (!form) return;
    setSaving(type); setError("");
    try {
      await request(`/api/sites/${site.id}/marketing-activities`, { method: "POST", body: JSON.stringify({ type, enabled: Boolean(form.enabled), title: form.title, description: form.description, config: Object.fromEntries(Object.entries(form.config || {}).map(([key, value]) => [key, value === "" ? 0 : Number(value)])), startsAt: form.startsAt || null, endsAt: form.endsAt || null }) });
      notify("活动配置已保存");
      await reload();
    } catch (reason) { setError(reason.message); }
    finally { setSaving(""); }
  };
  if (!activities.length) return <Loading />;
  return <div className="view-stack marketing-activities-view"><div className="view-heading"><div><span>MARKETING CENTER</span><h2>营销活动</h2><p>为当前站点配置可继承的营销模板；上级关闭后会自动覆盖下级。</p></div></div>{error && <div className="login-error">{error}</div>}<div className="marketing-activity-grid">{activities.map((activity) => { const form = forms[activity.type] || activity; const meta = marketingActivityMeta[activity.type] || { label: activity.type, hint: "", fields: [] }; return <article className={`marketing-activity-card ${form.blockedByParent ? "marketing-blocked" : ""}`} key={activity.type}><header><div><span className="marketing-kicker">{meta.label}</span><h3>{form.title || meta.label}</h3><p>{form.description || meta.hint}</p></div><button type="button" className={`large-toggle ${form.enabled ? "on" : ""}`} disabled={form.blockedByParent} onClick={() => update(activity.type, { enabled: !form.enabled })}><span><i /></span>{form.blockedByParent ? "上级已关闭" : form.enabled ? "已开启" : "已关闭"}</button></header><div className="marketing-source"><span>生效状态</span><strong>{form.effective ? "当前生效" : "未生效"}</strong><small>{form.isDefault ? "默认配置" : "当前站点配置"}</small></div><div className="marketing-activity-fields">{meta.fields.map((field) => <label key={field.key}><span>{field.label}</span><input type="number" min="0" step={field.step} value={form.config?.[field.key] ?? ""} onChange={(event) => updateConfig(activity.type, field.key, event.target.value)} /></label>)}<label><span>开始时间（可选）</span><input type="datetime-local" value={form.startsAt || ""} onChange={(event) => update(activity.type, { startsAt: event.target.value })} /></label><label><span>结束时间（可选）</span><input type="datetime-local" value={form.endsAt || ""} onChange={(event) => update(activity.type, { endsAt: event.target.value })} /></label></div><button type="button" className="primary-button marketing-save" disabled={saving === activity.type} onClick={() => save(activity.type)}><Save size={15} />{saving === activity.type ? "保存中…" : "保存活动"}</button></article>; })}</div></div>;
}

function SettingsView({ site, mutate, me, license }) {
  const [label, setLabel] = useState(site?.credit_label || "额度");
  const [rate, setRate] = useState(site?.credits_per_cny || 1);
  const [slots, setSlots] = useState(site?.agent_slots_total || 0);
  const [checkin, setCheckin] = useState({ enabled: Boolean(site?.checkin_enabled), minReward: site?.checkin_min_reward ?? 1, maxReward: site?.checkin_max_reward ?? 2, streakBonusPercent: site?.checkin_streak_bonus_percent ?? 10, streakCapDays: site?.checkin_streak_cap_days ?? 7 });
  const [trial, setTrial] = useState({ enabled: Boolean(site?.trial_enabled), credit: site?.trial_credit ?? 1, expiresHours: site?.trial_expires_hours ?? 24 });
  const [externalApi, setExternalApi] = useState(Boolean(site?.external_api_enabled));
  if (!site) return <Loading />;
  return <div className="view-stack"><div className="view-heading"><div><span>站点经济系统</span><h2>站点设置</h2><p>这些设置只影响当前站点和之后新建的数据。</p></div></div>
    <CommercialLicenseCard license={license} onActivate={() => mutate("/api/commercial-license/activate", {}, "商业授权已完成在线激活")} />
    <section className="settings-section"><div><div className="setting-icon"><Coins size={18} /></div><span><h3>积分与人民币换算</h3><p>用户充值时按此比例发放，历史余额不会被重新计算。</p></span></div><div className="setting-controls"><label><span>积分名称</span><input value={label} maxLength={12} onChange={(event) => setLabel(event.target.value)} /></label><label><span>¥1 可兑换</span><input type="number" min="1" value={rate} onChange={(event) => setRate(event.target.value)} /><b>{label}</b></label><button className="primary-button" onClick={() => mutate(`/api/sites/${site.id}/economy`, { creditLabel: label, creditsPerCny: Number(rate) }, "积分换算设置已保存")}><Save size={16} />保存</button></div></section>
    {site.node_type !== "STATION" && <section className="settings-section"><div><div className="setting-icon amber"><Layers3 size={18} /></div><span><h3>下级代理名额</h3><p>新代理默认 0 个名额，由其直接上级分配。</p></span></div><div className="setting-controls compact"><label><span>名额总数</span><input type="number" min={site.agent_slots_used} value={slots} onChange={(event) => setSlots(event.target.value)} /></label><span className="used-slots">已使用 {site.agent_slots_used} 个</span><button className="primary-button" onClick={() => mutate(`/api/sites/${site.id}/agent-slots`, { total: Number(slots) }, "代理名额已更新")}><Save size={16} />保存</button></div></section>}
    <section className="settings-section checkin-settings"><div><div className="setting-icon blue"><CalendarCheck2 size={18} /></div><span><h3>每日签到奖励</h3><p>奖励独立于充值余额，按北京时间每日 00:00 刷新，过期未使用额度不再计入余额。</p></span></div><div className="checkin-setting-body"><button className={`large-toggle ${checkin.enabled ? "on" : ""}`} onClick={() => setCheckin({ ...checkin, enabled: !checkin.enabled })}><span><i /></span>{checkin.enabled ? "已开启" : "已关闭"}</button><div className="checkin-setting-grid"><label><span>最低奖励</span><input type="number" min="0.01" step="0.01" value={checkin.minReward} onChange={(event) => setCheckin({ ...checkin, minReward: event.target.value })} /></label><label><span>最高奖励 <b>相同即固定值</b></span><input type="number" min="0.01" step="0.01" value={checkin.maxReward} onChange={(event) => setCheckin({ ...checkin, maxReward: event.target.value })} /></label><label><span>连续签到加成</span><input type="number" min="0" max="500" value={checkin.streakBonusPercent} onChange={(event) => setCheckin({ ...checkin, streakBonusPercent: event.target.value })} /><b>% / 天</b></label><label><span>加成封顶天数</span><input type="number" min="1" max="30" value={checkin.streakCapDays} onChange={(event) => setCheckin({ ...checkin, streakCapDays: event.target.value })} /></label></div><button className="primary-button" onClick={() => mutate(`/api/sites/${site.id}/check-in`, { enabled: checkin.enabled, minReward: Number(checkin.minReward), maxReward: Number(checkin.maxReward), streakBonusPercent: Number(checkin.streakBonusPercent), streakCapDays: Number(checkin.streakCapDays) }, "签到规则已保存")}><Save size={16} />保存签到规则</button></div></section>
    <section className="settings-section checkin-settings"><div><div className="setting-icon blue"><Gauge size={18} /></div><span><h3>营销试用</h3><p>新注册用户获得独立赠送额度。上级关闭后会覆盖全部下级；即使服务余额为零也允许开启。</p></span></div><div className="checkin-setting-body"><button className={`large-toggle ${trial.enabled ? "on" : ""}`} onClick={() => setTrial({ ...trial, enabled: !trial.enabled })}><span><i /></span>{trial.enabled ? "已开启" : "已关闭"}</button><div className="checkin-setting-grid"><label><span>注册赠送额度</span><input type="number" min="0" step="0.01" value={trial.credit} onChange={(event) => setTrial({ ...trial, credit: event.target.value })} /></label><label><span>赠送额度有效期</span><input type="number" min="1" max="720" value={trial.expiresHours} onChange={(event) => setTrial({ ...trial, expiresHours: event.target.value })} /><b>小时</b></label></div><button className="primary-button" onClick={() => mutate(`/api/sites/${site.id}/trial`, { enabled: trial.enabled, credit: Number(trial.credit), expiresHours: Number(trial.expiresHours) }, "营销试用规则已保存")}><Save size={16} />保存试用规则</button></div></section>
    <section className="settings-section checkin-settings"><div><div className="setting-icon"><KeyRound size={18} /></div><span><h3>外部 API 令牌</h3><p>开启后，本站用户可以创建 sk-vibeport 令牌并接入 Cursor、Cherry Studio 等外部工具。关闭后，已有令牌也会立即停止调用。</p></span></div><div className="checkin-setting-body"><button className={`large-toggle ${externalApi ? "on" : ""}`} onClick={() => setExternalApi(!externalApi)}><span><i /></span>{externalApi ? "已开启" : "已关闭"}</button><p className="setting-hint">这只控制用户侧的外部 OpenAI 兼容接口，不影响网站内部 Vibe Coding 工作台。</p><button className="primary-button" onClick={() => mutate(`/api/sites/${site.id}/external-api`, { enabled: externalApi }, "外部 API 令牌设置已保存")}><Save size={16} />保存外部 API 设置</button></div></section>
    <SecureEmailSettings site={site} mutate={mutate} />
    {me?.role !== "ADMIN" && <OAuthSettings site={site} mutate={mutate} />}
    {me?.role !== "ADMIN" && <AuthFooterSettings site={site} mutate={mutate} />}
  </div>;
}

function SecureEmailSettings({ site, mutate }) {
  const [form, setForm] = useState({ enabled: Boolean(site.email_verification_enabled), allowlist: site.email_allowlist || "", host: site.smtp_host || "", port: site.smtp_port || 587, username: site.smtp_username || "", password: "", from: site.smtp_from || "", fromName: site.smtp_from_name || "", security: site.smtp_security || "STARTTLS" });
  const [testTo, setTestTo] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const save = async () => { setSaving(true); try { await mutate(`/api/sites/${site.id}/email-settings`, { emailVerificationEnabled: form.enabled, emailAllowlist: form.allowlist, smtpHost: form.host, smtpPort: Number(form.port), smtpUsername: form.username, smtpPassword: form.password, smtpFrom: form.from, smtpFromName: form.fromName, smtpSecurity: form.security }, "邮箱验证与 SMTP 设置已保存"); } finally { setSaving(false); } };
  const test = async () => { if (!testTo.trim()) return; setTesting(true); try { await mutate(`/api/sites/${site.id}/email-test`, { to: testTo.trim() }, "测试邮件已发送"); } finally { setTesting(false); } };
  return <section className="settings-section email-settings"><div><div className="setting-icon"><Mail size={18} /></div><span><h3>注册邮箱验证与 SMTP</h3><p>仅超级管理员配置。SMTP 凭据会加密保存，普通管理员与客户均不可查看。</p></span></div><div className="email-setting-body"><button className={`large-toggle ${form.enabled ? "on" : ""}`} onClick={() => update("enabled", !form.enabled)}><span><i /></span>{form.enabled ? "已开启邮箱验证" : "未开启邮箱验证"}</button><div className="checkin-setting-grid smtp-grid"><label><span>SMTP 服务器</span><input autoComplete="off" value={form.host} placeholder={site.smtp_configured ? "已配置，留空保持不变" : "smtp.example.com"} onChange={(event) => update("host", event.target.value)} /></label><label><span>SMTP 端口</span><input autoComplete="off" type="number" min="1" max="65535" value={form.port} onChange={(event) => update("port", event.target.value)} /></label><label><span>登录邮箱</span><input autoComplete="off" value={form.username} placeholder={site.smtp_configured ? "已配置，留空保持不变" : "发件邮箱"} onChange={(event) => update("username", event.target.value)} /></label><label><span>授权码 / 密码</span><input autoComplete="new-password" type="password" value={form.password} placeholder={site.smtp_configured ? "已配置，留空保持不变" : "SMTP 授权码"} onChange={(event) => update("password", event.target.value)} /></label><label><span>发件人显示名</span><input autoComplete="off" value={form.fromName} placeholder="Vibeport" onChange={(event) => update("fromName", event.target.value)} /></label><label><span>加密方式</span><select value={form.security} onChange={(event) => update("security", event.target.value)}><option value="STARTTLS">STARTTLS（587）</option><option value="SSL">SSL / TLS（465）</option><option value="NONE">无加密（不推荐）</option></select></label><label className="full"><span>允许注册的邮箱域名（每行一个，留空代表不限制）</span><textarea autoComplete="off" rows="3" value={form.allowlist} placeholder={"例如：qq.com\n163.com"} onChange={(event) => update("allowlist", event.target.value)} /></label></div><div className="email-setting-actions"><button className="primary-button" disabled={saving} onClick={save}><Save size={16} />{saving ? "保存中" : "保存邮件设置"}</button><label><span>发送测试到</span><input autoComplete="off" type="email" value={testTo} onChange={(event) => setTestTo(event.target.value)} placeholder="test@example.com" /></label><button className="secondary-button" disabled={testing || !testTo.trim()} onClick={test}>{testing ? "发送中" : "发送测试邮件"}</button></div></div></section>;
}

function EmailSettings({ site, mutate }) {
  const [form, setForm] = useState({ enabled: Boolean(site.email_verification_enabled), allowlist: site.email_allowlist || "", host: site.smtp_host || "", port: site.smtp_port || 587, username: site.smtp_username || "", password: "", from: site.smtp_from || "", fromName: site.smtp_from_name || "", security: site.smtp_security || "STARTTLS" });
  const [testTo, setTestTo] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const save = async () => { setSaving(true); try { await mutate(`/api/sites/${site.id}/email-settings`, { emailVerificationEnabled: form.enabled, emailAllowlist: form.allowlist, smtpHost: form.host, smtpPort: Number(form.port), smtpUsername: form.username, smtpPassword: form.password, smtpFrom: form.from, smtpFromName: form.fromName, smtpSecurity: form.security }, "邮箱验证与 SMTP 设置已保存"); } finally { setSaving(false); } };
  const test = async () => { if (!testTo.trim()) return; setTesting(true); try { await mutate(`/api/sites/${site.id}/email-test`, { to: testTo.trim() }, "测试邮件已发送"); } finally { setTesting(false); } };
  return <section className="settings-section email-settings"><div><div className="setting-icon"><Mail size={18} /></div><span><h3>注册邮箱验证与 SMTP</h3><p>仅超级管理员配置。SMTP 凭据会加密保存，普通管理员与客户均不可查看。</p></span></div><div className="email-setting-body"><button className={`large-toggle ${form.enabled ? "on" : ""}`} onClick={() => update("enabled", !form.enabled)}><span><i /></span>{form.enabled ? "已开启邮箱验证" : "未开启邮箱验证"}</button><div className="checkin-setting-grid smtp-grid"><label><span>SMTP 服务器</span><input value={form.host} placeholder={site.smtp_configured ? "已配置，留空保持不变" : "smtp.example.com"} onChange={(event) => update("host", event.target.value)} /></label><label><span>SMTP 端口</span><input type="number" min="1" max="65535" value={form.port} onChange={(event) => update("port", event.target.value)} /></label><label><span>登录邮箱</span><input type="email" value={form.username} placeholder={site.smtp_configured ? "已配置，留空保持不变" : "发件邮箱"} onChange={(event) => update("username", event.target.value)} /></label><label><span>授权码 / 密码</span><input type="password" value={form.password} placeholder={site.smtp_configured ? "已配置，留空保持不变" : "SMTP 授权码"} onChange={(event) => update("password", event.target.value)} /></label><label><span>发件人显示名</span><input value={form.fromName} placeholder="Vibeport" onChange={(event) => update("fromName", event.target.value)} /></label><label><span>加密方式</span><select value={form.security} onChange={(event) => update("security", event.target.value)}><option value="STARTTLS">STARTTLS（587）</option><option value="SSL">SSL / TLS（465）</option><option value="NONE">无加密（不推荐）</option></select></label><label className="full"><span>允许注册的邮箱域名（每行一个，留空代表不限制）</span><textarea rows="3" value={form.allowlist} placeholder="例如：qq.com\n163.com" onChange={(event) => update("allowlist", event.target.value)} /></label></div><div className="email-setting-actions"><button className="primary-button" disabled={saving} onClick={save}><Save size={16} />{saving ? "保存中" : "保存邮件设置"}</button><label><span>发送测试到</span><input type="email" value={testTo} onChange={(event) => setTestTo(event.target.value)} placeholder="test@example.com" /></label><button className="secondary-button" disabled={testing || !testTo.trim()} onClick={test}>{testing ? "发送中" : "发送测试邮件"}</button></div></div></section>;
}

function AuthFooterSettings({ site, mutate }) {
  const [html, setHtml] = useState(site.auth_footer_html || "");
  const [saving, setSaving] = useState(false);
  const save = async () => { setSaving(true); try { await mutate(`/api/sites/${site.id}/auth-footer`, { html }, "登录页底部广告已保存"); } finally { setSaving(false); } };
  return <section className="settings-section auth-footer-settings"><div><div className="setting-icon"><Megaphone size={18} /></div><span><h3>登录 / 注册页底部广告</h3><p>支持安全 HTML 标签（文字、链接、加粗和换行），危险脚本与事件属性会自动过滤。</p></span></div><div className="auth-footer-body"><label><span>底部广告 HTML</span><textarea rows="5" maxLength={1200} value={html} onChange={(event) => setHtml(event.target.value)} placeholder={'例如：© 2026 Vibeport · <a href="https://example.com" target="_blank">官网</a>'} /></label><div className="auth-footer-preview"><small>登录 / 注册页预览（保存后更新）</small><div dangerouslySetInnerHTML={{ __html: site.auth_footer_html || "© 2026 Vibeport · 账户数据仅在当前站点内使用" }} /></div><button className="primary-button" disabled={saving} onClick={save}><Save size={16} />{saving ? "保存中" : "保存底部广告"}</button></div></section>;
}

function OAuthSettings({ site, mutate }) {
  const [github, setGithub] = useState({ enabled: Boolean(site.oauth_github_enabled), clientId: "", clientSecret: "" });
  const [google, setGoogle] = useState({ enabled: Boolean(site.oauth_google_enabled), clientId: "", clientSecret: "" });
  const [saving, setSaving] = useState("");
  const save = async (provider, form) => { setSaving(provider); try { await mutate(`/api/sites/${site.id}/oauth-settings`, { provider, enabled: form.enabled, clientId: form.clientId, clientSecret: form.clientSecret }, `${provider === "github" ? "GitHub" : "Google"} 登录设置已保存`); } finally { setSaving(""); } };
  const card = (provider, label, form, setForm) => <article className="oauth-setting-card" key={provider}><div><strong>{label}</strong><small>{form.enabled ? "已开启" : "未开启"}</small></div><button className={`large-toggle ${form.enabled ? "on" : ""}`} onClick={() => setForm({ ...form, enabled: !form.enabled })}><span><i /></span>{form.enabled ? "启用" : "关闭"}</button><label><span>Client ID</span><input value={form.clientId} placeholder={(provider === "github" ? site.oauth_github_enabled : site.oauth_google_enabled) ? "已配置，留空保持不变" : "填写第三方应用 Client ID"} onChange={(event) => setForm({ ...form, clientId: event.target.value })} /></label><label><span>Client Secret</span><input type="password" value={form.clientSecret} placeholder={(provider === "github" ? site.oauth_github_enabled : site.oauth_google_enabled) ? "已加密保存，留空保持不变" : "填写第三方应用 Client Secret"} onChange={(event) => setForm({ ...form, clientSecret: event.target.value })} /></label><button className="secondary-button" disabled={saving === provider} onClick={() => save(provider, form)}>{saving === provider ? "保存中" : "保存"}</button></article>;
  return <section className="settings-section oauth-settings"><div><div className="setting-icon blue"><KeyRound size={18} /></div><span><h3>GitHub / Google 登录</h3><p>配置后登录页自动展示入口。Client Secret 仅加密保存于服务端，需在对应平台把回调地址设置为本站 /api/user-auth/oauth/提供商/callback。</p></span></div><div className="oauth-setting-list">{card("github", "GitHub OAuth", github, setGithub)}{card("google", "Google OAuth", google, setGoogle)}</div></section>;
}

function CreateSiteModal({ parent, onClose, onCreate }) {
  const [form, setForm] = useState({ parentSiteId: parent?.id, nodeType: "STATION", slug: "", displayName: "", ownerName: "", ownerEmail: "" });
  const [error, setError] = useState("");
  const rootHost = parent?.hostname?.split(".").slice(parent.node_type === "ROOT_AGENT" ? 0 : 1).join(".") || "agent.example.com";
  return <div className="modal-backdrop"><form className="admin-modal" onSubmit={async (event) => { event.preventDefault(); setError(""); try { await onCreate(form); } catch (reason) { setError(reason.message); } }}><header><div><span>自动开站</span><h2>创建下级节点</h2></div><IconButton label="关闭" onClick={onClose}><X size={18} /></IconButton></header><div className="modal-body"><div className="type-selector"><button type="button" className={form.nodeType === "STATION" ? "active" : ""} onClick={() => setForm({ ...form, nodeType: "STATION" })}><Building2 size={18} /><span><strong>普通分站</strong><small>销售给终端客户</small></span></button><button type="button" className={form.nodeType === "AGENT" ? "active" : ""} onClick={() => setForm({ ...form, nodeType: "AGENT" })}><Network size={18} /><span><strong>代理节点</strong><small>可继续发展分站</small></span></button></div><label><span>站点名称</span><input required value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} placeholder="例如：星海创作站" /></label><label><span>域名前缀</span><div className="domain-input"><input required pattern="[a-z0-9][a-z0-9-]{0,30}[a-z0-9]|[a-z0-9]" value={form.slug} onChange={(event) => setForm({ ...form, slug: event.target.value.toLowerCase() })} placeholder="xinghai" /><b>.{rootHost}</b></div></label><div className="form-grid"><label><span>负责人</span><input required value={form.ownerName} onChange={(event) => setForm({ ...form, ownerName: event.target.value })} placeholder="站长姓名" /></label><label><span>登录邮箱</span><input required type="email" value={form.ownerEmail} onChange={(event) => setForm({ ...form, ownerEmail: event.target.value })} placeholder="owner@example.com" /></label></div>{form.nodeType === "AGENT" && <div className="modal-warning"><ShieldCheck size={16} />创建代理将消耗上级 1 个代理名额，新代理自身名额默认为 0。</div>}{error && <div className="login-error">{error}</div>}</div><footer><button type="button" className="secondary-button" onClick={onClose}>取消</button><button className="primary-button"><Plus size={16} />确认创建</button></footer></form></div>;
}

function Loading() { return <div className="content-loading"><LoaderCircle size={24} className="spin" /><span>正在读取数据</span></div>; }
