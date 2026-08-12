"use client";
/* eslint-disable @next/next/no-location-assign-relative-destination -- OAuth 必须进行浏览器级跳转。 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight, Check, Code2, Eye, EyeOff, FileCode2, Github, KeyRound, LoaderCircle, LockKeyhole,
  Mail, Moon, ShieldCheck, Sparkles, Sun, Terminal, UserRound, Zap
} from "lucide-react";
import "../apple-auth.css";

async function api(path, options = {}) {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      signal: controller.signal,
      headers: options.body ? { "Content-Type": "application/json" } : undefined
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "请求失败");
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("连接服务超时，请稍后重试");
    throw error;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export default function UserLoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState("login");
  const [site, setSite] = useState(null);
  const [form, setForm] = useState({ displayName: "", email: "", password: "" });
  const [referralCode, setReferralCode] = useState(() => typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("ref") || "");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("oauth_error") || "");
  const [verificationEmail, setVerificationEmail] = useState("");
  const [forgotPassword, setForgotPassword] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);
  const [dark, setDark] = useState(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem("vibeport-theme") !== "light"; } catch { return true; }
  });

  useEffect(() => {
    Promise.all([
      api("/api/public/site"),
      api("/api/account/summary").catch(() => null)
    ]).then(([siteResult, accountResult]) => {
      setSite(siteResult.site);
      if (accountResult?.account) router.replace("/account");
    }).catch((reason) => setError(reason.message));
  }, [router]);

  useEffect(() => {
    try { window.localStorage.setItem("vibeport-theme", dark ? "dark" : "light"); } catch { /* optional preference */ }
  }, [dark]);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await api(`/api/user-auth/${mode}`, {
        method: "POST",
        body: JSON.stringify({ ...form, siteId: site?.id, referralCode: mode === "register" ? referralCode.trim() || undefined : undefined })
      });
      if (result.requiresVerification) {
        setVerificationEmail(result.email || form.email);
        return;
      }
      router.push("/account");
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  };
  const oauthStart = (provider) => {
    if (!site?.oauthProviders?.[provider]) return;
    window.location.assign(`/api/user-auth/oauth/${provider}/start?siteId=${encodeURIComponent(site.id)}`);
  };
  const requestReset = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try { await api("/api/user-auth/request-password-reset", { method: "POST", body: JSON.stringify({ email: form.email, siteId: site?.id }) }); setResetRequested(true); }
    catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  };

  return <main className={`user-auth-shell auth-apple-shell ${dark ? "auth-dark" : ""}`}>
    <section className="auth-context">
      <div className="portal-brand"><span><Zap size={18} fill="currentColor" /></span><strong>Vibeport</strong></div>
      <div className="auth-context-main">
        <span className="context-kicker"><Sparkles size={14} /> AI 创作工作台</span>
        <h1>{site?.displayName || "正在连接站点"}</h1>
        <p>{site?.hostname || "安全读取站点信息中"}</p>
        <div className="context-status"><i /><span>服务正常</span><b>独立账户空间</b></div>
        <div className="auth-workbench-preview" aria-label="VibePort 工作区预览">
          <div className="auth-preview-bar"><span className="auth-preview-lights"><i /><i /><i /></span><span><i className="auth-live-dot" /> studio.vibeport.local</span><small>预览运行中</small></div>
          <div className="auth-preview-body"><aside><strong><span>V</span> 新项目</strong><p><FileCode2 size={12} /> index.html</p><p><FileCode2 size={12} /> styles.css</p><p><Terminal size={12} /> terminal</p></aside><div className="auth-preview-code"><header><span><Code2 size={12} /> index.html</span><small>main</small></header><pre><code><b>const</b> site = <em>await</em> vibe({"\n  "}prompt: <span>&quot;Make room for ideas&quot;</span>{"\n"}{"});"}{"\n"}site.<strong>publish</strong>();</code></pre><footer><span><i /> 0 errors</span><span>UTF-8</span></footer></div></div>
        </div>
      </div>
      <footer>{site?.authFooterHtml ? <span dangerouslySetInnerHTML={{ __html: site.authFooterHtml }} /> : <><ShieldCheck size={15} /> 账户数据仅在当前站点内使用</>}</footer>
    </section>

    <section className="auth-form-side">
      <div className="auth-form-toolbar"><span>VibePort account</span><button type="button" onClick={() => setDark((value) => !value)} aria-label={dark ? "切换浅色模式" : "切换深色模式"} title={dark ? "浅色模式" : "深色模式"}>{dark ? <Sun size={15} /> : <Moon size={15} />}</button></div>
      <form className="user-auth-form" onSubmit={forgotPassword ? requestReset : submit}>
        <div className="auth-title"><span><LockKeyhole size={15} /></span><div><h2>{forgotPassword ? "找回密码" : mode === "login" ? "欢迎回来" : "创建账户"}</h2><p>{site?.displayName || "Vibeport"}</p></div></div>
        {!forgotPassword && <div className="auth-segmented"><button type="button" className={mode === "login" ? "active" : ""} onClick={() => { setMode("login"); setError(""); setVerificationEmail(""); }}>登录</button><button type="button" className={mode === "register" ? "active" : ""} onClick={() => { setMode("register"); setError(""); setVerificationEmail(""); }}>注册</button></div>}
        {!forgotPassword && (site?.oauthProviders?.github || site?.oauthProviders?.google) && <div className="oauth-entry"><span>或使用第三方账户继续</span><div>{site.oauthProviders.github && <button type="button" onClick={() => oauthStart("github")}><Github size={16} />GitHub</button>}{site.oauthProviders.google && <button type="button" onClick={() => oauthStart("google")}><b>G</b>Google</button>}</div></div>}
        {forgotPassword ? <>{resetRequested ? <div className="auth-verification"><ShieldCheck size={17} /><strong>如邮箱已注册，重置链接已发送</strong><p>请检查邮箱并在 30 分钟内完成密码重置。</p></div> : <><p className="auth-helper">输入登录邮箱，我们会发送一次性密码重置链接。</p><label><span>邮箱</span><div className="auth-input"><Mail size={16} /><input required type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="name@example.com" /></div></label>{error && <div className="auth-error">{error}</div>}<button className="auth-submit" disabled={busy || !site}>{busy ? <LoaderCircle size={17} className="portal-spin" /> : <Mail size={17} />}<span>发送重置邮件</span><ArrowRight size={16} /></button></>}<button type="button" className="auth-back-link" onClick={() => { setForgotPassword(false); setResetRequested(false); setError(""); }}>返回登录</button></> : <>
        {verificationEmail ? <div className="auth-verification"><ShieldCheck size={17} /><strong>验证邮件已发送</strong><p>请前往 {verificationEmail} 打开验证链接后再登录。</p><button type="button" onClick={() => api("/api/user-auth/resend-verification", { method: "POST", body: JSON.stringify({ email: verificationEmail, siteId: site?.id }) }).then(() => setError("验证邮件已重新发送")).catch((reason) => setError(reason.message))}>重新发送</button></div> : <>
        {mode === "register" && <label><span>昵称</span><div className="auth-input"><UserRound size={16} /><input required minLength={2} maxLength={30} value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} placeholder="你的称呼" /></div></label>}
        {mode === "register" && <label><span>邀请码（可选）</span><div className="auth-input"><Sparkles size={16} /><input maxLength={24} value={referralCode} onChange={(event) => setReferralCode(event.target.value.toUpperCase())} placeholder="输入邀请人的邀请码" /></div></label>}
        <label><span>邮箱</span><div className="auth-input"><Mail size={16} /><input required type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="name@example.com" /></div></label>
        <label><span>密码</span><div className="auth-input"><KeyRound size={16} /><input required minLength={10} maxLength={128} type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder={mode === "register" ? "至少 10 位" : "输入密码"} /><button type="button" aria-label={showPassword ? "隐藏密码" : "显示密码"} title={showPassword ? "隐藏密码" : "显示密码"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></label>
        {error && <div className="auth-error">{error}</div>}
        <button className="auth-submit" disabled={busy || !site}>{busy ? <LoaderCircle size={17} className="portal-spin" /> : mode === "login" ? <KeyRound size={17} /> : <Check size={17} />}<span>{mode === "login" ? "登录工作台" : "注册并进入"}</span><ArrowRight size={16} /></button>
        {mode === "login" && site?.passwordResetEnabled && <button type="button" className="auth-forgot-link" onClick={() => { setForgotPassword(true); setError(""); }}>忘记密码？</button>}
        </>}</>}
      </form>
    </section>
  </main>;
}
