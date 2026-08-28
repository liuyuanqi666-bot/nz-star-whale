/**
 * 本地轻量服务器 —— 让编辑模式的文件上传真正保存到本地磁盘
 *
 * 功能：
 * 1. 静态文件服务（托管整个网页）
 * 2. POST /api/upload   → 图片/视频保存到 assets/images/，下载文件保存到 assets/files/
 * 3. POST /api/save-data → 接收 JSON，覆盖 assets/js/product-data.js
 * 4. GET  /api/files    → 列出 assets/files/ 中的文件
 *
 * 用法：
 *   node server.js
 *   然后浏览器访问本机 8321 端口
 *
 * 其他设备访问（需在同一局域网）：
 *   http://<本机IP>:8321
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

const PORT = process.env.PORT || 8321;
const SERVER_VERSION = 7;
const LOCAL_HOSTNAME = "localhost";
const ROOT = path.join(__dirname, "..", "..");
const FILES_DIR = path.join(ROOT, "assets", "files");
const IMAGES_DIR = path.join(ROOT, "assets", "images");
const DATA_FILE = path.join(ROOT, "assets", "js", "product-data.js");
const INDEX_FILE = path.join(ROOT, "index.html");
const FFMPEG_FILE = path.join(ROOT, "runtime", "ffmpeg.exe");
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v", ".avi", ".mkv"]);

// 确保文件目录存在
if (!fs.existsSync(FILES_DIR)) {
  fs.mkdirSync(FILES_DIR, { recursive: true });
}
if (!fs.existsSync(IMAGES_DIR)) {
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME[ext] || "application/octet-stream";
}

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJSON(res, status, { success: false, error: message });
}

function parseMultipart(buffer, boundary) {
  const parts = [];
  const sep = Buffer.from("--" + boundary);
  let start = buffer.indexOf(sep);
  while (start !== -1) {
    const end = buffer.indexOf(sep, start + sep.length);
    const part = end !== -1 ? buffer.slice(start + sep.length, end) : buffer.slice(start + sep.length);
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd !== -1) {
      const header = part.slice(0, headerEnd).toString("utf8");
      const body = part.slice(headerEnd + 4);
      // Remove trailing \r\n before the next boundary
      const cleanBody = body.slice(0, -2);
      const nameMatch = header.match(/name="([^"]+)"/);
      const filenameMatch = header.match(/filename="([^"]+)"/);
      parts.push({
        name: nameMatch ? nameMatch[1] : "",
        filename: filenameMatch ? filenameMatch[1] : null,
        header,
        body: cleanBody,
      });
    }
    start = end;
  }
  return parts;
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function uniqueFilePath(directory, baseName, extension) {
  let finalName = `${baseName}${extension}`;
  let counter = 1;
  while (fs.existsSync(path.join(directory, finalName))) {
    finalName = `${baseName}_${counter}${extension}`;
    counter += 1;
  }
  return { finalName, filePath: path.join(directory, finalName) };
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(FFMPEG_FILE)) {
      reject(new Error("缺少 runtime/ffmpeg.exe，请重新复制完整便携包"));
      return;
    }
    const child = spawn(FFMPEG_FILE, args, { windowsHide: true });
    let diagnostics = "";
    child.stderr.on("data", (chunk) => {
      diagnostics = (diagnostics + chunk.toString("utf8")).slice(-12000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`媒体转码失败（FFmpeg ${code}）${diagnostics ? ": " + diagnostics.split(/\r?\n/).filter(Boolean).at(-1) : ""}`));
    });
  });
}

async function compressUploadedMedia(filePart, filename) {
  const sourceExtension = path.extname(filename).toLowerCase();
  const isImage = IMAGE_EXTENSIONS.has(sourceExtension);
  const isVideo = VIDEO_EXTENSIONS.has(sourceExtension);
  if (!isImage && !isVideo) return null;

  const safeBase = path.basename(filename, sourceExtension).replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "media";
  const outputExtension = isImage ? ".webp" : ".mp4";
  const output = uniqueFilePath(IMAGES_DIR, safeBase, outputExtension);
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nz-star-whale-media-"));
  const tempInput = path.join(tempDirectory, `input${sourceExtension || ".bin"}`);
  fs.writeFileSync(tempInput, filePart.body);

  const args = isImage
    ? [
        "-hide_banner", "-loglevel", "error", "-y", "-i", tempInput,
        "-vf", "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease",
        "-frames:v", "1", "-c:v", "libwebp", "-quality", "80", "-compression_level", "6",
        output.filePath,
      ]
    : [
        "-hide_banner", "-loglevel", "error", "-y", "-i", tempInput,
        "-map", "0:v:0", "-map", "0:a?", "-sn", "-map_metadata", "-1",
        "-vf", "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-c:v", "libx264", "-preset", "medium", "-crf", "28", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart",
        output.filePath,
      ];

  try {
    await runFfmpeg(args);
    const stat = fs.statSync(output.filePath);
    return {
      path: `assets/images/${output.finalName}`,
      name: output.finalName,
      size: stat.size,
      originalSize: filePart.body.length,
      compressed: true,
      mediaType: isImage ? "image" : "video",
    };
  } catch (error) {
    try { if (fs.existsSync(output.filePath)) fs.unlinkSync(output.filePath); } catch {}
    throw error;
  } finally {
    try { fs.rmSync(tempDirectory, { recursive: true, force: true }); } catch {}
  }
}

function isLocalEditorRequest(req) {
  const remoteAddress = (req.socket.remoteAddress || "").toLowerCase();
  const isLoopback = remoteAddress === "127.0.0.1" || remoteAddress === "::1" || remoteAddress === "::ffff:127.0.0.1";
  let hostname = "";
  try {
    hostname = new URL(`http://${req.headers.host || ""}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return isLoopback && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = decodeURIComponent(url.pathname);

  // CORS preflight
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  // API: status
  if (pathname === "/api/status" && req.method === "GET") {
    sendJSON(res, 200, {
      success: true,
      writable: isLocalEditorRequest(req),
      serverVersion: SERVER_VERSION,
      projectRoot: ROOT,
      mediaCompression: {
        images: fs.existsSync(FFMPEG_FILE),
        videos: fs.existsSync(FFMPEG_FILE),
        imageFormat: "webp",
        videoFormat: "mp4",
      },
    });
    return;
  }

  // API: upload
  if (pathname === "/api/upload" && req.method === "POST") {
    if (!isLocalEditorRequest(req)) {
      sendError(res, 403, "Editing is only allowed from this computer via localhost");
      return;
    }
    const contentType = req.headers["content-type"] || "";
    const boundaryMatch = contentType.match(/boundary=([^;\s]+)/);
    if (!boundaryMatch) {
      sendError(res, 400, "Missing multipart boundary");
      return;
    }
    const buffer = await readBody(req);
    const parts = parseMultipart(buffer, boundaryMatch[1]);
    const filePart = parts.find((p) => p.filename);
    if (!filePart || !filePart.body || filePart.body.length === 0) {
      sendError(res, 400, "No file uploaded");
      return;
    }

    // Sanitize filename
    let filename = path.basename(filePart.filename).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    if (!filename) filename = "upload.bin";
    const sourceExtension = path.extname(filename).toLowerCase();
    const isMedia = IMAGE_EXTENSIONS.has(sourceExtension) || VIDEO_EXTENSIONS.has(sourceExtension);
    if (isMedia) {
      try {
        const result = await compressUploadedMedia(filePart, filename);
        sendJSON(res, 200, { success: true, ...result });
        const savedPercent = result.originalSize > 0 ? Math.round((1 - result.size / result.originalSize) * 100) : 0;
        console.log("[MEDIA]", result.path, `(${(result.size / 1024).toFixed(1)} KB, ${savedPercent}% smaller)`);
      } catch (error) {
        sendError(res, 500, error.message || "媒体压缩失败");
      }
      return;
    }

    const targetDirectory = FILES_DIR;
    const relativeDirectory = targetDirectory === IMAGES_DIR ? "assets/images/" : "assets/files/";
    // Avoid overwrite by appending a sequence number if it exists.
    const ext = sourceExtension;
    const base = path.basename(filename, ext);
    let finalName = filename;
    let counter = 1;
    while (fs.existsSync(path.join(targetDirectory, finalName))) {
      finalName = `${base}_${counter}${ext}`;
      counter++;
    }

    const filePath = path.join(targetDirectory, finalName);
    fs.writeFileSync(filePath, filePart.body);
    const relativePath = relativeDirectory + finalName;

    sendJSON(res, 200, { success: true, path: relativePath, name: finalName, size: filePart.body.length });
    console.log("[UPLOAD]", relativePath, `(${(filePart.body.length / 1024).toFixed(1)} KB)`);
    return;
  }

  // API: delete generated PDF preview pages only. Ordinary site images are never eligible.
  if (pathname === "/api/delete-assets" && req.method === "POST") {
    if (!isLocalEditorRequest(req)) {
      sendError(res, 403, "Editing is only allowed from this computer via localhost");
      return;
    }
    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString("utf8"));
    } catch {
      sendError(res, 400, "Invalid JSON");
      return;
    }
    const requested = Array.isArray(payload?.paths) ? payload.paths : [];
    const deleted = [];
    const ignored = [];
    const imagesRoot = path.resolve(IMAGES_DIR) + path.sep;
    for (const value of requested) {
      const relativePath = String(value || "").replace(/\\/g, "/");
      if (!/^assets\/images\/.*-page-\d+.*\.webp$/i.test(relativePath)) {
        ignored.push(relativePath);
        continue;
      }
      const absolutePath = path.resolve(ROOT, relativePath);
      if (!absolutePath.toLowerCase().startsWith(imagesRoot.toLowerCase())) {
        ignored.push(relativePath);
        continue;
      }
      try {
        if (fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile()) fs.unlinkSync(absolutePath);
        deleted.push(relativePath);
      } catch (error) {
        sendError(res, 500, `Failed to delete preview asset: ${path.basename(relativePath)}`);
        return;
      }
    }
    sendJSON(res, 200, { success: true, deleted, ignored });
    if (deleted.length) console.log("[DELETE PDF PREVIEW]", deleted.length, "file(s)");
    return;
  }

  // API: save-data
  if (pathname === "/api/save-data" && req.method === "POST") {
    if (!isLocalEditorRequest(req)) {
      sendError(res, 403, "Editing is only allowed from this computer via localhost");
      return;
    }
    const buffer = await readBody(req);
    let json;
    try {
      json = JSON.parse(buffer.toString("utf8"));
    } catch {
      sendError(res, 400, "Invalid JSON");
      return;
    }
    if (!json || typeof json !== "object") {
      sendError(res, 400, "Invalid data");
      return;
    }
    json.projectSavedAt = new Date().toISOString();
    const jsContent = `/* ============================================================
 * 星赏鲸奇 · 新西兰南北岛12天 —— 产品事实数据层
 * 本文件由编辑模式自动保存生成，请勿手动修改格式。
 * ============================================================ */
