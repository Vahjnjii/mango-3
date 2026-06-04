import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import multer from "multer";
import puppeteer from "puppeteer";
import ffmpeg from "fluent-ffmpeg";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import os from "os";

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

const tmpDir = os.tmpdir();
const upload = multer({ dest: path.join(tmpDir, "upload_") });

const DB_FILE = path.join(tmpDir, "projects_db.json");

function loadDB() {
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify({}));
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch (e) {
    return {};
  }
}

function saveDB(data: any) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  } catch (e) {}
}

async function saveFileFromSource(urlOrBase64: string, outPath: string) {
  if (urlOrBase64.startsWith("data:")) {
    const parts = urlOrBase64.split(";base64,");
    const buffer = Buffer.from((parts[1] || parts[0]).replace(/\s/g, ""), "base64");
    fs.writeFileSync(outPath, buffer);
  } else {
    const res = await fetch(urlOrBase64);
    if (!res.ok) throw new Error(`Download failed`);
    const buffer = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(outPath, buffer);
  }
}

function formatSRTTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  const pad = (n: number, z: number) => n.toString().padStart(z, "0");
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(ms, 3)}`;
}

async function renderVideoFFmpeg(projectId: string, script: string, originalScript: string, scenes: any[], audioUrl: string) {
  const db = loadDB();
  db[projectId] = { id: projectId, script, originalScript, scenes, audioUrl, status: "rendering", progress: 5, statusText: "Preparing assets...", createdAt: Date.now() };
  saveDB(db);

  try {
    const workDir = path.join(tmpDir, `proj_${projectId}`);
    if (!fs.existsSync(workDir)) fs.mkdirSync(workDir);

    const audioPath = path.join(workDir, "audio.wav");
    await saveFileFromSource(audioUrl, audioPath);

    let filterGraph = "";
    let concatInputs = "";
    
    // Process image inputs
    for (let i = 0; i < scenes.length; i++) {
        const sc = scenes[i];
        const imgPath = path.join(workDir, `img_${i}.jpg`);
        await saveFileFromSource(sc.imageUrl, imgPath);
        
        const nextTs = i < scenes.length - 1 ? scenes[i+1].timestamp : sc.timestamp + 6; 
        const durationSec = nextTs - sc.timestamp;
        const frames = Math.max(1, Math.ceil(durationSec * 30));
        
        const zSpeed = 0.1 / frames;
        filterGraph += `[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,zoompan=z='min(zoom+${zSpeed.toFixed(5)},1.5)':d=${frames}:s=1080x1920:fps=30[v${i}]; `;
        concatInputs += `[v${i}]`;
    }
    
    filterGraph += `${concatInputs}concat=n=${scenes.length}:v=1:a=0,format=yuv420p[vout]`;

    const outPath = path.join(tmpDir, `project_${projectId}_output.mp4`);

    const finalDb = loadDB();
    finalDb[projectId].statusText = "Rendering MP4 in Cloud...";
    finalDb[projectId].progress = 40;
    saveDB(finalDb);

    let cmd = ffmpeg();
    for (let i = 0; i < scenes.length; i++) {
        cmd = cmd.input(path.join(workDir, `img_${i}.jpg`));
    }
    cmd = cmd.input(audioPath);

    cmd.complexFilter(filterGraph, ['vout'])
        .outputOptions([
            "-map [vout]",
            `-map ${scenes.length}:a`,
            "-c:v libx264",
            "-preset fast",
            "-crf 23",
            "-movflags +faststart",
            "-c:a aac",
            "-b:a 128k",
            "-shortest"
        ])
        .on('progress', (prog) => {
            const percent = prog.percent ? Math.floor(prog.percent) : 50;
            const currentDb = loadDB();
            if(currentDb[projectId]) {
                currentDb[projectId].progress = 40 + Math.floor(percent * 0.5);
                currentDb[projectId].statusText = `Encoding: ${currentDb[projectId].progress}%`;
                saveDB(currentDb);
            }
        })
        .on('end', () => {
            const currentDb = loadDB();
            if(currentDb[projectId]) {
                currentDb[projectId].status = "ready";
                currentDb[projectId].statusText = "Completed!";
                currentDb[projectId].progress = 100;
                currentDb[projectId].videoUrl = `/api/video/download?projectId=${projectId}`;
                saveDB(currentDb);
            }
            fs.rmSync(workDir, { recursive: true, force: true });
        })
        .on('error', (err) => {
            console.error("FFmpeg Error:", err);
            const currentDb = loadDB();
            if(currentDb[projectId]) {
                currentDb[projectId].status = "failed";
                currentDb[projectId].statusText = `Render failed: ${err.message}`;
                saveDB(currentDb);
            }
            fs.rmSync(workDir, { recursive: true, force: true });
        })
        .save(outPath);

  } catch (err: any) {
    console.error("Backend render failed:", err);
    const finalDb = loadDB();
    if (finalDb[projectId]) {
      finalDb[projectId].status = "failed";
      finalDb[projectId].statusText = `Failed: ${err.message}`;
      saveDB(finalDb);
    }
  }
} // <REPLACEMENT_END_MARKER>

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "500mb" }));

  app.post("/api/video/render", upload.fields([{ name: "video", maxCount: 1 }, { name: "audio", maxCount: 1 }]), (req: any, res) => {
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const videoFile = files?.video?.[0];
    const audioFile = files?.audio?.[0];
    if (!videoFile) return res.status(400).json({ error: "No video" });

    const inputPath = videoFile.path;
    const outputPath = path.join(os.tmpdir(), `${videoFile.filename}.mp4`);
    let cmd = ffmpeg(inputPath);
    const opts = ["-c:v libx264", "-preset ultrafast", "-crf 23", "-vf scale=trunc(iw/2)*2:trunc(ih/2)*2", "-pix_fmt yuv420p", "-movflags +faststart"];

    if (audioFile) {
      cmd = cmd.input(audioFile.path);
      opts.push("-c:a aac", "-b:a 192k", "-map", "0:v:0", "-map", "1:a:0", "-shortest");
    } else {
      opts.push("-c:a copy");
    }

    cmd.outputOptions(opts).save(outputPath)
      .on("end", () => {
        res.download(outputPath, "final_video.mp4", () => {
          fs.unlink(inputPath, () => {});
          if (audioFile) fs.unlink(audioFile.path, () => {});
          fs.unlink(outputPath, () => {});
        });
      })
      .on("error", (err) => {
        res.status(500).json({ error: err.message });
        fs.unlink(inputPath, () => {});
        if (audioFile) fs.unlink(audioFile.path, () => {});
      });
  });

  // Background headless endpoints
  app.post("/api/video/render-backend", (req, res) => {
    const { projectId, script, originalScript, scenes, audioUrl } = req.body;
    if (!projectId || !scenes || !audioUrl) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    renderVideoFFmpeg(projectId, script, originalScript, scenes, audioUrl);
    return res.json({ success: true, status: "rendering", projectId });
  });

  // Target endpoint for the headless browser to deposit its compiled blob
  app.post("/api/video/upload-render", upload.single('video'), (req, res) => {
    const projectId = req.body.projectId;
    if (req.file && projectId) {
      const targetPath = path.join(os.tmpdir(), `project_${projectId}_output.mp4`);
      fs.renameSync(req.file.path, targetPath);
    }
    res.json({ success: true });
  });

  app.get("/api/video/status", (req, res) => {
    const { projectId } = req.query;
    if (!projectId) return res.status(400).json({ error: "Missing projectId" });
    const db = loadDB();
    const match = db[projectId as string];
    if (!match) return res.status(404).json({ error: "Not found" });
    return res.json(match);
  });

  app.get("/api/video/projects", (req, res) => {
    const db = loadDB();
    const list = Object.values(db).sort((a: any, b: any) => b.createdAt - a.createdAt);
    return res.json(list);
  });

  app.get("/api/video/download", (req, res) => {
    const { projectId } = req.query;
    if (!projectId) return res.status(400).json({ error: "Missing projectId" });
    const db = loadDB();
    const match = db[projectId as string];
    if (!match) return res.status(404).json({ error: "Not found" });
    const finalPath = path.join(os.tmpdir(), `project_${projectId}_output.mp4`);
    if (!fs.existsSync(finalPath)) return res.status(404).json({ error: "File not ready" });
    return res.download(finalPath, `flux_video_${projectId}.mp4`);
  });

  const distPath = path.join(process.cwd(), "dist");
  const isProd = process.env.NODE_ENV === "production" || fs.existsSync(path.join(distPath, "index.html"));
  
  if (!isProd) {
    const vite = await createViteServer({ server: { middlewareMode: true, allowedHosts: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distPath));
    app.get("*", (req, res) => { res.sendFile(path.join(distPath, "index.html")); });
  }

  const port = process.env.PORT || 3000;
  app.listen(port as number, "0.0.0.0", () => {
    console.log(`Server running on port ${port}`);
  });
}

startServer();
