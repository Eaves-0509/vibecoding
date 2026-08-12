"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity, ChevronDown, CheckCircle2, CircleUserRound, Gauge, Globe2, Heart,
  Menu, MessageSquare, Moon, MoreVertical, Paperclip, Settings, Sparkles, Sun,
  Terminal, Users, WalletCards, WandSparkles, X, Zap
} from "lucide-react";
import "./home.css";

const examples = ["一个克制的产品发布页", "我的个人作品集", "一个实时协作的看板"];

const iconMap = {
  bolt: Zap,
  light_mode: Sun,
  dark_mode: Moon,
  settings: Settings,
  account_circle: CircleUserRound,
  expand_more: ChevronDown,
  attach_file: Paperclip,
  auto_awesome: Sparkles,
  check_circle: CheckCircle2,
  language: Globe2,
  close: X,
  menu: Menu,
  chat_bubble: MessageSquare,
  auto_fix: WandSparkles,
  terminal: Terminal,
  speed: Gauge,
  payments: WalletCards,
  group: Users,
  favorite: Heart,
  more_vert: MoreVertical,
  activity: Activity
};

function Icon({ children, className = "" }) {
  const Component = iconMap[children];
  if (!Component) return <span className={`material-symbols-outlined ${className}`}>{children}</span>;
  return <Component aria-hidden="true" className={`material-symbols-outlined stitch-icon-svg ${className}`} />;
}

function Brand({ compact = false }) {
  return <span className={`stitch-brand ${compact ? "compact" : ""}`}><span className="stitch-brand-mark"><Icon>bolt</Icon></span><strong>VibePort</strong></span>;
}

