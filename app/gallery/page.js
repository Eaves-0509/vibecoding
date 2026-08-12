"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Copy, FileCode2, Globe2, LoaderCircle, RefreshCw, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";

async function request(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options, headers: options.body ? { "Content-Type": "application/json" } : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "请求失败");
    error.status = response.status;
    throw error;
  }
  return data;
}

export default function GalleryPage() {
  const router = useRouter();
  const [projects, setProjects] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const result = await request("/api/gallery");
      setProjects(result.projects || []);
      setError("");
    } catch (reason) { setError(reason.message); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    let cancelled = false;
    request("/api/gallery").then((result) => {
      if (!cancelled) { setProjects(result.projects || []); setError(""); }
    }).catch((reason) => {
      if (!cancelled) setError(reason.message);
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const openProject = async (project) => {
    setWorking(project.id);
    try {
      const result = await request(`/api/gallery/${project.id}`);
      setSelected(result.project);
    } catch (reason) { setError(reason.message); }
    finally { setWorking(""); }
  };

  const remix = async () => {
    if (!selected || working) return;
    setWorking(`remix:${selected.id}`);
    try {
      const result = await request(`/api/gallery/${selected.id}/remix`, { method: "POST", body: JSON.stringify({}) });
      router.push(`/`);
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("vibeport-remix-created", { detail: result.project })), 0);
    } catch (reason) {
      setError(reason.status === 401 ? "请先登录后再复刻项目" : reason.message);
    } finally { setWorking(""); }
  };

  return <main className="gallery-page">
    <header className="gallery-header"><button className="gallery-back" onClick={() => router.push("/")}><ArrowLeft size={16} />返回工作台</button><div><span className="overline">Vibeport Community</span><h1>精选项目广场</h1></div><button className="gallery-refresh" onClick={load} disabled={loading}><RefreshCw size={15} />刷新</button></header>
    {error && <div className="gallery-error">{error}</div>}
    {loading ? <div className="gallery-empty"><LoaderCircle size={20} /><span>正在读取公开项目</span></div> : !projects.length ? <div className="gallery-empty"><Globe2 size={24} /><span>还没有公开项目</span><small>在工作台点击“发布到广场”后会显示在这里。</small></div> : <section className="gallery-grid">{projects.map((project) => <button className="gallery-project" key={project.id} onClick={() => openProject(project)}><div className={`gallery-project-preview ${project.coverUrl ? "has-cover" : ""}`} style={project.coverUrl ? { backgroundImage: `linear-gradient(160deg, rgba(12, 17, 29, .08), rgba(12, 17, 29, .64)), url("${project.coverUrl}")` } : undefined}>{project.coverUrl ? null : <Globe2 size={20} />}</div><div className="gallery-project-meta"><strong>{project.name}</strong>{project.description && <p>{project.description}</p>}<span><UserRound size={12} />{project.author}</span><small>{project.remixCount} 次复刻</small></div></button>)}</section>}
    {selected && <div className="gallery-overlay" onClick={() => setSelected(null)}><section className="gallery-detail" onClick={(event) => event.stopPropagation()}><header><div><span className="overline">公开项目</span><h2>{selected.name}</h2><p>{selected.author} · {selected.siteName}</p>{selected.description && <p className="gallery-detail-description">{selected.description}</p>}</div><button className="gallery-close" onClick={() => setSelected(null)}>关闭</button></header>{selected.coverUrl && <div className="gallery-detail-cover" style={{ backgroundImage: `linear-gradient(160deg, rgba(12, 17, 29, .08), rgba(12, 17, 29, .58)), url("${selected.coverUrl}")` }} />}<div className="gallery-detail-files">{selected.files.map((file) => <article key={file.path}><div><FileCode2 size={14} /><strong>{file.path}</strong></div><pre>{file.content}</pre></article>)}</div><footer><button className="gallery-remix" onClick={remix} disabled={Boolean(working)}>{working ? <LoaderCircle size={15} /> : <Copy size={15} />}复刻到我的工作区</button></footer></section></div>}
  </main>;
}
