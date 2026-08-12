"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Eye, EyeOff, KeyRound, LoaderCircle, ShieldCheck } from "lucide-react";

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options, headers: options.body ? { "Content-Type": "application/json" } : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    const token = new URLSearchParams(window.location.search).get("token") || "";
    if (password !== confirm) return setError("两次输入的新密码不一致");
    setBusy(true); setError("");
    try { await api("/api/user-auth/reset-password", { method: "POST", body: JSON.stringify({ token, newPassword: password }) }); setSuccess(true); window.setTimeout(() => router.replace("/account"), 900); }
    catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  };
  return <main className="portal-loading verify-email-page"><form className="verify-email-card reset-password-card" onSubmit={submit}><span className="verify-email-icon"><KeyRound size={24} /></span><ShieldCheck size={16} /><strong>{success ? "密码已重置" : "设置新密码"}</strong><p>{success ? "正在安全登录并进入账户…" : "新密码需为 10 至 128 位；保存后原有登录会话会全部退出。"}</p>{!success && <><label><span>新密码</span><div><input required minLength={10} maxLength={128} type={show ? "text" : "password"} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /><button type="button" onClick={() => setShow(!show)}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</button></div></label><label><span>确认新密码</span><input required minLength={10} maxLength={128} type={show ? "text" : "password"} autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} /></label>{error && <em>{error}</em>}<button disabled={busy}>{busy ? <LoaderCircle className="portal-spin" size={15} /> : <Check size={15} />}保存新密码</button></>}</form></main>;
}
