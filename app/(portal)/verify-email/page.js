"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, LoaderCircle, ShieldCheck, X } from "lucide-react";

async function verify(token) {
  const response = await fetch(`/api/user-auth/verify?token=${encodeURIComponent(token)}`, { credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "邮箱验证失败");
  return data;
}

export default function VerifyEmailPage() {
  const router = useRouter();
  const [state, setState] = useState({ status: "loading", message: "正在验证邮箱…" });
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) { window.setTimeout(() => setState({ status: "error", message: "验证链接无效" }), 0); return undefined; }
    verify(token).then(() => setState({ status: "success", message: "邮箱验证成功，正在进入账户…" })).catch((error) => setState({ status: "error", message: error.message }));
    return undefined;
  }, []);
  useEffect(() => {
    if (state.status === "success") { const timer = window.setTimeout(() => router.replace("/account"), 1200); return () => window.clearTimeout(timer); }
    return undefined;
  }, [router, state.status]);
  return <main className="portal-loading verify-email-page"><div className={`verify-email-card ${state.status}`}><span className="verify-email-icon">{state.status === "loading" ? <LoaderCircle className="portal-spin" size={25} /> : state.status === "success" ? <Check size={25} /> : <X size={25} />}</span><ShieldCheck size={16} /><strong>{state.status === "success" ? "验证完成" : state.status === "error" ? "验证失败" : "邮箱验证"}</strong><p>{state.message}</p>{state.status === "error" && <button onClick={() => router.replace("/login")}>返回登录</button>}</div></main>;
}
