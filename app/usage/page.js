"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, ArrowLeft, BarChart3, CalendarDays, Database, LoaderCircle, RefreshCw, ShieldCheck, WalletCards } from "lucide-react";

async function request(path) {
  const response = await fetch(path, { credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "请求失败");
    error.status = response.status;
    throw error;
  }
  return data;
}

function number(value) { return Number(value || 0).toLocaleString("zh-CN"); }
function money(value) { return `¥${Number(value || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
function dateTime(value) { return value ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", hour12: false }).format(new Date(value)) : "-"; }

export default function UsagePage() {
  const router = useRouter();
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setUsage(await request("/api/account/usage")); }
    catch (reason) { setError(reason.status === 401 ? "请先登录后查看调用记录" : reason.message); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const maxDailyTokens = useMemo(() => Math.max(1, ...(usage?.daily || []).map((item) => Number(item.tokens || 0))), [usage]);
  const totalSpend = Number(usage?.models?.reduce((sum, item) => sum + Number(item.spendCents || 0), 0) || 0);

  return <main className="usage-page">
    <header className="usage-header">
      <button className="usage-back" onClick={() => router.push("/")}><ArrowLeft size={16} />返回工作台</button>
      <div><span className="usage-overline">Usage observability</span><h1>调用日志</h1><p>只展示当前账户的模型调用与消费明细。</p></div>
      <button className="usage-refresh" disabled={loading} onClick={load}>{loading ? <LoaderCircle size={15} /> : <RefreshCw size={15} />}刷新数据</button>
    </header>

    {error ? <section className="usage-state"><ShieldCheck size={25} /><h2>{error}</h2><p>登录后可以查看自己的模型调用、Token 消耗和扣费记录。</p><button onClick={() => router.push("/login")}>前往登录</button></section> : loading && !usage ? <section className="usage-state"><LoaderCircle size={25} /><h2>正在读取调用记录</h2></section> : <>
      <section className="usage-summary-grid">
        <article><span className="usage-icon purple"><Activity size={18} /></span><small>近 {usage?.periodDays || 30} 天调用</small><strong>{number(usage?.totals?.calls)}</strong><em>仅统计当前账户</em></article>
        <article><span className="usage-icon blue"><Database size={18} /></span><small>Token 消耗</small><strong>{number(usage?.totals?.tokens)}</strong><em>输入 {number(usage?.totals?.inputTokens)} · 输出 {number(usage?.totals?.outputTokens)}</em></article>
        <article><span className="usage-icon amber"><WalletCards size={18} /></span><small>累计消费</small><strong>{money(usage?.totals?.spend)}</strong><em>按每次实际结算金额计算</em></article>
      </section>

      <section className="usage-analysis-grid">
        <article className="usage-panel usage-trend-panel"><header><div><span className="usage-panel-kicker">30-day activity</span><h2>每日 Token 趋势</h2></div><CalendarDays size={18} /></header>{usage?.daily?.length ? <div className="usage-chart" aria-label="每日 Token 使用趋势">{usage.daily.map((item) => <div key={item.date} title={`${item.date}：${number(item.tokens)} Tokens，${money(item.spend)}`}><i style={{ height: `${Math.max(4, Number(item.tokens) / maxDailyTokens * 100)}%` }} /><small>{item.date.slice(5)}</small></div>)}</div> : <Empty text="近 30 天还没有调用数据" />}</article>
        <article className="usage-panel usage-model-panel"><header><div><span className="usage-panel-kicker">model split</span><h2>模型消费分布</h2></div><BarChart3 size={18} /></header>{usage?.models?.length ? <div className="usage-model-list">{usage.models.map((model) => { const ratio = totalSpend ? Number(model.spendCents) / totalSpend * 100 : 0; return <article key={model.modelId}><div><strong>{model.modelName}</strong><small>{number(model.calls)} 次 · {number(Number(model.inputTokens) + Number(model.outputTokens))} Tokens</small></div><div><span><i style={{ width: `${Math.max(2, ratio)}%` }} /></span><b>{money(model.spend)}</b></div></article>; })}</div> : <Empty text="模型消费分布将在首次调用后出现" />}</article>
      </section>

      <section className="usage-records"><header><div><span className="usage-panel-kicker">request history</span><h2>调用明细</h2><p>最近 200 条记录；模型的上游渠道不会向用户暴露。</p></div><span>{number(usage?.records?.length)} 条</span></header>{usage?.records?.length ? <div className="usage-table"><div className="usage-table-row usage-table-head"><span>调用时间</span><span>模型</span><span>输入 Token</span><span>输出 Token</span><span>扣费</span></div>{usage.records.map((record) => <div className="usage-table-row" key={record.id}><span>{dateTime(record.createdAt)}</span><span><strong>{record.modelName}</strong><small>{record.modelId}</small></span><span>{number(record.inputTokens)}</span><span>{number(record.outputTokens)}</span><span className="usage-charge">{money(record.charge)}</span></div>)}</div> : <Empty text="还没有调用记录。使用工作台生成内容或用 API 令牌调用模型后，记录会显示在这里。" />}</section>
    </>}
  </main>;
}

function Empty({ text }) { return <div className="usage-empty"><Activity size={20} /><span>{text}</span></div>; }
