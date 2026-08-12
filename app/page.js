"use client";
/* eslint-disable @next/next/no-img-element -- 用户头像允许站点外 HTTPS 图片链接。 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity, Bot, Check, ChevronDown, ChevronRight, CircleDollarSign, Code2,
  Coins, Copy, CreditCard, Crown, FileCode2, FilePlus2, FileText, Folder, Gauge, Globe2,
  LayoutDashboard, LoaderCircle, Lock, MoreHorizontal, PanelRight, Pencil, Play, Plus,
  RefreshCw, Search, Send, Settings2, ShieldCheck, SlidersHorizontal, Sparkles, TerminalSquare,
  Trash2, UserRound, Wand2, X, Zap
} from "lucide-react";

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

const navItems = [
  ["工作台", LayoutDashboard], ["项目广场", Globe2], ["调用日志", Activity], ["API 令牌", TerminalSquare]
];

function IconButton({ children, label, className = "", onClick }) {
  return <button onClick={onClick} aria-label={label} title={label} className={`icon-button ${className}`}>{children}</button>;
}

function ModelPicker({ models, value, onChange }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const current = models.find((model) => model.id === value);

  useEffect(() => {
    const close = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);

  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, []);

  return <div ref={rootRef} className={`model-selector ${open ? "open" : ""}`}>
    <button type="button" className="model-selector-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((currentOpen) => !currentOpen)}>
      <Bot size={15} />
      <span>{current?.displayName || (models.length ? "选择模型" : "暂无可用模型")}</span>
      <ChevronDown size={14} />
    </button>
    {open && <div className="model-selector-menu" role="listbox" aria-label="创作模型">
      {models.length ? models.map((model) => <button type="button" role="option" aria-selected={model.id === value} className={model.id === value ? "selected" : ""} key={model.id} onClick={() => { onChange(model.id); setOpen(false); }}>
        <span>{model.displayName}</span>
        {model.id === value && <Check size={13} />}
      </button>) : <span className="model-selector-empty">请先在管理后台配置模型</span>}
    </div>}
  </div>;
}

export default function Home() {
  const router = useRouter();
  const [activeNav, setActiveNav] = useState("工作台");
  const [externalApiEnabled, setExternalApiEnabled] = useState(true);
  const [preview, setPreview] = useState(true);
  const [providerOpen, setProviderOpen] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  const [account, setAccount] = useState(null);
  const [toast, setToast] = useState("");
  const [prompt, setPrompt] = useState("");
  const [messages, setMessages] = useState([
    { role: "ai", text: "我已读取当前项目。这个页面基础结构清晰，要不要我帮你增加一个作品案例区？" }
  ]);
  const [provider, setProvider] = useState({ name: "Moonshot · 主通道", url: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k", enabled: true });
  const [workspace, setWorkspace] = useState(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [workspaceError, setWorkspaceError] = useState("");
  const [models, setModels] = useState([]);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [activeProjectId, setActiveProjectId] = useState("");
  const [activeFileId, setActiveFileId] = useState("");
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [restoringVersionId, setRestoringVersionId] = useState("");
  const [templates, setTemplates] = useState([]);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [templateId, setTemplateId] = useState("blank");
  const [newProjectName, setNewProjectName] = useState("新项目");
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false);
  const [editorSettingsOpen, setEditorSettingsOpen] = useState(false);
  const [editorPreferences, setEditorPreferences] = useState({ font: "JetBrains Mono", size: 14, lineHeight: 1.7, ligatures: true });

  useEffect(() => {
    let cancelled = false;
    setWorkspaceLoading(true);
    setWorkspaceError("");
    Promise.all([
      api("/api/account/summary").catch(() => null),
      api("/api/public/site").catch(() => ({ site: { externalApiEnabled: true } })),
      api("/api/workspace"),
      api("/api/workspace/models"),
      api("/api/workspace/templates")
    ]).then(([accountResult, siteResult, workspaceResult, modelsResult, templatesResult]) => {
      if (cancelled) return;
      if (accountResult?.account) setAccount(accountResult.account);
      setExternalApiEnabled(siteResult.site?.externalApiEnabled !== false);
      setWorkspace(workspaceResult);
      const firstProject = workspaceResult.projects?.[0];
      setActiveProjectId(firstProject?.id || "");
      setActiveFileId(firstProject?.files?.[0]?.id || "");
      setModels(modelsResult.models || []);
      setSelectedModelId(modelsResult.models?.[0]?.id || "");
      setTemplates(templatesResult.templates || []);
    }).catch((error) => {
      if (!cancelled) setWorkspaceError(error.message);
    }).finally(() => {
      if (!cancelled) setWorkspaceLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("vibeport-editor-preferences");
      if (saved) setEditorPreferences((current) => ({ ...current, ...JSON.parse(saved) }));
    } catch { /* Keep safe defaults when browser storage is unavailable. */ }
  }, []);

  useEffect(() => {
    try { window.localStorage.setItem("vibeport-editor-preferences", JSON.stringify(editorPreferences)); }
    catch { /* Preferences are optional and must never block editing. */ }
  }, [editorPreferences]);

  const activeProject = useMemo(() => workspace?.projects?.find((project) => project.id === activeProjectId) || workspace?.projects?.[0] || null, [workspace, activeProjectId]);
  const activeFile = useMemo(() => activeProject?.files?.find((file) => file.id === activeFileId) || activeProject?.files?.[0] || null, [activeProject, activeFileId]);
  const previewFile = useMemo(() => activeProject?.files?.find((file) => file.path === "index.html") || activeFile, [activeProject, activeFile]);
  const editorContent = activeFile ? (drafts[activeFile.id] ?? activeFile.content) : "";
  const dirty = Boolean(activeFile && Object.hasOwn(drafts, activeFile.id));
  const credit = account ? amount(account.totalBalance) : "--";
  const visibleNavItems = useMemo(() => externalApiEnabled ? navItems : navItems.filter(([label]) => label !== "API 令牌"), [externalApiEnabled]);
  const notify = (message) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 2600);
  };

  useEffect(() => {
    if (!dirty || !activeProject || !activeFile) return undefined;
    const timer = window.setTimeout(async () => {
      setSaving(true);
      try {
        const result = await api(`/api/workspace/projects/${activeProject.id}/files/${activeFile.id}`, { method: "POST", body: JSON.stringify({ content: editorContent }) });
        setWorkspace((current) => ({ ...current, projects: current.projects.map((project) => project.id === result.project.id ? result.project : project) }));
        setDrafts((current) => {
          const next = { ...current };
          delete next[activeFile.id];
          return next;
        });
      } catch (error) { notify(error.message); }
      finally { setSaving(false); }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [dirty, editorContent, activeProject, activeFile]);

  const persistCurrentDraft = async () => {
    if (!dirty || !activeProject || !activeFile) return true;
    setSaving(true);
    try {
      const saved = await api(`/api/workspace/projects/${activeProject.id}/files/${activeFile.id}`, { method: "POST", body: JSON.stringify({ content: editorContent }) });
      setWorkspace((current) => ({ ...current, projects: current.projects.map((project) => project.id === saved.project.id ? saved.project : project) }));
      setDrafts((current) => {
        const next = { ...current };
        delete next[activeFile.id];
        return next;
      });
      return true;
    } catch (error) {
      notify(`保存当前文件失败：${error.message}`);
      return false;
    } finally { setSaving(false); }
  };

  const send = async () => {
    const request = prompt.trim();
    if (!request || generating) return;
    if (!activeProject) return notify("请先创建或选择一个项目");
    if (!selectedModelId) return notify("当前站点没有已上架且可调用的模型");
    if (!(await persistCurrentDraft())) return;
    setPrompt("");
    setGenerating(true);
    setMessages((current) => [...current, { role: "user", text: request }, { role: "ai", text: "正在生成并校验项目文件..." }]);
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/generate`, { method: "POST", body: JSON.stringify({ prompt: request, modelId: selectedModelId }) });
      setWorkspace((current) => ({ ...current, projects: current.projects.map((project) => project.id === result.project.id ? result.project : project) }));
      setActiveFileId(result.project.files.find((file) => file.path === "index.html")?.id || result.project.files[0]?.id || "");
      setMessages((current) => [...current.slice(0, -1), { role: "ai", text: `${result.summary}\n已使用 ${result.model}，文件和版本快照已保存。` }]);
      api("/api/account/summary").then((accountResult) => setAccount(accountResult.account)).catch(() => null);
      notify(`生成完成，本次扣除 ￥${amount(result.settlement.userCharge)}`);
    } catch (error) {
      setMessages((current) => [...current.slice(0, -1), { role: "ai", text: `生成未完成：${error.message}` }]);
      notify(error.message);
    } finally { setGenerating(false); }
  };

  const createProject = async () => {
    const name = newProjectName.trim();
    if (!name) return;
    try {
      const result = await api("/api/workspace/projects", { method: "POST", body: JSON.stringify({ name, templateId }) });
      setWorkspace((current) => ({ ...current, projects: [result.project, ...current.projects] }));
      setActiveProjectId(result.project.id);
      setActiveFileId(result.project.files[0]?.id || "");
      setTemplateModalOpen(false);
      notify("新项目已创建");
    } catch (error) { notify(error.message); }
  };

  const updateWorkspaceProject = (project) => setWorkspace((current) => ({ ...current, projects: current.projects.map((item) => item.id === project.id ? project : item) }));
  const createFile = async () => {
    if (!activeProject) return;
    const filePath = window.prompt("新文件路径", "styles.css");
    if (!filePath?.trim()) return;
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/files`, { method: "POST", body: JSON.stringify({ path: filePath.trim() }) });
      updateWorkspaceProject(result.project);
      setActiveFileId(result.project.files.find((file) => file.path === filePath.trim())?.id || result.project.files.at(-1)?.id || "");
      notify("文件已创建");
    } catch (error) { notify(error.message); }
  };
  const renameFile = async (file) => {
    if (!activeProject) return;
    const filePath = window.prompt("重命名文件", file.path);
    if (!filePath?.trim() || filePath.trim() === file.path) return;
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/files/${file.id}/rename`, { method: "POST", body: JSON.stringify({ path: filePath.trim() }) });
      updateWorkspaceProject(result.project);
      notify("文件已重命名");
    } catch (error) { notify(error.message); }
  };
  const deleteFile = async (file) => {
    if (!activeProject || !window.confirm(`删除“${file.path}”？此操作无法撤销。`)) return;
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/files/${file.id}`, { method: "DELETE" });
      updateWorkspaceProject(result.project);
      if (file.id === activeFile?.id) setActiveFileId(result.project.files[0]?.id || "");
      notify("文件已删除");
    } catch (error) { notify(error.message); }
  };

  const saveProjectSettings = async ({ name, description, coverUrl }) => {
    if (!activeProject) return;
    const result = await api(`/api/workspace/projects/${activeProject.id}/settings`, { method: "POST", body: JSON.stringify({ name, description, coverUrl }) });
    updateWorkspaceProject(result.project);
    setProjectSettingsOpen(false);
    notify("项目设置已保存");
  };

  const deleteProject = async () => {
    if (!activeProject || !window.confirm(`删除项目“${activeProject.name}”？全部文件、版本和公开页面都会被永久删除。`)) return;
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}`, { method: "DELETE" });
      setWorkspace(result.workspace);
      setDrafts({});
      const nextProject = result.workspace.projects?.[0];
      setActiveProjectId(nextProject?.id || "");
      setActiveFileId(nextProject?.files?.[0]?.id || "");
      setProjectSettingsOpen(false);
      notify("项目已删除");
    } catch (error) { notify(error.message); }
  };

  const toggleVisibility = async () => {
    if (!activeProject) return;
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/visibility`, { method: "POST", body: JSON.stringify({ isPublic: !activeProject.isPublic }) });
      setWorkspace((current) => ({ ...current, projects: current.projects.map((project) => project.id === result.project.id ? result.project : project) }));
      notify(result.project.isPublic ? "项目已发布到广场" : "项目已设为私有");
    } catch (error) { notify(error.message); }
  };

  const createVersion = async () => {
    if (!activeProject) return;
    if (!(await persistCurrentDraft())) return;
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/versions`, { method: "POST", body: JSON.stringify({ label: `版本 ${new Date().toLocaleString("zh-CN")}` }) });
      setWorkspace((current) => ({ ...current, projects: current.projects.map((project) => project.id === result.project.id ? result.project : project) }));
      notify("当前文件已保存为版本快照");
    } catch (error) { notify(error.message); }
  };

  const restoreVersion = async (version) => {
    if (!activeProject || restoringVersionId || !window.confirm(`恢复到“${version.label}”？当前文件会先自动保存为一个回滚前快照。`)) return;
    setRestoringVersionId(version.id);
    try {
      const result = await api(`/api/workspace/projects/${activeProject.id}/versions/${version.id}/restore`, { method: "POST", body: "{}" });
      setWorkspace((current) => ({ ...current, projects: current.projects.map((project) => project.id === result.project.id ? result.project : project) }));
      setDrafts({});
      setActiveFileId(result.project.files.find((file) => file.path === "index.html")?.id || result.project.files[0]?.id || "");
      setVersionOpen(false);
      notify(`已恢复到：${result.restoredVersion.label}`);
    } catch (error) { notify(error.message); }
    finally { setRestoringVersionId(""); }
  };

  if (workspaceLoading) return <main className="app-shell workspace-state"><LoaderCircle size={24} /><span>正在读取工作区</span></main>;
  if (workspaceError) return <main className="app-shell workspace-state"><X size={24} /><strong>工作区暂时无法读取</strong><span>{workspaceError}</span><button type="button" onClick={() => window.location.reload()}>重新加载工作区</button></main>;
  if (!workspace?.projects?.length) return <main className="app-shell workspace-state workspace-empty"><Folder size={24} /><strong>还没有项目</strong><span>创建一个项目后，文件和 AI 对话会显示在这里。</span><button type="button" onClick={() => setTemplateModalOpen(true)}>创建第一个项目</button>{templateModalOpen && <TemplateModal templates={templates} templateId={templateId} setTemplateId={setTemplateId} name={newProjectName} setName={setNewProjectName} onClose={() => setTemplateModalOpen(false)} onCreate={createProject} />}</main>;

  return (
    <main className="app-shell">
      <aside className="rail">
        <div className="brand-mark"><Zap size={18} fill="currentColor" /></div>
        <div className="rail-menu">
          {visibleNavItems.map(([label, Icon]) => <IconButton key={label} label={label} className={activeNav === label ? "selected" : ""} onClick={() => { setActiveNav(label); if (label === "项目广场") router.push("/gallery"); else if (label === "调用日志") router.push("/usage"); else if (label === "API 令牌") router.push("/tokens"); else if (label !== "工作台") notify(`${label}模块即将开放`); }}><Icon size={19} /></IconButton>)}
        </div>
        <div className="rail-footer"><IconButton label="个人设置" onClick={() => router.push("/account")}><Settings2 size={19} /></IconButton><button className="avatar" title="个人资料" aria-label="打开个人资料" onClick={() => router.push("/account")}>{account?.avatarUrl ? <img src={account.avatarUrl} alt="头像" /> : account?.displayName?.slice(0, 1).toUpperCase() || "Y"}</button></div>
      </aside>

      <section className="projects-panel">
        <div className="panel-heading"><div><span className="overline">你的空间</span><h2>项目</h2></div><IconButton label="新建项目" onClick={() => setTemplateModalOpen(true)}><Plus size={18} /></IconButton></div>
        <div className="project-search"><Search size={15} /><input placeholder="搜索项目" /></div>
        {workspace?.projects?.map((project, index) => <button className={`project-card ${project.id === activeProject?.id ? "selected-project" : ""}`} key={project.id} onClick={() => { setActiveProjectId(project.id); setActiveFileId(project.files[0]?.id || ""); }}><span className={`project-icon ${index % 3 === 0 ? "coral" : index % 3 === 1 ? "blue" : "lemon"}`}>{index % 3 === 0 ? <Wand2 size={16} /> : index % 3 === 1 ? <Code2 size={16} /> : <Sparkles size={16} />}</span><span><strong>{project.name}</strong><small>{project.files?.length || 0} 个文件</small></span><MoreHorizontal size={17} /></button>)}
        <div className="project-bottom"><button className="plain-action" onClick={() => router.push("/gallery")}><Globe2 size={16} /> 探索精选广场</button><div className="free-credit"><div className="credit-icon"><CircleDollarSign size={16} /></div><div><small>可用额度</small><strong>￥{credit}</strong></div><button onClick={() => setBillingOpen(true)}>充值</button></div></div>
      </section>

      <section className="workspace">
        <header className="workspace-topbar">
          <div className="crumb"><span>{activeProject?.name || "正在加载项目"}</span><ChevronRight size={15} /><strong>{activeFile?.path || ""}</strong><span className="saved"><Check size={13} /> {saving ? "正在保存" : dirty ? "等待保存" : "已保存"}</span></div>
          <div className="top-actions"><div className="version-menu-wrap"><button className="version-button" onClick={() => setVersionOpen((open) => !open)}><RefreshCw size={15} /> 版本快照 <ChevronDown size={14} /></button>{versionOpen && <div className="version-menu"><button className="version-create" onClick={createVersion}><Plus size={14} />创建当前快照</button>{activeProject?.versions?.length ? activeProject.versions.map((version) => <button key={version.id} disabled={Boolean(restoringVersionId)} onClick={() => restoreVersion(version)}><span><strong>{version.label}</strong><small>{new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(version.createdAt))}</small></span>{restoringVersionId === version.id ? <LoaderCircle size={14} /> : <RefreshCw size={14} />}</button>) : <p>还没有可恢复的版本</p>}</div>}</div><IconButton label="项目设置" onClick={() => setProjectSettingsOpen(true)}><Settings2 size={17} /></IconButton><button className="publish-button" onClick={toggleVisibility}><Globe2 size={15} /> {activeProject?.isPublic ? "取消公开" : "发布到广场"}</button></div>
        </header>
        <div className="work-tabs"><button className={!preview ? "active" : ""} onClick={() => setPreview(false)}><Code2 size={15} /> 代码</button><button className={preview ? "active" : ""} onClick={() => setPreview(true)}><Play size={14} fill="currentColor" /> 预览</button><div className="tab-grow" />{!preview && <div className="editor-settings"><button className={`editor-settings-trigger ${editorSettingsOpen ? "open" : ""}`} onClick={() => setEditorSettingsOpen((open) => !open)} aria-expanded={editorSettingsOpen}><SlidersHorizontal size={14} /> 编辑器外观 <ChevronDown size={13} /></button>{editorSettingsOpen && <div className="editor-settings-popover"><div className="setting-title"><span>编辑器外观</span><small>会自动保存到本设备</small></div><label>代码字体<select value={editorPreferences.font} onChange={(event) => setEditorPreferences((current) => ({ ...current, font: event.target.value }))}><option>JetBrains Mono</option><option>Fira Code</option><option>SF Mono</option><option>IBM Plex Mono</option><option>Consolas</option></select></label><label>字号 <output>{editorPreferences.size}px</output><input type="range" min="12" max="20" value={editorPreferences.size} onChange={(event) => setEditorPreferences((current) => ({ ...current, size: Number(event.target.value) }))} /></label><label>行高 <output>{editorPreferences.lineHeight.toFixed(1)}</output><input type="range" min="1.4" max="2" step="0.1" value={editorPreferences.lineHeight} onChange={(event) => setEditorPreferences((current) => ({ ...current, lineHeight: Number(event.target.value) }))} /></label><button className={`ligatures-toggle ${editorPreferences.ligatures ? "enabled" : ""}`} onClick={() => setEditorPreferences((current) => ({ ...current, ligatures: !current.ligatures }))}><span><strong>字体连字</strong><small>例如 =&gt;、!= 和 0</small></span><i /></button></div>}</div>}{<span className="runtime"><span /> 自动保存</span>}</div>
        <div className="canvas">
          {!preview ? <section className="editor"><div className="file-tree"><div className="tree-title"><span>资源管理器</span><button title="新建文件" aria-label="新建文件" onClick={createFile}><FilePlus2 size={15} /></button></div><div className="tree-root"><ChevronDown size={14} /><Folder size={15} fill="currentColor" /> {activeProject?.name || "PROJECT"}</div>{activeProject?.files?.map((file) => <div className={`tree-file-wrap ${file.id === activeFile?.id ? "tree-active" : ""}`} key={file.id}><button className="tree-file" onClick={() => setActiveFileId(file.id)}><span className="tree-empty" /><FileCode2 size={14} /> {file.path}</button><span className="tree-file-actions"><button title="重命名文件" aria-label={`重命名 ${file.path}`} onClick={() => renameFile(file)}><Pencil size={12} /></button><button title="删除文件" aria-label={`删除 ${file.path}`} onClick={() => deleteFile(file)}><Trash2 size={12} /></button></span></div>)}</div><div className="code-area" style={{ "--editor-font": `"${editorPreferences.font}", "JetBrains Mono", "Fira Code", "SFMono-Regular", Consolas, monospace`, "--editor-size": `${editorPreferences.size}px`, "--editor-line-height": editorPreferences.lineHeight, "--editor-ligatures": editorPreferences.ligatures ? "common-ligatures" : "none" }}><div className="line-nos">{Array.from({ length: Math.max(1, editorContent.split("\n").length) }, (_, i) => <span key={i}>{i + 1}</span>)}</div><textarea className="code-input" value={editorContent} onChange={(event) => setDrafts((current) => ({ ...current, [activeFile.id]: event.target.value }))} spellCheck="false" /></div></section> : <section className="preview-wrap"><div className="browser-chrome"><span className="dots"><i /><i /><i /></span><div className="url"><Lock size={12} /> {activeProject?.name || "project"}.vibeport.local</div><RefreshCw size={14} /></div><iframe className="site-preview-frame" title="项目预览" sandbox="allow-scripts" srcDoc={previewFile?.path === "index.html" ? (activeFile?.id === previewFile?.id ? editorContent : previewFile?.content) : "<main style='font-family:Arial;padding:32px'>请选择 index.html 预览页面</main>"} /></section>}
        </div>
      </section>

      <aside className="copilot-panel">
        <ModelPicker models={models} value={selectedModelId} onChange={setSelectedModelId} />
        <div className="copilot-head"><div><span className="online-dot" /><strong>Vibe Copilot</strong></div><div><IconButton label="新建对话"><Plus size={17} /></IconButton><IconButton label="收起面板"><PanelRight size={17} /></IconButton></div></div>
        <label className="model-selector"><Bot size={15} /><select value={selectedModelId} onChange={(event) => setSelectedModelId(event.target.value)} aria-label="选择创作模型">{models.length ? models.map((model) => <option key={model.id} value={model.id}>{model.displayName}</option>) : <option value="">暂无可用模型</option>}</select><ChevronDown size={14} /></label>
        <div className="chat-history">{messages.map((message, index) => <div key={index} className={`message ${message.role}`}><div className="message-avatar">{message.role === "ai" ? <Sparkles size={14} /> : "你"}</div><div className="bubble">{message.text}{message.role === "ai" && index === 0 && <div className="suggestions"><button onClick={() => setPrompt("为这个页面增加一个作品案例区，保持当前风格")}>增加作品案例区</button><button onClick={() => setPrompt("优化移动端导航和排版")}>优化移动端体验</button></div>}</div></div>)}</div>
        <div className="promptbox"><textarea value={prompt} disabled={generating} onChange={(event) => setPrompt(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); } }} placeholder="描述你想创建的内容..." /><div><button className="attach" title="添加上下文"><Plus size={16} /></button><span>{generating ? "正在生成" : "⌘ Enter"}</span><button className="send" aria-label="发送" disabled={generating} onClick={send}>{generating ? <LoaderCircle size={15} /> : <Send size={15} />}</button></div></div>
      </aside>

      {providerOpen && <ProviderDrawer provider={provider} setProvider={setProvider} onClose={() => setProviderOpen(false)} notify={notify} />}
      {billingOpen && <BillingModal account={account} setAccount={setAccount} onClose={() => setBillingOpen(false)} notify={notify} />}
      {templateModalOpen && <TemplateModal templates={templates} templateId={templateId} setTemplateId={setTemplateId} name={newProjectName} setName={setNewProjectName} onClose={() => setTemplateModalOpen(false)} onCreate={createProject} />}
      {projectSettingsOpen && activeProject && <ProjectSettingsModal project={activeProject} onClose={() => setProjectSettingsOpen(false)} onSave={saveProjectSettings} onDelete={deleteProject} />}
      {toast && <div className="toast"><Check size={16} /> {toast}</div>}
    </main>
  );
}

function ProjectSettingsModal({ project, onClose, onSave, onDelete }) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description || "");
  const [coverUrl, setCoverUrl] = useState(project.coverUrl || "");
  const [savingSettings, setSavingSettings] = useState(false);
  const [error, setError] = useState("");
  const save = async (event) => {
    event.preventDefault();
    setSavingSettings(true);
    setError("");
    try { await onSave({ name, description, coverUrl }); }
    catch (reason) { setError(reason.message); }
    finally { setSavingSettings(false); }
  };
  return <div className="project-settings-overlay" role="dialog" aria-modal="true" aria-label="项目设置"><form className="project-settings-modal" onSubmit={save}><header><div><span className="overline">PROJECT SETTINGS</span><h2>项目设置</h2><p>名称、简介和封面会用于公开项目的展示。</p></div><IconButton label="关闭" onClick={onClose}><X size={19} /></IconButton></header><label><span>项目名称</span><input autoFocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} /></label><label><span>项目简介 <em>{description.length}/400</em></span><textarea value={description} maxLength={400} rows={4} placeholder="用一句话说明这个项目的用途或亮点" onChange={(event) => setDescription(event.target.value)} /></label><label><span>封面图片地址</span><input value={coverUrl} maxLength={1000} inputMode="url" placeholder="https://example.com/project-cover.jpg" onChange={(event) => setCoverUrl(event.target.value)} /><small>仅支持 HTTPS 图片地址；留空则使用默认封面。</small></label>{error && <p className="project-settings-error">{error}</p>}<footer><button type="button" className="project-delete" onClick={onDelete}><Trash2 size={15} />删除项目</button><span /><button type="button" className="project-settings-cancel" onClick={onClose}>取消</button><button className="project-settings-save" disabled={savingSettings || !name.trim()}>{savingSettings ? <LoaderCircle size={15} /> : <Check size={15} />}{savingSettings ? "正在保存" : "保存设置"}</button></footer></form></div>;
}

function TemplateModal({ templates, templateId, setTemplateId, name, setName, onClose, onCreate }) {
  const icons = { blank: FileText, landing: Sparkles, portfolio: Wand2, game: Play };
  return <div className="template-overlay" role="dialog" aria-modal="true" aria-label="新建项目"><section className="template-modal"><header><div><span className="overline">STARTER KIT</span><h2>创建新项目</h2><p>先选一个可直接预览的起点，之后随时交给 AI 继续改。</p></div><IconButton label="关闭" onClick={onClose}><X size={19} /></IconButton></header><label className="template-name"><span>项目名称</span><input autoFocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} /></label><div className="template-grid">{templates.map((template) => { const Icon = icons[template.id] || FileText; return <button key={template.id} className={templateId === template.id ? "picked" : ""} onClick={() => setTemplateId(template.id)}><span><Icon size={18} /></span><strong>{template.name}</strong><small>{template.description}</small><em>{template.fileCount} 个文件</em></button>; })}</div><footer><button className="template-cancel" onClick={onClose}>取消</button><button className="template-create" disabled={!name.trim()} onClick={onCreate}><Plus size={16} />使用此模板创建</button></footer></section></div>;
}

function ProviderDrawer({ provider, setProvider, onClose, notify }) {
  const [active, setActive] = useState("渠道配置");
  const save = () => { onClose(); notify("渠道配置已保存，密钥将加密存储"); };
  return <div className="overlay"><section className="drawer"><header><div><span className="overline">管理后台</span><h2>AI 渠道中心</h2></div><IconButton label="关闭" onClick={onClose}><X size={20} /></IconButton></header><div className="drawer-tabs"><button className={active === "渠道配置" ? "active" : ""} onClick={() => setActive("渠道配置")}>渠道配置</button><button className={active === "模型与定价" ? "active" : ""} onClick={() => setActive("模型与定价")}>模型与定价</button><button className={active === "运行状态" ? "active" : ""} onClick={() => setActive("运行状态")}>运行状态</button></div>{active === "渠道配置" ? <div className="drawer-scroll"><aside className="providers"><div className="search-mini"><Search size={14} /><span>搜索渠道</span></div>{["Moonshot · 主通道", "OpenAI · 备用", "DeepSeek · 高速"].map((name, index) => <button className={index === 0 ? "provider-active" : ""} key={name}><span className={`status-light ${index === 2 ? "yellow" : ""}`} />{name}<small>{index === 0 ? "ON" : "待机"}</small></button>)}<button className="new-provider" onClick={() => notify("已添加渠道草稿")}><Plus size={15} /> 新增渠道</button></aside><div className="provider-form"><div className="form-row heading-row"><div><label>渠道状态</label><h3>{provider.name}</h3></div><button className={`switch ${provider.enabled ? "on" : ""}`} onClick={() => setProvider({ ...provider, enabled: !provider.enabled })}><i /></button></div><label>渠道名称</label><input value={provider.name} onChange={(e) => setProvider({ ...provider, name: e.target.value })} /><label>API 密钥 <span>服务端 AES-256-GCM 加密</span></label><div className="secret-input"><input value="sk-live-•••••••••••••••••••••••••••" readOnly /><ShieldCheck size={17} /></div><label>API 地址</label><input value={provider.url} onChange={(e) => setProvider({ ...provider, url: e.target.value })} /><p className="endpoint-note">请求将代理至：{provider.url}/chat/completions</p><div className="form-split"><div><label>优先级</label><input defaultValue="10" /></div><div><label>权重</label><input defaultValue="80" /></div></div><div className="model-table-title"><label>可用模型（3）</label><button onClick={() => notify("模型列表已刷新")}><RefreshCw size={14} /> 获取模型列表</button></div>{["moonshot-v1-8k", "moonshot-v1-32k", "kimi-k2-0711-preview"].map((model, i) => <div className="model-row" key={model}><span className="model-dot" /><strong>{model}</strong><span>¥{i ? "0.008" : "0.006"}/1K</span><Check size={15} /></div>)}<button className="save-provider" onClick={save}>保存渠道配置</button></div></div> : <div className="drawer-empty"><Gauge size={28} /><h3>{active}</h3><p>此模块已经在数据模型中预留，将与渠道路由及按 token 计费同步启用。</p></div>}</section></div>;
}

function BillingModal({ account, setAccount, onClose, notify }) {
  const router = useRouter();
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [buying, setBuying] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [view, setView] = useState("packages");
  const [redeemCode, setRedeemCode] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [paymentProvider, setPaymentProvider] = useState("MANUAL");

  useEffect(() => {
    Promise.all([api("/api/account/summary"), api("/api/account/packages")]).then(([summary, packages]) => {
      setAccount(summary.account);
      setCatalog(packages);
      setSelectedId(packages.packages?.[0]?.id || "");
      setPaymentProvider(packages.paymentMethods?.[0]?.provider || "MANUAL");
    }).catch((reason) => setError(reason.status === 401 ? "请先登录后再充值" : reason.message));
  }, [setAccount]);

  const selected = catalog?.packages?.find((item) => item.id === selectedId);
  const checkIn = async () => {
    setCheckingIn(true);
    try {
      const result = await api("/api/account/check-in", { method: "POST", body: "{}" });
      setAccount(result.account);
      notify(result.repeated ? "今天已经签到过了" : `签到成功，获得 ¥${result.reward} 赠送额度`);
    } catch (reason) { notify(reason.message); }
    finally { setCheckingIn(false); }
  };
  const createOrder = async () => {
    if (!selected) return;
    setBuying(true);
    try {
      const result = await api("/api/account/package-orders", { method: "POST", body: JSON.stringify({ packageId: selected.id, provider: paymentProvider }) });
      if (paymentProvider !== "MANUAL") {
        const checkout = await api(`/api/account/package-orders/${result.order.id}/checkout?paymentType=alipay`);
        if (!checkout.paymentUrl) throw new Error("当前支付渠道暂未生成收银台地址");
        window.location.assign(checkout.paymentUrl);
        return;
      }
      const refreshed = await api("/api/account/packages");
      setCatalog(refreshed);
      notify(`订单已创建：${result.order.packageName}，应付 ¥${amount(result.order.amount)}，请联系站长确认`);
    } catch (reason) { notify(reason.message); }
    finally { setBuying(false); }
  };
  const redeem = async () => {
    if (redeemCode.trim().length < 4) return;
    setRedeeming(true);
    try {
      const result = await api("/api/account/redeem-code", { method: "POST", body: JSON.stringify({ code: redeemCode }) });
      setAccount(result.account);
      setRedeemCode("");
      notify(result.creditType === "GIFT" ? `兑换成功，获得 ¥${result.amount} 赠送额度` : `兑换成功，现金余额增加 ¥${result.amount}`);
    } catch (reason) { notify(reason.message); }
    finally { setRedeeming(false); }
  };

  return <div className="overlay modal-overlay"><section className="billing-modal"><header><div><span className="overline">账户中心</span><h2>额度与充值</h2></div><IconButton label="关闭" onClick={onClose}><X size={20} /></IconButton></header>{error ? <div className="billing-login"><CircleDollarSign size={28} /><h3>{error}</h3><p>登录后可查看本站套餐、会员价格和实时余额。</p><button onClick={() => router.push("/login")}>前往登录</button></div> : !catalog || !account ? <div className="billing-loading"><LoaderCircle size={22} /><span>正在读取账户与套餐</span></div> : <><div className="balance-banner"><div><small>总可用额度</small><strong>￥{amount(account.totalBalance)}</strong><span>现金 ¥{amount(account.cashBalance)} + 赠送 ¥{amount(account.giftBalance)}</span></div><CircleDollarSign size={48} /></div><div className="checkin-row"><div className="calendar-badge"><Check size={18} /></div><div><strong>{account.checkIn?.claimedToday ? "今日已签到" : "每日签到"}</strong><p>{account.checkIn?.claimedToday ? "明日 00:00 后可再次领取" : `今日可领取 ¥${amount(account.checkIn?.minReward)}–¥${amount(account.checkIn?.maxReward)} 赠送额度`}</p></div><button className={account.checkIn?.claimedToday ? "claimed" : "claim"} disabled={!account.checkIn?.enabled || account.checkIn?.claimedToday || checkingIn} onClick={checkIn}>{checkingIn ? <LoaderCircle size={13} /> : account.checkIn?.claimedToday ? "已领取" : "立即签到"}</button></div><div className="billing-tabs"><button className={view === "packages" ? "active" : ""} onClick={() => setView("packages")}>充值套餐</button><button className={view === "orders" ? "active" : ""} onClick={() => setView("orders")}>我的订单 <span>{catalog.orders?.length || 0}</span></button></div>{view === "packages" ? <><div className="recharge-heading"><h3>选择套餐</h3><span>{account.vip?.active ? "VIP 专享价已生效" : "选择适合你的套餐"}</span></div><div className="billing-package-grid">{catalog.packages?.length ? catalog.packages.map((item) => <button key={item.id} className={selectedId === item.id ? "picked" : ""} onClick={() => setSelectedId(item.id)}><span className={item.packageType === "VIP" ? "vip" : "credits"}>{item.packageType === "VIP" ? <Crown size={15} /> : <Coins size={15} />}</span><strong>{item.name}</strong><b>¥{amount(item.currentPrice)}</b><small>{item.packageType === "VIP" ? `${item.durationDays} 天 · 含 ${amount(item.credit)} 额度` : `${amount(item.credit)} 额度${Number(item.currentPrice) < Number(item.price) ? " · VIP 价" : ""}`}</small></button>) : <div className="billing-empty">当前站点暂未上架套餐</div>}</div><div className="billing-redeem"><input value={redeemCode} onChange={(event) => setRedeemCode(event.target.value)} placeholder="输入兑换码" maxLength={24} /><button disabled={redeeming || redeemCode.trim().length < 4} onClick={redeem}>{redeeming ? <LoaderCircle size={13} /> : "兑换"}</button></div><button className="pay-button" disabled={!selected || buying} onClick={createOrder}>{buying ? <LoaderCircle size={15} /> : <CreditCard size={17} />}{buying ? "正在创建订单" : selected ? `提交订单 · ¥${amount(selected.currentPrice)}` : "暂无可用套餐"}</button><p className="payment-note">订单会锁定当前价格；人工收款确认后立即发放会员或额度。在线支付渠道将在下一阶段接入。</p></> : <div className="billing-orders">{catalog.orders?.length ? catalog.orders.map((order) => <article key={order.id}><span><strong>{order.packageName}</strong><small>{new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false }).format(new Date(order.createdAt))}</small></span><span><strong>¥{amount(order.amount)}</strong><small>到账 {amount(order.credit)} 额度</small></span><em className={order.status === "PAID" ? "paid" : ""}>{order.status === "PAID" ? "已完成" : "待确认"}</em></article>) : <div className="billing-empty">还没有套餐订单</div>}</div>}</>}</section></div>;
}
