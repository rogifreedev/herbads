import "server-only";
import { open } from "node:fs/promises";
import { driveRequest, fetchDriveMetadata } from "@/lib/google-drive-auth";
import { fetchDriveDownload } from "@/lib/batch-drive-download";
import { MAX_BATCH_FILES, mediaPlacement } from "@/lib/batch-launch-plan";
import { MAX_SOURCE_IMAGE_BYTES, MAX_TRANSFER_BYTES, MAX_VIDEO_BYTES } from "@/lib/batch-media-limits";
import { maxCropSourceBytes } from "@/lib/batch-placements";
import type { BatchMediaFile } from "@/lib/batch-launch-types";

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  imageMediaMetadata?: { width?: number; height?: number };
  videoMediaMetadata?: { width?: number; height?: number };
  capabilities?: { canDownload?: boolean };
};

async function missingFileSize(file: DriveFile, path: string, clientId?: string) {
  const { url, headers } = await driveRequest(file.id, clientId);
  url.searchParams.set("alt", "media");
  const response = await fetchDriveDownload(url, path, "bytes=0-0", 10000, headers);
  try {
    const range = /^bytes 0-0\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "");
    const size =
      response.status === 206 && range
        ? Number(range[1])
        : response.status === 200 && !response.headers.get("Content-Encoding")
          ? Number(response.headers.get("Content-Length"))
          : NaN;
    if (!Number.isSafeInteger(size) || size <= 0)
      throw new Error(`Drive liefert keine gueltige Dateigroesse: ${path}. Bitte die Datei in Drive pruefen.`);
    return size;
  } finally {
    // Even if Range is ignored, never buffer the file merely to discover its size.
    await response.body?.cancel();
  }
}

export async function listBatchMedia(rootId: string, clientId?: string) {
  const files: BatchMediaFile[] = [];
  const ignoredFiles: string[] = [];
  const queue = [{ id: rootId, path: "", depth: 0 }];
  const seen = new Set<string>();
  while (queue.length) {
    const folder = queue.shift()!;
    if (seen.has(folder.id)) continue;
    seen.add(folder.id);
    if (seen.size > 150 || folder.depth > 8)
      throw new Error("Der Batch enthaelt zu viele Unterordner. Bitte einen konkreten Batch-Ordner auswaehlen.");
    let pageToken: string | undefined;
    do {
      const { url, headers } = await driveRequest(undefined, clientId);
      url.searchParams.set("q", `'${folder.id.replace(/'/g, "\\'")}' in parents and trashed = false`);
      url.searchParams.set(
        "fields",
        "nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,capabilities(canDownload),imageMediaMetadata(width,height),videoMediaMetadata(width,height))"
      );
      url.searchParams.set("pageSize", "100");
      url.searchParams.set("includeItemsFromAllDrives", "true");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const data = await fetchDriveMetadata<{
        files?: DriveFile[];
        nextPageToken?: string;
      }>(url, headers);
      for (const file of data.files ?? []) {
        const path = folder.path ? `${folder.path}/${file.name}` : file.name;
        if (file.mimeType === "application/vnd.google-apps.folder") {
          queue.push({ id: file.id, path, depth: folder.depth + 1 });
          continue;
        }
        const kind = ["image/jpeg", "image/png"].includes(file.mimeType)
          ? "image"
          : ["video/mp4", "video/quicktime"].includes(file.mimeType)
            ? "video"
            : null;
        if (!kind || file.capabilities?.canDownload === false) {
          ignoredFiles.push(path);
          continue;
        }
        let size = Number(file.size);
        if (!Number.isSafeInteger(size) || size <= 0) size = await missingFileSize(file, path, clientId);
        if (size > (kind === "image" ? MAX_SOURCE_IMAGE_BYTES : MAX_VIDEO_BYTES))
          throw new Error(
            `${kind === "image" ? "Bild" : "Video"} zu gross: ${path} (${Math.ceil(size / 1_000_000)} MB). Maximal ${kind === "image" ? "200 MB pro Bild" : "4 GiB pro Video"}.`
          );
        const dimensions = kind === "image" ? file.imageMediaMetadata : file.videoMediaMetadata;
        const width = dimensions?.width ?? null;
        const height = dimensions?.height ?? null;
        files.push({
          id: file.id,
          name: file.name,
          path,
          mimeType: file.mimeType,
          size,
          width,
          height,
          kind,
          placement: mediaPlacement(width, height),
          thumbnailUrl: file.thumbnailLink ?? null,
          modifiedTime: file.modifiedTime ?? ""
        });
        if (files.length > MAX_BATCH_FILES) throw new Error(`Maximal ${MAX_BATCH_FILES} Mediendateien pro Batch.`);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  files.sort((a, b) => a.path.localeCompare(b.path, "de", { numeric: true }));
  return { files, ignoredFiles };
}

export async function downloadBatchMedia(file: BatchMediaFile, start = 0, end = file.size, clientId?: string) {
  const chunks: Uint8Array[] = [];
  await readDriveRange(file, start, end, MAX_TRANSFER_BYTES, clientId, async (value) => {
    chunks.push(value);
  });
  return Buffer.concat(chunks);
}

export async function downloadBatchImage(file: BatchMediaFile, destination: string, clientId?: string) {
  if (file.kind !== "image" || !["image/jpeg", "image/png"].includes(file.mimeType))
    throw new Error("Nur JPEG- und PNG-Bilder koennen vorbereitet werden.");
  await downloadToFile(file, destination, MAX_SOURCE_IMAGE_BYTES, clientId);
}

export async function downloadCropSource(file: BatchMediaFile, destination: string, clientId: string) {
  if (file.kind !== "video" || !["video/mp4", "video/quicktime"].includes(file.mimeType))
    throw new Error("Nur MP4- und MOV-Videos können zugeschnitten werden.");
  await downloadToFile(file, destination, maxCropSourceBytes, clientId);
}

async function downloadToFile(file: BatchMediaFile, destination: string, limit: number, clientId?: string) {
  const output = await open(destination, "wx");
  try {
    await readDriveRange(file, 0, file.size, limit, clientId, async (value) => {
      await output.writeFile(value);
    });
  } finally {
    await output.close();
  }
}

async function readDriveRange(
  file: BatchMediaFile,
  start: number,
  end: number,
  maxBytes: number,
  clientId: string | undefined,
  consume: (value: Uint8Array) => Promise<void>
) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > file.size ||
    end - start > maxBytes
  )
    throw new Error("Ungueltiger Upload-Abschnitt.");
  const { url, headers } = await driveRequest(file.id, clientId);
  url.searchParams.set("alt", "media");
  const response = await fetchDriveDownload(url, file.name, `bytes=${start}-${end - 1}`, 30_000, headers);
  if (response.status !== 206 && !(response.status === 200 && start === 0 && end === file.size)) {
    await response.body?.cancel();
    throw new Error(`Drive-Download fehlgeschlagen: ${file.name} (${response.status}).`);
  }
  if (response.status === 206 && response.headers.get("Content-Range") !== `bytes ${start}-${end - 1}/${file.size}`) {
    await response.body?.cancel();
    throw new Error("Drive lieferte einen falschen Dateiabschnitt. Die Datei wurde moeglicherweise geaendert.");
  }
  // Read with a hard limit even if Drive ignores Range or reports an incorrect Content-Length.
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Leere Drive-Antwort.");
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > end - start) throw new Error("Drive lieferte einen unerwartet grossen Dateiabschnitt.");
      await consume(value);
    }
  } finally {
    await reader.cancel();
  }
  if (total !== end - start) throw new Error("Drive-Download ist unvollstaendig.");
}