window.TRAVEL_PRODUCT = ${JSON.stringify(json, null, 2)};
`;
    try {
      fs.writeFileSync(DATA_FILE, jsContent, "utf8");
      const dataVersion = Date.now();
      const indexHtml = fs.readFileSync(INDEX_FILE, "utf8").replace(
        /assets\/js\/product-data\.js\?v=[^"']+/,
        `assets/js/product-data.js?v=${dataVersion}`
      );
      fs.writeFileSync(INDEX_FILE, indexHtml, "utf8");
      sendJSON(res, 200, { success: true, message: "数据已保存", savedAt: json.projectSavedAt, dataVersion });
      console.log("[SAVE] product-data.js updated");
    } catch (err) {
      sendError(res, 500, err.message);
    }
    return;
  }

  // API: list files
  if (pathname === "/api/files" && req.method === "GET") {
    try {
      const files = fs.readdirSync(FILES_DIR).filter((f) => !f.startsWith("."));
      const list = files.map((f) => {
        const stat = fs.statSync(path.join(FILES_DIR, f));
        return { name: f, size: stat.size, mtime: stat.mtime.toISOString() };
      });
      sendJSON(res, 200, { success: true, writable: isLocalEditorRequest(req), files: list });
    } catch (err) {
      sendError(res, 500, err.message);
    }
    return;
  }

  // Static files
  let filePath = path.join(ROOT, pathname === "/" ? "index.html" : pathname);
  // Security: prevent directory traversal
  if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
    sendError(res, 403, "Forbidden");
    return;
  }

  try {
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      const indexFile = path.join(filePath, "index.html");
      if (fs.existsSync(indexFile)) {
        filePath = indexFile;
      } else {
        sendError(res, 403, "Directory listing disabled");
        return;
      }
    }
    const headers = {
      "Content-Type": mimeType(filePath),
      "Accept-Ranges": "bytes",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range",
    };
    if ([".html", ".js", ".mjs", ".css", ".pdf"].includes(path.extname(filePath).toLowerCase())) {
      headers["Cache-Control"] = "no-store, no-cache, must-revalidate";
      headers.Pragma = "no-cache";
    }
    const range = req.headers.range;

    if (range && !range.includes(",")) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      let start;
      let end;
      if (match) {
        if (match[1] === "" && match[2] !== "") {
          const suffixLength = Number(match[2]);
          start = Math.max(0, stat.size - suffixLength);
          end = stat.size - 1;
        } else {
          start = Number(match[1]);
          end = match[2] === "" ? stat.size - 1 : Number(match[2]);
        }
      }

      if (!match || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= stat.size) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }

      end = Math.min(end, stat.size - 1);
      headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
      headers["Content-Length"] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === "HEAD") {
        res.end();
      } else {
        fs.createReadStream(filePath, { start, end }).pipe(res);
      }
      return;
    }

    headers["Content-Length"] = stat.size;
    res.writeHead(200, headers);
    if (req.method === "HEAD") {
      res.end();
    } else {
      fs.createReadStream(filePath).pipe(res);
    }
  } catch {
    sendError(res, 404, "Not found");
  }
});

server.listen(PORT, () => {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name in interfaces) {
    for (const iface of interfaces[name]) {
      if (iface.family === "IPv4" && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  console.log(`\n========================================`);
  console.log(`  星赏鲸奇 · 本地编辑服务器已启动`);
  console.log(`========================================`);
  console.log(`\n本机访问: http://${LOCAL_HOSTNAME}:${PORT}`);
  if (ips.length) {
    console.log(`局域网访问:`);
    ips.forEach((ip) => console.log(`  http://${ip}:${PORT}`));
  }
  console.log(`\n图片/视频目录: ${IMAGES_DIR}`);
  console.log(`下载文件目录: ${FILES_DIR}`);
  console.log(`数据文件: ${DATA_FILE}`);
  console.log(`\n按 Ctrl+C 停止服务器\n`);
});
