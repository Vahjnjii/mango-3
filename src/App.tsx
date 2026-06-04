import { useState, useRef, useEffect, FormEvent } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Send, Upload, Video, Loader2, Key, AlertCircle, RefreshCw, X, Download } from 'lucide-react';
import { GoogleGenAI } from "@google/genai";

const STORE_NAME = "projects";

// Basic DB helpers for IndexedDB
async function openProjectDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("VideoAppDB", 1);
    req.onupgradeneeded = (e: any) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = (e: any) => resolve(e.target.result);
    req.onerror = (e) => reject(e);
  });
}

async function saveLocalProject(project: any): Promise<void> {
  const db = await openProjectDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put({ ...project, timestamp: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = (e) => reject(e);
  });
}

export default function App() {
  const [dbProjects, setDbProjects] = useState<any[]>([]);
  const [script, setScript] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  const [apiKeys, setApiKeys] = useState<string[]>([]);
  const [keysInput, setKeysInput] = useState("");
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem('GEMINI_API_KEYS');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) setApiKeys(parsed);
      } catch (e) {
        setApiKeys([stored]);
      }
    }

    async function load() {
      try {
        const db = await openProjectDB();
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const res = req.result || [];
          res.sort((a, b) => b.createdAt - a.createdAt);
          setDbProjects(res);
        };
      } catch (e) {
        console.warn("DB load failed", e);
      }
    }
    load();
  }, []);

  useEffect(() => {
    const renderingProjects = dbProjects.filter(p => p.status === 'rendering');
    if (renderingProjects.length === 0) return;

    const interval = setInterval(async () => {
      let changed = false;
      const updatedProjects = await Promise.all(dbProjects.map(async (p) => {
        if (p.status === 'rendering') {
          try {
            const resp = await fetch(`/api/video/status?projectId=${p.id}`);
            if (resp.ok) {
              const data = await resp.json();
              if (data.status === 'ready') {
                changed = true;
                const newP = { ...p, status: 'ready', videoUrl: data.videoUrl };
                await saveLocalProject(newP);
                return newP;
              } else if (data.status === 'failed') {
                changed = true;
                const newP = { ...p, status: 'failed', statusText: data.statusText };
                await saveLocalProject(newP);
                return newP;
              } else {
                if (data.progress !== p.progress || data.statusText !== p.statusText) {
                  changed = true;
                  const newP = { ...p, progress: data.progress, statusText: data.statusText };
                  await saveLocalProject(newP);
                  return newP;
                }
              }
            }
          } catch(e) {}
        }
        return p;
      }));

      if (changed) {
        setDbProjects(updatedProjects);
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [dbProjects]);

  const handleSaveKeys = (e: FormEvent) => {
    e.preventDefault();
    const keys = keysInput.split(',').map(k => k.trim()).filter(Boolean);
    if (keys.length > 0) {
      setApiKeys(keys);
      localStorage.setItem('GEMINI_API_KEYS', JSON.stringify(keys));
      setShowSettings(false);
    }
  };

  const sanitizePrompt = (p: string) => {
    const restricted = ['blood', 'gore', 'naked', 'sexual', 'porn', 'violence', 'death', 'kill'];
    let sanitized = p.toLowerCase();
    restricted.forEach(word => {
      sanitized = sanitized.split(word).join('intense');
    });
    sanitized = sanitized.replace(/[^\w\s,]/gi, ' ');
    return sanitized.substring(0, 500); 
  };

  const blobToBase64 = async (blob: Blob): Promise<string> => {
    return new Promise((resolve) => {
       const reader = new FileReader();
       reader.onloadend = () => resolve(reader.result as string);
       reader.readAsDataURL(blob);
    });
  };

  const generateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!script.trim()) return;
    if (apiKeys.length === 0) {
      setShowSettings(true);
      return;
    }

    const textToUse = script;
    setScript("");
    setIsGenerating(true);
    setError(null);

    const newProjectId = `p-${Date.now()}`;
    const newProj = {
      id: newProjectId,
      script: textToUse,
      createdAt: Date.now(),
      status: 'rendering',
      progress: 0,
      statusText: 'Initializing cloud pipeline...'
    };
    
    setDbProjects(prev => [newProj, ...prev]);
    await saveLocalProject(newProj);

    const updateDB = async (updates: any) => {
      setDbProjects(prev => prev.map(p => p.id === newProjectId ? { ...p, ...updates } : p));
      const db = await openProjectDB();
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(newProjectId);
      req.onsuccess = () => {
        if (req.result) {
          store.put({ ...req.result, ...updates });
        }
      };
    };

    try {
      updateDB({ statusText: "Generating Voiceover (Gemini TTS)..." });
      const currentKey = apiKeys[Math.floor(Math.random() * apiKeys.length)];
      
      const ttsResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-exp:generateContent?key=${currentKey}`, {
         method: "POST",
         headers: { "Content-Type": "application/json" },
         body: JSON.stringify({
            contents: [{ parts: [{ text: textToUse }] }],
            generationConfig: {
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } } } // using Puck for dark/emotional tone
            }
         })
      });

      if (!ttsResp.ok) throw new Error("TTS Failed");
      const ttsData = await ttsResp.json();
      const audioB64 = ttsData?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData?.data;
      if (!audioB64) throw new Error("No audio returned");

      const rawAudioBase64 = `data:audio/mp3;base64,${audioB64}`;
      const audioBlob = await (await fetch(rawAudioBase64)).blob();
      const tempAudioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const audioBuf = await tempAudioCtx.decodeAudioData(await audioBlob.arrayBuffer());
      const audioDuration = audioBuf.duration;

      updateDB({ statusText: `Planning Scenes (${audioDuration.toFixed(1)}s)...` });

      const ai = new GoogleGenAI({ apiKey: currentKey });
      const planResponse = await ai.models.generateContent({
        model: "gemini-3.0-flash", // Use standard model
        contents: [{ role: "user", parts: [{ text: textToUse }] }],
        config: {
          systemInstruction: `You are a cinematic video producer. Divide the provided script into chronological segments. Target roughly 4-6 seconds per segment to match a total duration of ${audioDuration.toFixed(1)} seconds. Output JSON array containing objects with fields: {"timestamp": Number in seconds, "prompt": "Dark emotional psychological anime visual prompt without text", "text": "script fragment"}. Output ONLY a clean JSON array.`,
        }
      });

      let planText = planResponse.text || "";
      const jsonMatch = planText.match(/\[[\s\S]*\]/);
      if (jsonMatch) planText = jsonMatch[0];
      const parsedPlan = JSON.parse(planText);

      updateDB({ statusText: "Painting Scenes (Cloud Workers)..." });

      const PAUSE_DUR = 0.5;
      const WORD_DUR = 0.3;
      const baseDurations = parsedPlan.map((s: any) => (((s.text || "").split(/\s+/).length) * WORD_DUR) + PAUSE_DUR);
      const totalBaseDuration = baseDurations.reduce((a: any, b: any) => a + b, 0);
      const scale = audioDuration / (totalBaseDuration || 1);
      
      let runningTime = 0;
      const scenePlan = parsedPlan.map((s: any, i: number) => {
        const startTime = runningTime;
        runningTime += baseDurations[i] * scale;
        return { ...s, timestamp: startTime, prompt: sanitizePrompt(s.prompt || "") };
      });

      const backendScenes = [];
      const imageWorkers = [
        "https://flux1.shreevathsa2k27.workers.dev/",
        "https://flux.vaishakhaphotos2.workers.dev/"
      ];

      for (let i = 0; i < scenePlan.length; i++) {
         updateDB({ progress: Math.floor((i / scenePlan.length) * 30), statusText: `Painting Scene ${i+1}/${scenePlan.length}...` });
         const worker = imageWorkers[i % imageWorkers.length];
         
         const prompt = `Deeply dark psychological anime/manga style, heart-touching human vulnerability, cinematic composition, ${scenePlan[i].prompt}, masterpiece, expressive shadows, soulful atmosphere, no text.`;
         
         try {
           const imgRes = await fetch(worker, {
             method: "POST",
             headers: { "Content-Type": "application/json" },
             body: JSON.stringify({ prompt }),
             signal: AbortSignal.timeout(20000)
           });
           
           if (!imgRes.ok) throw new Error("Worker failed");
           const arrayBuffer = await imgRes.arrayBuffer();
           let uintArray = new Uint8Array(arrayBuffer);
           let finalB64 = "";

           if (uintArray[0] === 123) {
             const textData = new TextDecoder("utf-8").decode(uintArray);
             const json = JSON.parse(textData);
             const b64 = json.image || json.result?.image || json.img;
             finalB64 = b64.startsWith('data:') ? b64 : `data:image/jpeg;base64,${b64}`;
           } else {
             const blob = new Blob([arrayBuffer], { type: "image/jpeg" });
             finalB64 = await blobToBase64(blob);
           }

           backendScenes.push({
              timestamp: scenePlan[i].timestamp,
              prompt: scenePlan[i].prompt,
              text: scenePlan[i].text,
              imageUrl: finalB64
           });
         } catch(e) {
           console.error("Image gen failed for scene", i, e);
           // Fallback blank or duplicate previous if possible
           if (backendScenes.length > 0) {
             backendScenes.push({ ...scenePlan[i], imageUrl: backendScenes[backendScenes.length-1].imageUrl });
           } else {
             throw new Error("Failed to generate first scene image.");
           }
         }
      }

      updateDB({ statusText: "Submitting to Cloud FFmpeg Compiler...", progress: 35 });

      const res = await fetch('/api/video/render-backend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: newProjectId,
          script: textToUse,
          originalScript: textToUse,
          scenes: backendScenes,
          audioUrl: rawAudioBase64
        })
      });
      
      if (!res.ok) {
        throw new Error("Failed to start backend rendering.");
      }

      updateDB({ statusText: "FFmpeg Compiler Started..." });

    } catch (err: any) {
      console.error(err);
      updateDB({ status: "failed", statusText: `Error: ${err.message}` });
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="min-h-screen bg-black text-zinc-100 flex flex-col font-sans">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-zinc-950/80 backdrop-blur-md border-b border-zinc-900 px-4 h-14 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-orange-500/10 flex items-center justify-center">
            <Video className="w-4 h-4 text-orange-500" />
          </div>
          <h1 className="font-semibold text-zinc-100 tracking-tight">AI Video Chat Bot</h1>
        </div>
        <button onClick={() => setShowSettings(true)} className="p-2 text-zinc-400 hover:text-orange-500 transition-colors">
          <Key size={18} />
        </button>
      </header>

      {/* Main Chat Area */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6 pb-32">
        <div className="max-w-3xl mx-auto space-y-6">
          
          {dbProjects.length === 0 && !isGenerating && (
            <div className="flex flex-col items-center justify-center py-20 text-center space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
                <Video className="w-8 h-8 text-zinc-700" />
              </div>
              <div>
                <h2 className="text-xl font-medium text-zinc-300">No videos yet</h2>
                <p className="text-sm text-zinc-500 mt-1">Paste a story or script below to generate a video instantly.</p>
              </div>
            </div>
          )}

          {dbProjects.map((proj) => (
            <div key={proj.id} className="flex flex-col gap-2 mb-8">
              {/* User Message (The Script) */}
              <div className="self-end max-w-[85%] sm:max-w-[70%]">
                <div className="bg-zinc-800 rounded-2xl rounded-tr-sm px-4 py-3 text-sm text-zinc-200">
                  {proj.script}
                </div>
                <div className="text-[10px] text-zinc-500 text-right mt-1 px-1">
                 {new Date(proj.createdAt).toLocaleTimeString()}
                </div>
              </div>

              {/* Bot Response (The Video or Status) */}
              <div className="self-start max-w-[95%] sm:max-w-[70%]">
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl rounded-tl-sm overflow-hidden min-w-[280px]">
                  
                  {proj.status === 'ready' && proj.videoUrl ? (
                    <div className="flex flex-col">
                      <video 
                         src={proj.videoUrl} 
                         controls 
                         className="w-full aspect-[9/16] max-h-[60vh] object-contain bg-black"
                         playsInline
                      />
                      <div className="p-3 bg-zinc-950 flex justify-between items-center border-t border-zinc-800">
                        <span className="text-xs font-medium text-emerald-400">Video Complete</span>
                        <a href={proj.videoUrl} download={`video_${proj.id}.mp4`} className="text-xs flex items-center gap-1.5 text-zinc-300 hover:text-white bg-zinc-800 px-3 py-1.5 rounded-lg transition-colors">
                          <Download size={14} /> Download MP4
                        </a>
                      </div>
                    </div>
                  ) : proj.status === 'failed' ? (
                    <div className="p-4 flex flex-col items-center justify-center py-8 text-center bg-red-500/5">
                      <AlertCircle className="w-8 h-8 text-red-500 mb-2" />
                      <p className="text-sm font-medium text-red-400">Generation Failed</p>
                      <p className="text-xs text-red-500/70 mt-1 px-4">{proj.statusText}</p>
                    </div>
                  ) : (
                    <div className="p-6 flex flex-col items-center justify-center space-y-4">
                      <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
                      <div className="w-full space-y-2">
                        <div className="flex justify-between text-xs font-medium">
                          <span className="text-orange-400 animate-pulse">{proj.statusText || 'Rendering...'}</span>
                          <span className="text-zinc-500">{proj.progress || 0}%</span>
                        </div>
                        <div className="h-1.5 w-full bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
                          <motion.div 
                            className="h-full bg-orange-500 rounded-full"
                            initial={{ width: 0 }}
                            animate={{ width: `${proj.progress || 0}%` }}
                            transition={{ ease: "linear" }}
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

      {/* Input Bar */}
      <div className="fixed bottom-0 inset-x-0 p-4 bg-gradient-to-t from-black via-zinc-950 to-transparent">
        <div className="max-w-3xl mx-auto">
          <form 
            onSubmit={generateSubmit}
            className="flex items-end gap-2 bg-zinc-900 border border-zinc-800 rounded-2xl p-2 shadow-2xl relative"
          >
             <textarea
               value={script}
               onChange={(e) => setScript(e.target.value)}
               placeholder="Paste your video script here..."
               className="flex-1 max-h-[150px] min-h-[44px] bg-transparent resize-none outline-none text-sm text-zinc-100 px-3 py-3 placeholder:text-zinc-600"
               onKeyDown={(e) => {
                 if (e.key === 'Enter' && !e.shiftKey) {
                   e.preventDefault();
                   generateSubmit(e);
                 }
               }}
             />
             <button 
               type="submit"
               disabled={!script.trim() || isGenerating}
               className="h-11 w-11 shrink-0 rounded-xl bg-orange-500 text-white flex items-center justify-center disabled:opacity-50 disabled:bg-zinc-800 transition-colors"
             >
               {isGenerating ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
             </button>
          </form>
          {error && <p className="text-red-400 text-xs mt-2 text-center">{error}</p>}
        </div>
      </div>

      {/* Settings Modal */}
      <AnimatePresence>
        {showSettings && (
          <motion.div 
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ y: 20, scale: 0.95 }} animate={{ y: 0, scale: 1 }} exit={{ y: 20, scale: 0.95 }}
              className="w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-2xl p-6 shadow-2xl relative"
            >
              <button 
                onClick={() => setShowSettings(false)}
                className="absolute top-4 right-4 text-zinc-500 hover:text-zinc-300"
              >
                <X size={20} />
              </button>
              
              <div className="mb-6">
                <h2 className="text-xl font-semibold text-zinc-100 flex items-center gap-2">
                  <Key className="w-5 h-5 text-orange-500" /> API Access
                </h2>
                <p className="text-sm text-zinc-400 mt-1">Configure your Gemini API key to enable video generation.</p>
              </div>

              <form onSubmit={handleSaveKeys} className="space-y-4">
                <div className="space-y-1.5">
                   <label className="text-xs font-semibold text-zinc-400 uppercase tracking-wider block">Gemini API Key</label>
                   <input 
                     type="text"
                     value={keysInput}
                     onChange={(e) => setKeysInput(e.target.value)}
                     className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm text-zinc-200 outline-none focus:border-orange-500 transition-colors"
                     placeholder="AIzaSy..."
                   />
                </div>
                <button 
                  type="submit"
                  className="w-full bg-zinc-100 text-zinc-900 font-semibold text-sm rounded-xl py-3 hover:bg-white transition-colors mt-2"
                >
                  Save & Continue
                </button>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}
