"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, ChevronDown, Code2, Copy, KeyRound, LoaderCircle, Moon, Plus, RefreshCw, ShieldCheck, Sun, TerminalSquare, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import "./tokens.css";

async function request(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options, headers: options.body ? { "Content-Type": "application/json" } : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.error || "请求失败"); error.status = response.status; throw error; }
  return data;
}

function CopyButton({ value, label, onCopied }) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); onCopied(`${label}已复制`); }
    catch { onCopied("浏览器拒绝复制，请手动选择文本复制"); }
  };
  return <button type="button" className="connection-copy" onClick={copy} disabled={!value}><Copy size={13} />复制</button>;
}

const integrations = {
  openai: { label: "OpenAI 兼容", hint: "用于任何支持 OpenAI Compatible 的客户端", steps: ["Base URL 填入下方地址", "API Key 填入刚创建的 sk-vibeport- 令牌", "模型名称选择本站已上架模型"] },
  cursor: { label: "Cursor", hint: "在 Settings → Models 中配置", steps: ["新增 OpenAI Compatible 提供商", "粘贴 Base URL 与 API Key", "启用或选择本站返回的模型"] },
  cherry: { label: "Cherry Studio", hint: "在设置 → 模型服务中配置", steps: ["新增 OpenAI 兼容服务", "填入 API 地址与 API Key", "获取模型列表后选择需要的模型"] }
};

export default function TokensPage() {
  const router = useRouter();
  const [dark, setDark] = useState(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem("vibeport-theme") !== "light"; } catch { return true; }
  });
  const [tokens, setTokens] = useState([]);
  const [models, setModels] = useState([]);
  const [secret, setSecret] = useState("");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [activeGuide, setActiveGuide] = useState("openai");
  const [loading, setLoading] = useState(true);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [featureEnabled, setFeatureEnabled] = useState(true);

  useEffect(() => {
    try { window.localStorage.setItem("vibeport-theme", dark ? "dark" : "light"); } catch { /* optional preference */ }
  }, [dark]);

  useEffect(() => {
    let cancelled = false;
    request("/api/public/site").then((result) => { if (!cancelled) setFeatureEnabled(result.site?.externalApiEnabled !== false); }).catch(() => null);
    request("/api/account/api-tokens").then((result) => { if (!cancelled) setTokens(result.tokens || []); }).catch((reason) => { if (!cancelled) { if (reason.status === 403) setFeatureEnabled(false); setNotice(reason.status === 401 ? "请先登录后管理 API 令牌" : reason.message); } }).finally(() => { if (!cancelled) setLoading(false); });
    request("/api/workspace/models").then((result) => { if (!cancelled) setModels(result.models || []); }).catch(() => { if (!cancelled) setModels([]); }).finally(() => { if (!cancelled) setModelsLoading(false); });
    const timer = window.setTimeout(() => { if (!cancelled) setBaseUrl(`${window.location.origin}/v1`); }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, []);

  const modelName = models[0]?.id || "";
  const activeIntegration = integrations[activeGuide];
  const curlExample = useMemo(() => `curl ${baseUrl || "https://your-domain.example/v1"}/chat/completions \\\n  -H "Authorization: Bearer <YOUR_API_KEY>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${modelName || "<MODEL_NAME>"}","messages":[{"role":"user","content":"你好"}]}'`, [baseUrl, modelName]);

  const create = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const result = await request("/api/account/api-tokens", { method: "POST", body: JSON.stringify({ name: name || "默认令牌" }) });
      setTokens((current) => [result.token, ...current]);
      setSecret(result.secret);
      setName("");
      setNotice("完整令牌只显示这一次，请立即复制保存");
    } catch (reason) { setNotice(reason.message); }
    finally { setSaving(false); }
  };

  const revoke = async (token) => {
    if (token.revokedAt || !window.confirm(`确定撤销“${token.name}”？撤销后外部请求会立即失效。`)) return;
    try {
      const result = await request(`/api/account/api-tokens/${token.id}/revoke`, { method: "POST", body: "{}" });
      setTokens((current) => current.map((item) => item.id === result.token.id ? result.token : item));
      setNotice("令牌已撤销");
    } catch (reason) { setNotice(reason.message); }
  };

  if (!featureEnabled) return <main className={`tokens-page ${dark ? "is-dark" : ""}`}><header className="tokens-header"><button className="tokens-back" onClick={() => router.push("/")}><ArrowLeft size={16} />返回工作台</button><div><span className="overline">Developer Access</span><h1>API 令牌</h1></div><div className="tokens-header-actions"><button className="tokens-theme-button" type="button" onClick={() => setDark((value) => !value)} aria-label={dark ? "切换浅色模式" : "切换深色模式"} title={dark ? "浅色模式" : "深色模式"}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button><span className="tokens-header-mark"><KeyRound size={20} /></span></div></header><section className="tokens-content"><div className="token-disabled"><ShieldCheck size={30} /><strong>外部 API 令牌暂未开启</strong><p>当前站点管理员已关闭外部工具接入。网站内部的 Vibe Coding 工作台不受影响。</p><button type="button" onClick={() => router.push("/")}><ArrowLeft size={14} />返回工作台</button></div></section></main>;

  return <main className={`tokens-page ${dark ? "is-dark" : ""}`}><header className="tokens-header"><button className="tokens-back" onClick={() => router.push("/")}><ArrowLeft size={16} />返回工作台</button><div><span className="overline">Developer Access</span><h1>API 令牌</h1></div><div className="tokens-header-actions"><button className="tokens-theme-button" type="button" onClick={() => setDark((value) => !value)} aria-label={dark ? "切换浅色模式" : "切换深色模式"} title={dark ? "浅色模式" : "深色模式"}>{dark ? <Sun size={16} /> : <Moon size={16} />}</button><span className="tokens-header-mark"><KeyRound size={20} /></span></div></header><section className="tokens-content"><div className="tokens-intro"><ShieldCheck size={20} /><div><strong>使用本站已上架模型</strong><p>通过 OpenAI 兼容地址调用：<code>/v1/chat/completions</code>。令牌只显示前缀，完整密钥只在创建时返回一次。</p></div></div><form className="token-create" onSubmit={create}><input value={name} maxLength={60} onChange={(event) => setName(event.target.value)} placeholder="令牌名称，例如：我的 Cursor" /><button disabled={saving}>{saving ? <LoaderCircle size={15} /> : <Plus size={15} />}创建令牌</button></form>{secret && <div className="token-secret"><div><small>新令牌 · 只显示一次</small><code>{secret}</code></div><CopyButton value={secret} label="新令牌" onCopied={setNotice} /></div>}{notice && <p className="token-notice">{notice}</p>}<ConnectionGuide baseUrl={baseUrl} models={models} modelsLoading={modelsLoading} activeGuide={activeGuide} setActiveGuide={setActiveGuide} integration={activeIntegration} curlExample={curlExample} onCopied={setNotice} /><div className="token-list">{loading ? <div className="token-empty"><LoaderCircle size={18} />正在读取令牌</div> : tokens.length ? tokens.map((token) => <article className={token.revokedAt ? "revoked" : ""} key={token.id}><span className="token-icon"><KeyRound size={15} /></span><div><strong>{token.name}</strong><code>{token.prefix}</code><small>创建于 {new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(token.createdAt))}{token.lastUsedAt ? ` · 最后使用 ${new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(token.lastUsedAt))}` : ""}</small></div><em>{token.revokedAt ? "已撤销" : "有效"}</em><button title="撤销令牌" aria-label={`撤销${token.name}`} disabled={Boolean(token.revokedAt)} onClick={() => revoke(token)}><Trash2 size={15} /></button></article>) : <div className="token-empty"><KeyRound size={20} />还没有 API 令牌</div>}</div><div className="token-security"><Check size={15} />令牌使用 SHA-256 哈希保存，服务端不会存储可还原的明文。</div></section></main>;
}

