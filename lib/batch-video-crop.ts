import "server-only";
import { execFile } from "node:child_process";
import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpeg from "ffmpeg-static";
import { downloadCropSource } from "@/lib/batch-launch-drive";
import type { BatchMediaFile } from "@/lib/batch-launch-types";

const encode = promisify(execFile);

// Keep source pixels. 4:5 needs a width divisible by eight for even H.264 dimensions.
export function videoCropRect(file: BatchMediaFile, format: "portrait" | "square", offset: number) {
  const { width, height } = file;
  if (!width || !height || file.placement !== "story" || !Number.isInteger(offset) || offset < 0 || offset > 100)
    throw new Error("Ungültiges Video oder ungültiger Bildausschnitt.");
  const multiple = format === "portrait" ? 8 : 2;
  const w = width - width % multiple;
  const h = format === "portrait" ? w * 5 / 4 : w;
  if (w <= 0 || h > height) throw new Error("Video zu klein für den gewählten Zuschnitt.");
  return { w, h, x: Math.floor((width - w) / 2), y: Math.round((height - h) * offset / 100) };
}

export async function withCroppedVideo<T>(
  file: BatchMediaFile, format: "portrait" | "square", offset: number, clientId: string,
  upload: (source: Blob, name: string) => Promise<T>
) {
  const { w, h, x, y } = videoCropRect(file, format, offset);
  if (!ffmpeg) throw new Error("Videozuschnitt auf diesem Server nicht verfügbar.");
  const dir = await mkdtemp(join(tmpdir(), "herbads-crop-"));
  const input = join(dir, "drive.mov");
  const output = join(dir, "crop.mp4");
  // 300s worker: 30s dispatch window + 185s Drive/encode + 60s Meta + 25s overhead.
  const started = Date.now();
  const deadline = started + 185_000;
  try {
    await downloadCropSource(file, input, clientId);
    const encodingStarted = Date.now();
    if (encodingStarted >= deadline) throw new Error(`Zeitlimit beim Laden von ${file.name} aus Google Drive erreicht.`);
    try {
      await encode(ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-xerror",
        "-protocol_whitelist", "file", "-f", "mov", "-threads", "2", "-i", input,
        "-map", "0:V:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
        "-vf", `crop=w=${w}:h=${h}:x=${x}:y=${y}:exact=1,setsar=1`,
        "-c:v", "libx264", "-threads", "2", "-preset", "superfast", "-crf", "18",
        "-maxrate", "10M", "-bufsize", "20M",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", output
      ], { windowsHide: true, timeout: deadline - encodingStarted, killSignal: "SIGKILL",
        env: { NODE_ENV: process.env.NODE_ENV, SystemRoot: process.env.SystemRoot } });
    } catch (error) {
      const { code, killed, signal, stderr } = error as {
        code?: number | string; killed?: boolean; signal?: string; stderr?: string;
      };
      const timeout = killed && Date.now() >= deadline - 100;
      // Never log the full child process error (command line, paths or source metadata).
      const reason = timeout ? "timeout" : code === "ENOENT" || code === "EACCES" ? "binary" :
        stderr?.includes("No space left on device") ? "disk" : "encode";
      console.error("batch-video-crop", { reason, format, code, signal, bytes: file.size,
        downloadMs: encodingStarted - started, encodeMs: Date.now() - encodingStarted });
      if (reason === "timeout")
        throw new Error(`Videozuschnitt für ${file.name} hat das Zeitlimit von 185 Sekunden erreicht. Bitte ein kürzeres Video oder ein eigenes Feed-Video zuordnen.`);
      if (reason === "binary") throw new Error("Der Video-Encoder konnte auf dem Server nicht gestartet werden.");
      if (reason === "disk") throw new Error(`Zu wenig temporärer Speicher für den Zuschnitt von ${file.name}.`);
      throw new Error(`Videozuschnitt für ${file.name} fehlgeschlagen (FFmpeg ${code ?? signal ?? "unbekannt"}). Bitte die Videodatei prüfen.`);
    }
    const source = await openAsBlob(output, { type: "video/mp4" });
    if (!source.size) throw new Error("Der Videozuschnitt ist leer.");
    return await upload(source, `${file.name.replace(/\.[^.]+$/, "")}_${format === "square" ? "1x1" : "4x5"}.mp4`);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
