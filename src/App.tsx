import { useState, useRef, useEffect, FormEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Send, Video, Loader2, Key, AlertCircle, RefreshCw, X, Download, Plus, MessageSquare, Menu, Github } from 'lucide-react';
import { GoogleGenAI } from "@google/genai";
import { Octokit } from '@octokit/rest';

interface Project {
  id: string; // Acts as message ID
  sessionId: string;
  script: string;
  status: 'rendering' | 'ready' | 'failed';
  statusText?: string;
  progress?: number;
  videoUrl?: string; // Short string: /api/video/download...
  createdAt: number;
}

interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

const GIST_FILENAME = 'ai_video_chat_db.json';

export default function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const [script, setScript] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Credentials
  const [apiKeys, setApiKeys] = useState<string[]>([]);
  const [githubToken, setGithubToken] = useState("");
  const [gistId, setGistId] = useState("");
  const [showSettings, setShowSettings] = useState(false);

  const [keysInput, setKeysInput] = useState("");
  const [ghTokenInput, setGhTokenInput] = useState("");
  const [cfUrlsInput, setCfUrlsInput] = useState("https://flux1.shreevathsa2k27.workers.dev/, https://flux.vaishakhaphotos2.workers.dev/");
  const [imageWorkers, setImageWorkers] = useState<string[]>([
    "https://flux1.shreevathsa2k27.workers.dev/", 
    "https://flux.vaishakhaphotos2.workers.dev/"
  ]);
  const [isSyncing, setIsSyncing] = useState(false);

  // Initialization
  useEffect(() => {
    const sKeys = localStorage.getItem('GEMINI_API_KEYS');
    if (sKeys) {
      try { const p = JSON.parse(sKeys); if(Array.isArray(p)) { setApiKeys(p); setKeysInput(p.join(', ')); } } 
      catch { setApiKeys([sKeys]); setKeysInput(sKeys); }
    }
    const sGh = localStorage.getItem('GH_TOKEN');
    if (sGh) { setGithubToken(sGh); setGhTokenInput(sGh); }
    const sGist = localStorage.getItem('GH_GIST_ID');
    if (sGist) setGistId(sGist);
    const sCf = localStorage.getItem('CF_URLS');
    if (sCf) {
      try { const p = JSON.parse(sCf); if (Array.isArray(p) && p.length > 0) { setImageWorkers(p); setCfUrlsInput(p.join(', ')); } }
      catch { /* fallback */ }
    }

    const lSessions = localStorage.getItem('SESSIONS_DB');
    if (lSessions) setSessions(JSON.parse(lSessions));
    const lProjects = localStorage.getItem('PROJECTS_DB');
    if (lProjects) setProjects(JSON.parse(lProjects));

    if (!lSessions && !sGh && !sKeys) {
       setShowSettings(true);
    }
  }, []);

  // Set default active session
  useEffect(() => {
    if (sessions.length > 0 && !activeSessionId) {
      setActiveSessionId(sessions[0].id);
    }
  }, [sessions, activeSessionId]);

  // GitHub Sync Logic
  const syncToGithub = async (newSessions: Session[], newProjects: Project[], ghToken: string, curGistId: string) => {
    if (!ghToken) return;
    try {
      const octokit = new Octokit({ auth: ghToken });
      const content = JSON.stringify({ sessions: newSessions, projects: newProjects });
      if (curGistId) {
        await octokit.gists.update({
          gist_id: curGistId,
          files: { [GIST_FILENAME]: { content } }
        });
      } else {
        const res = await octokit.gists.create({
          files: { [GIST_FILENAME]: { content } },
          description: "AI Video Chat Backup",
          public: false
        });
        if (res.data.id) {
          setGistId(res.data.id);
          localStorage.setItem('GH_GIST_ID', res.data.id);
        }
      }
    } catch(e) {
      console.error("Github sync error:", e);
    }
  };

  const loadFromGithub = async () => {
    if (!githubToken) return;
    setIsSyncing(true);
    try {
      const octokit = new Octokit({ auth: githubToken });
      let fetchGistId = gistId;
      if (!fetchGistId) {
        const gists = await octokit.gists.list();
        const found = gists.data.find(g => Object.keys(g.files || {}).includes(GIST_FILENAME));
        if (found?.id) {
          fetchGistId = found.id;
          setGistId(found.id);
          localStorage.setItem('GH_GIST_ID', found.id);
        }
      }

      if (fetchGistId) {
        const gist = await octokit.gists.get({ gist_id: fetchGistId });
        const fileContent = gist.data.files?.[GIST_FILENAME]?.content;
        if (fileContent) {
           const parsed = JSON.parse(fileContent);
           if (parsed.sessions) {
             setSessions(parsed.sessions);
             localStorage.setItem('SESSIONS_DB', JSON.stringify(parsed.sessions));
           }
           if (parsed.projects) {
             setProjects(parsed.projects);
             localStorage.setItem('PROJECTS_DB', JSON.stringify(parsed.projects));
           }
        }
      }
    } catch(e) {
      console.error(e);
      alert("Failed to load from GitHub");
    } finally {
      setIsSyncing(false);
    }
  };

  // State Managers
  const getActiveProjects = () => projects.filter(p => p.sessionId === activeSessionId).sort((a,b) => a.createdAt - b.createdAt);

  const saveLocalAndSync = (newSessions: Session[], newProjects: Project[]) => {
    setSessions(newSessions);
    setProjects(newProjects);
    localStorage.setItem('SESSIONS_DB', JSON.stringify(newSessions));
    localStorage.setItem('PROJECTS_DB', JSON.stringify(newProjects));
    syncToGithub(newSessions, newProjects, githubToken, gistId);
  };

  // Render Polling
  useEffect(() => {
    const renderingProjects = projects.filter(p => p.status === 'rendering');
    if (renderingProjects.length === 0) return;

    const interval = setInterval(async () => {
      let changed = false;
      const updatedProjects = await Promise.all(projects.map(async (p) => {
        if (p.status === 'rendering') {
          try {
            const resp = await fetch(`/api/video/status?projectId=${p.id}`);
            if (resp.ok) {
              const data = await resp.json();
              if (data.status === 'ready') {
                changed = true;
                return { ...p, status: 'ready', videoUrl: data.videoUrl, progress: 100 };
              } else if (data.status === 'failed') {
                changed = true;
                return { ...p, status: 'failed', statusText: data.statusText };
              } else {
                if (data.progress !== p.progress || data.statusText !== p.statusText) {
                   changed = true;
                   return { ...p, progress: data.progress, statusText: data.statusText };
                }
              }
            }
          } catch(e) {}
        }
        return p;
      }));
      if (changed) {
        saveLocalAndSync(sessions, updatedProjects as Project[]);
      }
    }, 2500);
    return () => clearInterval(interval);
  }, [projects, sessions, githubToken, gistId]);

  const handleCreateChat = () => {
    const newSession: Session = {
      id: `s-${Date.now()}`,
      title: "New Video Chat",
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    const newSessions = [newSession, ...sessions];
    saveLocalAndSync(newSessions, projects);
    setActiveSessionId(newSession.id);
    if(window.innerWidth < 768) setIsSidebarOpen(false);
  };

  const handleSaveSettings = (e: FormEvent) => {
    e.preventDefault();
    const parsedKeys = keysInput.split(',').map(k => k.trim()).filter(Boolean);
    if (parsedKeys.length > 0) {
      setApiKeys(parsedKeys);
      localStorage.setItem('GEMINI_API_KEYS', JSON.stringify(parsedKeys));
    }
    if (ghTokenInput) {
      setGithubToken(ghTokenInput);
      localStorage.setItem('GH_TOKEN', ghTokenInput);
      // Initiate sync automatically if new token
    }
    const parsedUrls = cfUrlsInput.split(',').map(k => k.trim()).filter(Boolean);
    if (parsedUrls.length > 0) {
      setImageWorkers(parsedUrls);
      localStorage.setItem('CF_URLS', JSON.stringify(parsedUrls));
    }
    setShowSettings(false);
    if (ghTokenInput) loadFromGithub(); // Try loading existing
  };

  const sanitizePrompt = (p: string) => {
    let sanitized = p.toLowerCase();
    ['blood', 'gore', 'naked', 'sexual', 'porn', 'violence', 'kill'].forEach(word => {
      sanitized = sanitized.split(word).join('intense');
    });
    return sanitized.replace(/[^\w\s,]/gi, ' ').substring(0, 500); 
  };

  const generateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!script.trim()) return;
    if (apiKeys.length === 0) {
      setShowSettings(true); return;
    }

    let sessionId = activeSessionId;
    let newSessions = [...sessions];
    if (!sessionId) {
       const ns: Session = { id: `s-${Date.now()}`, title: script.substring(0, 30) + '...', createdAt: Date.now(), updatedAt: Date.now() };
       newSessions = [ns, ...sessions];
       sessionId = ns.id;
       setActiveSessionId(ns.id);
    } else {
       // Update title if it's new
       const sIdx = newSessions.findIndex(s => s.id === sessionId);
       if (sIdx >= 0 && getActiveProjects().length === 0) {
          newSessions[sIdx].title = script.substring(0, 30) + '...';
       }
    }

    const textPayload = script;
    setScript("");
    setIsGenerating(true);
    setError(null);

    const newProjectId = `p-${Date.now()}`;
    const newProject: Project = {
      id: newProjectId,
      sessionId: sessionId,
      script: textPayload,
      status: 'rendering',
      progress: 0,
      statusText: 'Initializing pipeline...',
      createdAt: Date.now()
    };

    let newProjects = [...projects, newProject];
    saveLocalAndSync(newSessions, newProjects);

    // Helper to update current project state
    const updateP = (upd: any) => {
       setProjects(prev => {
         const nx = prev.map(p => p.id === newProjectId ? { ...p, ...upd } : p);
         localStorage.setItem('PROJECTS_DB', JSON.stringify(nx));
         return nx; 
       });
       // Do not sync every micro update to github, will hit API limit. Only at end.
    };

    try {
      updateP({ statusText: "Generating Voiceover (Gemini TTS)..." });
      const currentKey = apiKeys[Math.floor(Math.random() * apiKeys.length)];
      
      const ttsResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-exp:generateContent?key=${currentKey}`, {
         method: "POST", headers: { "Content-Type": "application/json" },
         body: JSON.stringify({
            contents: [{ parts: [{ text: textPayload }] }],
            generationConfig: { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } } } }
         })
      });
      if (!ttsResp.ok) throw new Error("TTS Failed");
      const audioB64 = (await ttsResp.json())?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData?.data;
      if (!audioB64) throw new Error("No audio returned");

      const audioBlob = await (await fetch(`data:audio/mp3;base64,${audioB64}`)).blob();
      const aCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const aBuf = await aCtx.decodeAudioData(await audioBlob.arrayBuffer());
      const audioDuration = aBuf.duration;

      updateP({ statusText: `Planning Scenes (${audioDuration.toFixed(1)}s)...` });
      const ai = new GoogleGenAI({ apiKey: currentKey });
      const planRes = await ai.models.generateContent({
        model: "gemini-3.0-flash", 
        contents: [{ role: "user", parts: [{ text: textPayload }] }],
        config: { systemInstruction: `Divide script into chronological fragments (4-6s). Output JSON array with objects: {"timestamp": Number in seconds, "prompt": "Dark emotional psychological anime visual prompt without text", "text": "fragment"}. Output ONLY array.` }
      });

      const parsedPlan = JSON.parse(planRes.text?.match(/\[[\s\S]*\]/)?.[0] || '[]');
      updateP({ statusText: "Painting Scenes (Cloud Workers)..." });

      const scale = audioDuration / (parsedPlan.length * 2 || 1); 
      let runningTime = 0;
      const backendScenes = [];

      for (let i = 0; i < parsedPlan.length; i++) {
         updateP({ progress: Math.floor((i / parsedPlan.length) * 30), statusText: `Painting Scene ${i+1}/${parsedPlan.length}...` });
         const sParams = parsedPlan[i];
         const prmpt = `Deeply dark psychological anime/manga style, masterpiece, ${sanitizePrompt(sParams.prompt || "")}`;
         
         const imgRes = await fetch(imageWorkers[i % imageWorkers.length], {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: prmpt })
         });
         const ab = await imgRes.arrayBuffer();
         const arr = new Uint8Array(ab);
         let finalB64 = "";
         if (arr[0]===123) {
            const j = JSON.parse(new TextDecoder().decode(arr));
            const b = j.image || j.result?.image || j.img;
            finalB64 = b.startsWith('data:') ? b : `data:image/jpeg;base64,${b}`;
         } else {
            const reader = new FileReader();
            finalB64 = await new Promise(r => { reader.onloadend=()=>r(reader.result as string); reader.readAsDataURL(new Blob([ab])); });
         }

         backendScenes.push({ timestamp: runningTime, imageUrl: finalB64 });
         runningTime += (audioDuration / parsedPlan.length);
      }

      updateP({ statusText: "Submitting to Cloud FFmpeg Compiler...", progress: 35 });
      const res = await fetch('/api/video/render-backend', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: newProjectId, script: textPayload, originalScript: textPayload, scenes: backendScenes, audioUrl: `data:audio/mp3;base64,${audioB64}` })
      });
      if (!res.ok) throw new Error("Backend start failed");
      
      updateP({ statusText: "FFmpeg Compiler Started..." });

    } catch (err: any) {
       console.error(err);
       updateP({ status: "failed", statusText: err.message });
       setError(err.message);
    } finally {
       setIsGenerating(false);
       // Ensure github is synced
       setProjects(prev => { syncToGithub(sessions, prev, githubToken, gistId); return prev; });
    }
  };

  return (
    <div className="flex h-screen bg-black text-zinc-100 font-sans overflow-hidden">
      
      {/* Sidebar */}
      <div className={`fixed inset-y-0 left-0 z-40 w-72 bg-zinc-950 border-r border-zinc-900 transform transition-transform duration-300 flex flex-col ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'} md:relative md:translate-x-0`}>
        <div className="p-4 border-b border-zinc-900 flex items-center justify-between">
           <button onClick={handleCreateChat} className="flex-1 flex items-center gap-2 bg-orange-500/10 text-orange-500 hover:bg-orange-500/20 px-4 py-2.5 rounded-xl transition-colors font-medium text-sm">
             <Plus size={16} /> New Video
           </button>
           <button onClick={() => setIsSidebarOpen(false)} className="md:hidden ml-2 p-2 text-zinc-400">
             <X size={20} />
           </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-4 space-y-1">
          <div className="px-3 pb-2 text-[10px] font-bold tracking-widest text-zinc-500 uppercase">History</div>
          {sessions.map(s => (
            <button 
              key={s.id} 
              onClick={() => { setActiveSessionId(s.id); if(window.innerWidth < 768) setIsSidebarOpen(false); }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left text-sm transition-colors ${activeSessionId === s.id ? 'bg-zinc-900 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-900/50 hover:text-zinc-200'}`}
            >
              <MessageSquare size={16} className={activeSessionId === s.id ? "text-orange-500" : "text-zinc-500"} />
              <span className="truncate flex-1 font-medium">{s.title}</span>
            </button>
          ))}
        </div>

        <div className="p-4 border-t border-zinc-900">
           <button onClick={() => setShowSettings(true)} className="flex items-center gap-3 text-zinc-400 hover:text-zinc-200 transition-colors text-sm w-full outline-none">
             <Key size={16} /> Settings & API
           </button>
           {githubToken && (
              <div className="mt-4 flex items-center justify-between text-xs text-zinc-500">
                <span className="flex items-center gap-1.5"><Github size={12} /> Synced</span>
                <button onClick={loadFromGithub} disabled={isSyncing} className="hover:text-zinc-300">
                  {isSyncing ? <RefreshCw size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                </button>
              </div>
           )}
        </div>
      </div>

      {/* Main Area */}
      <div className="flex-1 flex flex-col h-full overflow-hidden bg-zinc-950">
        
        <header className="h-14 flex items-center justify-between px-4 border-b border-zinc-900/50 bg-black/50 backdrop-blur-md z-10 shrink-0">
          <div className="flex items-center gap-3">
             <button onClick={() => setIsSidebarOpen(true)} className="md:hidden text-zinc-400 hover:text-zinc-200">
                <Menu size={20} />
             </button>
             <h1 className="font-semibold text-zinc-100 tracking-tight flex items-center gap-2">
                <span className="text-orange-500"><Video size={18} /></span> 
                {sessions.find(s => s.id === activeSessionId)?.title || "AI Video Chat"}
             </h1>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-4 sm:p-6 pb-32">
          <div className="max-w-3xl mx-auto space-y-8">
            
            {getActiveProjects().length === 0 && (
               <div className="flex flex-col items-center justify-center py-24 text-center space-y-4 opacity-70">
                  <div className="w-16 h-16 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
                     <Video className="w-8 h-8 text-zinc-700" />
                  </div>
                  <div>
                     <h2 className="text-xl font-medium text-zinc-300">Start a new video chat</h2>
                     <p className="text-sm text-zinc-500 mt-1">Paste a prompt or script below. The video will be rendered completely in the backend.</p>
                  </div>
               </div>
            )}

            {getActiveProjects().map(proj => (
              <div key={proj.id} className="flex flex-col gap-3">
                 {/* User Bubble */}
                 <div className="self-end max-w-[85%] sm:max-w-[75%]">
                    <div className="bg-zinc-800 rounded-2xl rounded-tr-sm px-4 py-3 text-sm text-zinc-200 leading-relaxed">
                       {proj.script}
                    </div>
                 </div>

                 {/* Bot Bubble */}
                 <div className="self-start max-w-[95%] sm:max-w-[75%]">
                    <div className="bg-zinc-900/50 border border-zinc-800/80 rounded-2xl rounded-tl-sm overflow-hidden min-w-[280px]">
                      {proj.status === 'ready' && proj.videoUrl ? (
                         <div className="flex flex-col">
                            <video src={proj.videoUrl} controls className="w-full aspect-[9/16] max-h-[65vh] object-contain bg-black/60" playsInline />
                            <div className="px-4 py-3 bg-zinc-900 border-t border-zinc-800 flex justify-between items-center">
                               <span className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5 ">
                                 <div className="w-1.5 h-1.5 rounded-full bg-emerald-400"></div> Output Ready
                               </span>
                               <a href={proj.videoUrl} download={`video_${proj.id}.mp4`} className="text-xs flex items-center gap-1.5 text-zinc-200 hover:text-white bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 rounded-lg transition-colors font-medium border border-zinc-700/50">
                                  <Download size={13} /> Download
                               </a>
                            </div>
                         </div>
                      ) : proj.status === 'failed' ? (
                         <div className="p-5 flex flex-col items-center justify-center text-center">
                            <AlertCircle className="w-8 h-8 text-red-500 mb-2 opacity-80" />
                            <p className="text-sm font-semibold text-red-400">Generation Failed</p>
                            <p className="text-xs text-zinc-500 mt-1.5">{proj.statusText}</p>
                         </div>
                      ) : (
                         <div className="p-6 flex flex-col items-center justify-center space-y-4">
                            <div className="relative">
                              <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
                            </div>
                            <div className="w-full max-w-[200px] space-y-2">
                               <div className="flex justify-between text-[11px] font-semibold tracking-wide uppercase">
                                  <span className="text-orange-400">{proj.statusText || 'Rendering...'}</span>
                                  <span className="text-zinc-500">{proj.progress || 0}%</span>
                               </div>
                               <div className="h-1.5 w-full bg-black/40 rounded-full overflow-hidden border border-zinc-800 max-w-[200px]">
                                  <motion.div 
                                     className="h-full bg-gradient-to-r from-orange-600 to-orange-400 rounded-full"
                                     initial={{ width: 0 }}
                                     animate={{ width: `${proj.progress || 0}%` }}
                                     transition={{ ease: "circOut" }}
                                  />
                               </div>
                            </div>
                         </div>
                      )}
                    </div>
                 </div>
              </div>
            ))}
          </div>
        </main>

        <div className="absolute bottom-0 inset-x-0 p-4 bg-gradient-to-t from-black via-zinc-950/90 to-transparent">
          <div className="max-w-3xl mx-auto relative">
             <form onSubmit={generateSubmit} className="flex items-end gap-2 bg-zinc-900 border border-zinc-800 rounded-2xl p-2 shadow-2xl focus-within:border-orange-500/50 transition-colors">
                <textarea
                   value={script}
                   onChange={(e) => setScript(e.target.value)}
                   placeholder="Type your script here..."
                   className="flex-1 max-h-[200px] min-h-[44px] bg-transparent resize-none outline-none text-sm text-zinc-100 px-3 py-3 placeholder:text-zinc-500"
                   onKeyDown={(e) => { if(e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); generateSubmit(e); } }}
                />
                <button 
                   type="submit" disabled={!script.trim() || isGenerating}
                   className="h-11 w-11 shrink-0 rounded-xl bg-orange-500 text-white flex items-center justify-center disabled:opacity-50 disabled:bg-zinc-800 transition-colors shadow-lg shadow-orange-500/20"
                >
                   {isGenerating ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5 ml-0.5" />}
                </button>
             </form>
             {error && <div className="absolute -top-8 inset-x-0 text-center"><span className="bg-red-500/10 text-red-400 text-[10px] font-semibold tracking-wide uppercase px-3 py-1 rounded-full border border-red-500/20">{error}</span></div>}
          </div>
        </div>
      </div>

      {/* Settings Dialog */}
      <AnimatePresence>
        {showSettings && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
             <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }} className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-zinc-900 border border-zinc-800 rounded-2xl p-6 shadow-2xl relative">
                <button onClick={() => setShowSettings(false)} className="absolute top-4 right-4 text-zinc-500 hover:text-zinc-300"><X size={20} /></button>
                <div className="mb-6 space-y-1">
                   <h2 className="text-xl font-semibold text-zinc-100">Environment & Custom APIs</h2>
                   <p className="text-sm text-zinc-400 leading-relaxed">Provide your credentials and endpoints. Progress is synced automatically using a private GitHub Gist.</p>
                </div>
                <form onSubmit={handleSaveSettings} className="space-y-4">
                   <div className="space-y-2">
                      <label className="text-xs font-semibold text-zinc-500 uppercase tracking-wider block">Gemini API Keys</label>
                      <input 
                         type="password" value={keysInput} onChange={e => setKeysInput(e.target.value)} 
                         className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm text-zinc-200 outline-none focus:border-orange-500 transition-colors"
                         placeholder="AIzaSy... (Comma separated if multiple)"
                      />
                   </div>
                   <div className="space-y-2">
                       <label className="text-xs font-semibold text-zinc-500 uppercase tracking-wider flex items-center gap-2">
                          <Github size={14} /> Github Pac Token
                       </label>
                       <input 
                         type="password" value={ghTokenInput} onChange={e => setGhTokenInput(e.target.value)} 
                         className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm text-zinc-200 outline-none focus:border-orange-500 transition-colors"
                         placeholder="ghp_..."
                       />
                       <a href="https://github.com/settings/tokens/new?scopes=gist&description=AI%20Studio%20Video%20Chat" target="_blank" rel="noreferrer" className="text-[10px] text-orange-500 hover:text-orange-400 hover:underline block mt-1">
                          Generate a token here (requires 'gist' scope)
                       </a>
                   </div>
                   <div className="space-y-2">
                      <label className="text-xs font-semibold text-zinc-500 uppercase tracking-wider block">Cloudflare Image Workers</label>
                      <input 
                         type="text" value={cfUrlsInput} onChange={e => setCfUrlsInput(e.target.value)} 
                         className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm text-zinc-200 outline-none focus:border-orange-500 transition-colors"
                         placeholder="https://flux..., https://flux2..."
                      />
                   </div>
                   <button type="submit" className="w-full bg-zinc-100 text-zinc-900 font-semibold text-sm rounded-xl py-3 hover:bg-white transition-colors mt-2 shadow-lg">Save & Connect</button>
                </form>
             </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