function ConnectionGuide({ baseUrl, models, modelsLoading, activeGuide, setActiveGuide, integration, curlExample, onCopied }) {
  return <section className="connection-guide"><header><div><span className="connection-kicker">Quick connect</span><h2>快速接入</h2><p>将本站作为 OpenAI 兼容接口接入你的常用工具。</p></div><TerminalSquare size={19} /></header><div className="connection-tabs">{Object.entries(integrations).map(([id, item]) => <button type="button" key={id} className={activeGuide === id ? "active" : ""} onClick={() => setActiveGuide(id)}>{item.label}</button>)}</div><div className="connection-config"><div className="connection-value"><span>Base URL</span><code>{baseUrl || "正在识别当前站点地址…"}</code><CopyButton value={baseUrl} label="Base URL" onCopied={onCopied} /></div><div className="connection-value"><span>API Key</span><code>{"创建令牌后填入 sk-vibeport-…"}</code></div><div className="connection-value"><span>推荐模型</span><code>{modelsLoading ? "正在读取可用模型…" : models[0]?.id || "暂无可用模型，请联系站长上架"}</code><CopyButton value={models[0]?.id || ""} label="模型名称" onCopied={onCopied} /></div></div><div className="connection-how"><div><strong>{integration.label}</strong><small>{integration.hint}</small></div><ol>{integration.steps.map((step) => <li key={step}>{step}</li>)}</ol></div>{activeGuide === "openai" && <div className="connection-curl"><div><span>最小调用示例</span><CopyButton value={curlExample} label="cURL 示例" onCopied={onCopied} /></div><pre>{curlExample}</pre></div>}<p className="connection-security"><ShieldCheck size={14} />完整 API Key 只在新建时返回一次，已存在令牌不可找回；请保存在密码管理器中。</p></section>;
}