export default function HomeLanding() {
  const router = useRouter();
  const [dark, setDark] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem("vibeport-theme") !== "light";
    } catch {
      return false;
    }
  });
  const [prompt, setPrompt] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    try { window.localStorage.setItem("vibeport-theme", dark ? "dark" : "light"); } catch { /* optional preference */ }
  }, [dark]);

  const openLogin = () => {
    if (prompt.trim()) window.sessionStorage.setItem("vibeport-home-prompt", prompt.trim());
    router.push("/login");
  };

  return <main className={`stitch-home ${dark ? "is-dark" : ""}`}>
    <nav className="stitch-home-nav" aria-label="主导航">
      <a href="/home" aria-label="VibePort 首页"><Brand /></a>
      <div className={`stitch-home-links ${menuOpen ? "is-open" : ""}`}>
        <a href="/home">主页</a><Link href="/">控制台</Link><a href="/gallery">作品广场</a><a href="#docs">文档</a><a href="#about">关于</a>
      </div>
      <div className="stitch-home-actions">
        <button type="button" className="stitch-icon-button" aria-label={dark ? "切换浅色模式" : "切换深色模式"} title={dark ? "切换浅色模式" : "切换深色模式"} onClick={() => setDark((value) => !value)}><Icon>{dark ? "light_mode" : "dark_mode"}</Icon></button>
        <button type="button" className="stitch-icon-button" aria-label="设置" title="设置" onClick={() => router.push("/account")}><Icon>settings</Icon></button>
        <button type="button" className="stitch-icon-button" aria-label="账户" title="账户" onClick={() => router.push("/account")}><Icon>account_circle</Icon></button>
        <button type="button" className="stitch-dark-pill" onClick={openLogin}>开始部署</button>
        <button type="button" className="stitch-menu-button" aria-label={menuOpen ? "关闭菜单" : "打开菜单"} onClick={() => setMenuOpen((value) => !value)}><Icon>{menuOpen ? "close" : "menu"}</Icon></button>
      </div>
    </nav>

    <div className="stitch-home-main">
      <section className="stitch-hero" aria-labelledby="home-title">
        <div className="stitch-ambient stitch-ambient-left" /><div className="stitch-ambient stitch-ambient-right" />
        <div className="stitch-hero-copy"><h1 id="home-title">构建未来界面的<br />最佳方式</h1><p>无需编码，仅通过自然语言和参考资料，即可快速生成高质量、结构化的前端代码。释放创造力，加速设计到生产的转化。</p>
          <form className="stitch-composer" onSubmit={(event) => { event.preventDefault(); openLogin(); }}>
            <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="描述您想要设计的界面组件，或者粘贴参考链接..." aria-label="描述您想要设计的界面组件" />
            <div className="stitch-composer-tools"><button type="button" className="stitch-model-chip"><span>GPT 5.6-sol</span><Icon>expand_more</Icon></button><div><button type="button" className="stitch-upload-button" aria-label="上传参考" title="上传参考"><Icon>attach_file</Icon></button><button type="submit" className="stitch-mint-button">生成设计 <Icon>auto_awesome</Icon></button></div></div>
          </form>
          <div className="stitch-proof-row"><span><Icon>check_circle</Icon>Tailwind CSS 支持</span><span><Icon>check_circle</Icon>响应式设计</span><span><Icon>check_circle</Icon>生产级代码</span></div>
        </div>
      </section>

      <section className="stitch-showcase" aria-label="工作区预览"><div className="stitch-showcase-frame"><div className="stitch-floating-window"><div className="stitch-window-bar"><i /><i /><i /></div><div className="stitch-window-body"><div className="stitch-window-skeleton"><div className="stitch-skeleton-title" /><div className="stitch-skeleton-card" /><div className="stitch-skeleton-card short" /></div><div className="stitch-window-code"><div className="stitch-code-heading"><b /><span>Preview.js</span></div><pre>{`// Advanced UI Component\nimport React, { useState, useEffect } from 'react';\n\nexport const DashboardHero = ({ user, stats }) => {\n  const [loading, setLoading] = useState(true);\n  const [data, setData] = useState(null);\n\n  useEffect(() => {\n    const timer = setTimeout(() => {\n      setData(stats);\n      setLoading(false);\n    }, 1200);\n    return () => clearTimeout(timer);\n  }, [stats]);\n\n  return <div className="flex flex-col gap-6">\n    <header><h1>Welcome, {user.name}</h1></header>\n  </div>;\n};`}</pre></div></div></div></div></section>

      <section className="stitch-section stitch-workflow" id="workflow"><div className="stitch-section-heading"><h2>流线型工作流</h2><p>从概念到代码，从未如此顺畅。</p></div><div className="stitch-step-grid"><Step icon="chat_bubble" index="01 / 描述" title="自然语言输入">简单描述您的需求，VibePort 会理解您的意图并转化为结构化的页面组件。</Step><Step icon="auto_fix" index="02 / 生成" title="智能迭代渲染">AI 即时生成多个设计变体供您选择，实时预览，像素级控制细节。</Step><Step icon="terminal" index="03 / 导出" title="一键复制可用代码">获得干净、语义化且已适配 Tailwind 的 HTML 代码，直接整合入您的项目中。</Step></div></section>
      <section className="stitch-section stitch-capabilities" id="about"><div className="stitch-capability-intro"><span>核心功能</span><h2>为开发者打造 · 为规模而设计</h2><p>从初创项目到企业级应用，VibePort 提供了一套完整的工具链，确保您的设计不仅美观，而且具备生产环境所需的健壮性。</p></div><div className="stitch-capability-grid"><Capability icon="speed" title="高性能">支持高并发和自动负载均衡</Capability><Capability icon="payments" title="透明计费">按量付费，实时监控使用情况</Capability><Capability icon="group" title="团队协作">多用户管理，灵活分配权限</Capability><Capability icon="favorite" title="开源项目">社区驱动，可自托管，易于扩展</Capability></div></section>
    </div>

    <footer className="stitch-home-footer" id="docs"><div className="stitch-footer-top"><Brand compact /><nav><a href="#">隐私政策</a><a href="#">服务条款</a><a href="/tokens">API 文档</a><a href="#">联系我们</a></nav></div><div className="stitch-footer-bottom"><span>© 2024 VibePort. 为精准而生。</span><span><Icon>language</Icon>简体中文</span></div></footer>
  </main>;
}

function Step({ icon, index, title, children }) {
  return <article className="stitch-step"><div className="stitch-step-icon"><Icon>{icon}</Icon></div><span>{index}</span><h3>{title}</h3><p>{children}</p></article>;
}

function Capability({ icon, title, children }) {
  return <article className="stitch-capability"><div className="stitch-capability-icon"><Icon>{icon}</Icon></div><h3>{title}</h3><p>{children}</p></article>;
}
