/* 编辑层：PIN 验证 → 所见即所得编辑 → 图片/文件/集合管理 → 保存/撤销/预览/导出 */
(() => {
  "use strict";

  const appApi = window.TravelApp;
  const EDITOR_PIN = "6688";
  const EXPECTED_SERVER_VERSION = 10;
  const LOCAL_API_ORIGIN = `http://${"localhost:8321"}`;
  const apiUrl = (path) => location.protocol === "file:" ? `${LOCAL_API_ORIGIN}${path}` : path;
  let mode = "visitor";
  let history = [];
  let activeImagePath = "";
  let activeFileIndex = -1;
  let cropImage = null;
  let cropRatio = 16 / 9;
  let cropZoom = 1;
  let cropOffsetX = 0;
  let cropOffsetY = 0;
  let cropDrag = null;
  let cropDropDepth = 0;
  let videoCrop = { x: 50, y: 50, zoom: 1 };
  let videoCropDrag = null;
  let serverMode = false;
  let serverReady = false;
  let serverProbePromise = null;
  let autoSaveTimer = 0;
  let changeRevision = 0;
  let saveQueue = Promise.resolve();

  // 确认当前连接的是本项目的新版服务，避免 start.bat 复用旧进程后写错目录。
  function probeServer(force = false) {
    if (serverProbePromise && !force) return serverProbePromise;
    serverProbePromise = (async () => {
      try {
        const res = await fetch(apiUrl("/api/status"), { method: "GET", cache: "no-store" });
        const data = await res.json();
        serverMode = Boolean(
          res.ok && data.success && data.writable !== false &&
          Number(data.serverVersion) >= EXPECTED_SERVER_VERSION
        );
        if (!serverMode && res.ok) {
          console.warn(`[Editor] 服务版本过旧（需要 v${EXPECTED_SERVER_VERSION}），请重新运行 start.bat。`);
        }
      } catch {
        serverMode = false;
      }
      serverReady = true;
      window.editorServerMode = serverMode;
      if (serverMode) {
        console.log("[Editor] 项目自动保存已启用 — 媒体写入 assets/images/，内容写入 product-data.js");
      }
      return serverMode;
    })();
    return serverProbePromise;
  }

  probeServer();

  const collectionEditors = {
    experiences: { path: "experiences.items", section: "#experiences", container: "#experience-rail", card: ".experience-card", cardClass: "experience-card", label: "特色体验", minHeight: 420, dark: true },
    hotels: { path: "hotels.items", section: "#hotels", container: ".hotel-list", card: ".hotel-row", cardClass: "hotel-row", label: "住宿城市", minHeight: 140 },
    itinerary: { path: "itinerary", section: "#itinerary", container: "#daily-rail", card: ".day-card", cardClass: "day-card", label: "每日行程", minHeight: 560, dark: true },
    optionalTours: { path: "optionalTours.items", section: "#optional", container: ".optional-list", card: ".optional-row", cardClass: "optional-row", label: "自费项目", minHeight: 120 }
  };

  const editorUi = document.createElement("div");
  editorUi.innerHTML = `
    <div class="editor-toolbar" hidden>
      <div class="editor-status"><i></i><b>编辑模式</b><span>点击文字或图片直接修改</span></div>
      <div class="editor-actions">
        <button type="button" data-edit-action="save">保存</button>
        <button type="button" data-edit-action="undo">撤销</button>
        <button type="button" data-edit-action="preview">预览</button>
        <button type="button" data-edit-action="files">行程文件</button>
        <button type="button" data-edit-action="export">导出JSON</button>
        <button type="button" data-edit-action="reset">恢复初始</button>
        <button type="button" data-edit-action="exit" class="editor-exit">退出编辑</button>
      </div>
    </div>
    <dialog class="auth-dialog editor-dialog" id="editor-auth">
      <button class="dialog-close" type="button" aria-label="关闭">×</button>
      <p class="eyebrow dark">BUSINESS EDITOR</p>
      <h2>进入编辑模式</h2>
      <p>请输入编辑 PIN 以继续。该 PIN 仅用于本地防误触，不是线上安全认证。</p>
      <form method="dialog">
        <label>编辑 PIN<input type="password" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="请输入 PIN" /></label>
        <button type="submit" value="confirm">验证并进入</button>
      </form>
      <p class="auth-error" aria-live="polite"></p>
    </dialog>
    <dialog class="image-dialog editor-dialog" id="image-editor">
      <button class="dialog-close" type="button" aria-label="关闭">×</button>
      <header class="image-editor-heading">
        <p class="eyebrow dark">IMAGE EDITOR</p>
        <h2 data-media-dialog-title>调整展示画面</h2>
        <p data-media-dialog-copy>上传本地图片后，可在固定版位中拖动并缩放；使用 URL 时通过焦点控制展示位置。</p>
      </header>
      <div class="image-source-tabs" role="tablist" aria-label="图片来源">
        <button type="button" class="active" role="tab" aria-selected="true" data-image-source="local"><span>01</span>本地上传</button>
        <button type="button" role="tab" aria-selected="false" data-image-source="url"><span>02</span>图片 URL</button>
      </div>
      <section class="image-source-panel active" data-image-panel="local">
        <div class="local-upload-row">
          <div><b>裁切为当前版位</b><span data-crop-ratio>保持页面当前图片比例</span></div>
          <label class="image-upload-button"><span data-upload-label>选择图片</span><input type="file" accept="image/jpeg,image/png,image/webp" data-crop-input /></label>
        </div>
        <div class="crop-empty" data-crop-empty role="button" tabindex="0" aria-label="点击选择图片，或将图片拖入此处上传">
          <span>＋</span>
          <b>点击选择，或将图片拖入这里</b>
          <small>支持 JPG、PNG、WEBP；保存时会自动缩放并转换为 WebP。</small>
        </div>
        <div class="crop-workspace" data-crop-workspace hidden>
          <div class="crop-frame" data-crop-frame>
            <canvas tabindex="0" aria-label="图片裁切预览，可拖动调整位置"></canvas>
            <span class="crop-frame-hint">拖动画面调整展示区域</span>
          </div>
          <div class="crop-controls">
            <label><span>画面大小</span><input type="range" min="1" max="3" step="0.01" value="1" data-crop-zoom /></label>
            <button type="button" data-image-action="recenter">重新居中</button>
          </div>
        </div>
        <div class="video-crop-workspace" data-video-crop-workspace hidden>
          <div class="video-crop-frame" data-video-crop-frame tabindex="0" aria-label="桌面横版视频取景预览，可拖动调整位置">
            <video muted loop playsinline autoplay preload="metadata"></video>
            <span class="crop-frame-hint">拖动画面选择桌面横版展示位置</span>
          </div>
          <div class="crop-controls">
            <label><span>画面大小</span><input type="range" min="1" max="3" step="0.01" value="1" data-video-crop-zoom /></label>
            <button type="button" data-image-action="video-recenter">重新居中</button>
          </div>
          <small class="video-crop-note">这里只调整电脑端 16:9 取景；手机端始终保留完整竖版画面。</small>
        </div>
        <button type="button" class="image-primary" data-image-action="crop" disabled>使用这个画面</button>
        <button type="button" class="image-primary" data-image-action="video-crop" hidden>保存桌面取景</button>
      </section>
      <section class="image-source-panel" data-image-panel="url" hidden>
        <label>图片 URL<input type="url" placeholder="https://…" /></label>
        <label>展示焦点
          <select data-image-focus>
            <option value="center">居中</option>
            <option value="top">顶部</option>
            <option value="bottom">底部</option>
            <option value="left">左侧</option>
            <option value="right">右侧</option>
          </select>
        </label>
        <small class="url-note">URL 图片依赖网络，焦点决定图片在固定版位中的对齐方向。</small>
        <button type="button" class="image-primary" data-image-action="url">应用 URL</button>
      </section>
      <div class="image-meta-panel">
        <label>图片说明<input type="text" data-image-alt placeholder="简短描述图片内容，用于无障碍阅读" /></label>
        <div class="image-meta-actions">
          <button type="button" data-image-action="alt">仅更新说明</button>
          <button type="button" data-image-action="restore">恢复原图</button>
        </div>
      </div>
    </dialog>
    <dialog class="file-dialog editor-dialog" id="file-editor">
      <button class="dialog-close" type="button" aria-label="关闭">×</button>
      <p class="eyebrow dark">TRIP DOCUMENTS</p>
      <h2>管理行程文件</h2>
      <p>可一次上传多份 PDF、Word、Excel、PPT 或压缩包。PDF 与 DOCX 保存时会自动生成 WebP 页面预览，兼容手机与旧版浏览器。</p>
      <label class="upload-drop">新增一个或多个文件<input type="file" data-file-add multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip" /></label>
      <input type="file" data-file-replace hidden accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip" />
      <div class="file-editor-list" data-file-editor-list></div>
      <small class="image-warning">本地服务器未连接：上传的文件仅保存在当前浏览器中，换设备或清缓存后会丢失。</small>
    </dialog>
    <div class="preview-hint" hidden>访客预览 · 按 Esc 返回编辑</div>
  `;
  const editorChildren = Array.from(editorUi.children);
  editorChildren.forEach((child) => document.body.appendChild(child));

  const toolbar = document.querySelector(".editor-toolbar");
  const authDialog = document.querySelector("#editor-auth");
  const imageDialog = document.querySelector("#image-editor");
  const fileDialog = document.querySelector("#file-editor");
  const previewHint = document.querySelector(".preview-hint");

  function cloneState() {
    return structuredClone(appApi.getState());
  }

  function getByPath(object, path) {
    if (!path) return undefined;
    return path.split(".").reduce((value, key) => value?.[key], object);
  }

  function setEditorStatus(message) {
    const status = toolbar.querySelector(".editor-status span");
    if (status) status.textContent = message;
  }

  function clearUnsaved() {
    toolbar.classList.remove("unsaved");
    setEditorStatus("已自动保存到本地项目");
  }

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = window.setTimeout(() => {
      autoSaveTimer = 0;
      persistProjectData().catch(() => {});
    }, 650);
  }

  function markUnsaved() {
    changeRevision += 1;
    toolbar.classList.add("unsaved");
    setEditorStatus("正在自动保存…");
    scheduleAutoSave();
  }

  async function persistProjectData({ notify = false } = {}) {
    const revision = changeRevision;
    const stateSnapshot = cloneState();

    // 浏览器副本只作为断电/关闭页面时的应急备份；项目文件仍是正式数据源。
    appApi.save();
    const available = await probeServer(!serverMode);
    if (!available) {
      setEditorStatus("未连接新版 start.bat，仅暂存在当前浏览器");
      if (notify) appApi.showToast("未连接新版 start.bat，暂时无法写入项目文件");
      return false;
    }

    const write = async () => {
      const res = await fetch(apiUrl("/api/save-data"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(stateSnapshot)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "保存失败");

      // 记录浏览器副本对应的项目版本，直接打开 index.html 时不会再被旧缓存覆盖。
      if (data.savedAt && revision === changeRevision) {
        appApi.setPath("projectSavedAt", data.savedAt);
      }
      appApi.save();
      if (revision === changeRevision) clearUnsaved();
      if (notify) appApi.showToast("修改已写入项目文件，直接打开 index.html 也会生效");
      return true;
    };

    saveQueue = saveQueue.catch(() => {}).then(write);
    try {
      return await saveQueue;
    } catch (error) {
      toolbar.classList.add("unsaved");
      setEditorStatus("自动保存失败，请检查 start.bat");
      if (notify) appApi.showToast("保存失败: " + (error.message || "请导出 JSON 备份"));
      throw error;
    }
  }

  function snapshot() {
    history.push(cloneState());
    if (history.length > 30) history.shift();
  }

  function activateEditable() {
    if (mode !== "editing") return;
    document.querySelectorAll("[data-editable]").forEach((element) => {
      element.contentEditable = "plaintext-only";
      if (element.contentEditable !== "plaintext-only") element.contentEditable = "true";
      element.spellcheck = false;
      element.setAttribute("role", "textbox");
    });
    activateCollectionEditors();
  }

  function deactivateEditable() {
    document.querySelectorAll("[data-editable]").forEach((element) => {
      element.removeAttribute("contenteditable");
      element.removeAttribute("role");
    });
    document.querySelectorAll("[data-collection-editor]").forEach((element) => element.remove());
  }

  function activateCollectionEditors() {
    document.querySelectorAll("[data-collection-editor]").forEach((element) => element.remove());
    Object.entries(collectionEditors).forEach(([key, config]) => {
      const section = document.querySelector(config.section);
      if (!section) return;
      const items = getByPath(appApi.getState(), config.path) || [];
      const cards = [...section.querySelectorAll(config.card)].filter((card) => !card.classList.contains("collection-add-card"));
      cards.forEach((card, index) => {
        card.style.position = card.style.position || "relative";
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "collection-card-remove";
        remove.dataset.collectionEditor = key;
        remove.dataset.collectionAction = "remove";
        remove.dataset.collection = key;
        remove.dataset.index = String(index);
        remove.setAttribute("aria-label", `删除第 ${index + 1} 张${config.label}卡片`);
        remove.textContent = "−";
        card.appendChild(remove);
      });
      const container = section.querySelector(config.container);
      if (!container) return;
      const addCard = document.createElement("article");
      addCard.className = `${config.cardClass} collection-add-card${config.dark ? " on-dark" : ""}`;
      addCard.dataset.collectionEditor = key;
      const referenceHeight = cards.at(-1)?.getBoundingClientRect().height || config.minHeight;
      addCard.style.minHeight = `${Math.round(Math.min(referenceHeight, config.minHeight * 1.6))}px`;
      addCard.innerHTML = `
        <button type="button" class="collection-add-button" data-collection-action="add" data-collection="${key}" aria-label="新增一张${config.label}卡片">
          <span class="collection-add-icon" aria-hidden="true">＋</span>
          <b>新增${config.label}卡片</b>
          <small>当前 ${items.length} 张</small>
        </button>`;
      container.appendChild(addCard);
    });
  }

  function normalizeCollection(key, items) {
    if (key === "experiences") items.forEach((item, index) => { item.number = String(index + 1).padStart(2, "0"); });
    if (key === "itinerary") items.forEach((item, index) => { item.day = index + 1; });
    return items;
  }

  function placeholderImage() {
    return { src: "assets/images/card-placeholder.svg", alt: "待替换的图片占位图", focus: "center", kind: "placeholder", label: null, credit: null };
  }

  function blankCollectionCard(key, index) {
    if (key === "experiences") {
      return { id: `exp-${Date.now()}`, number: String(index + 1).padStart(2, "0"), title: "", text: "", image: placeholderImage() };
    }
    if (key === "hotels") {
      return { id: `hotel-${Date.now()}`, city: "", nights: "", level: "", names: [], images: [], note: "" };
    }
    if (key === "optionalTours") {
      return { id: `opt-${Date.now()}`, name: "", duration: "", price: "", desc: "" };
    }
    return {
      id: `day-${Date.now()}`, day: index + 1, route: "", title: "", summary: "",
      tags: [""], transport: "",
      meals: { breakfast: "", lunch: "", dinner: "" },
      accommodation: "", details: [], notes: [],
      image: placeholderImage()
    };
  }

  function addCollectionCard(key) {
    const config = collectionEditors[key];
    if (!config) return;
    const items = structuredClone(getByPath(appApi.getState(), config.path) || []);
    snapshot();
    items.push(blankCollectionCard(key, items.length));
    appApi.setPath(config.path, normalizeCollection(key, items));
    markUnsaved();
    appApi.render();
    requestAnimationFrame(() => {
      const cards = [...document.querySelectorAll(`${config.section} ${config.card}`)].filter((card) => !card.classList.contains("collection-add-card"));
      cards.at(-1)?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    });
    appApi.showToast(`已新增一张空白${config.label}卡片，请填写内容并替换占位图`);
  }

  function removeCollectionCard(key, index) {
    const config = collectionEditors[key];
    if (!config) return;
    const items = structuredClone(getByPath(appApi.getState(), config.path) || []);
    if (!items[index]) return;
    if (items.length <= 1) {
      appApi.showToast(`至少保留一张${config.label}卡片`);
      return;
    }
    snapshot();
    items.splice(index, 1);
    appApi.setPath(config.path, normalizeCollection(key, items));
    markUnsaved();
    appApi.render();
    appApi.showToast(`已删除一张${config.label}卡片，可使用"撤销"恢复`);
  }

  async function enterEditMode() {
    mode = "editing";
    document.body.classList.add("edit-mode");
    document.body.classList.remove("preview-mode");
    document.querySelectorAll("details.hotel-row").forEach((card) => { card.open = true; });
    toolbar.hidden = false;
    previewHint.hidden = true;
    activateEditable();
    await probeServer(!serverReady || !serverMode);
    setEditorStatus(serverMode ? "修改会自动写入本地项目" : "未连接新版 start.bat");
    appApi.showToast(serverMode
      ? "已进入编辑模式，图片、视频和文字会自动写入项目"
      : "已进入编辑模式，但未连接 start.bat，修改只能保存在当前浏览器");
  }

  function enterPreviewMode() {
    mode = "preview";
    document.body.classList.remove("edit-mode");
    document.body.classList.add("preview-mode");
    toolbar.hidden = true;
    previewHint.hidden = false;
    deactivateEditable();
    document.querySelectorAll("details.hotel-row").forEach((card, index) => { card.open = index === 0; });
    setTimeout(() => { if (mode === "preview") previewHint.hidden = true; }, 3200);
  }

  function exitEditMode() {
    mode = "visitor";
    document.body.classList.remove("edit-mode", "preview-mode");
    toolbar.hidden = true;
    previewHint.hidden = true;
    deactivateEditable();
    document.querySelectorAll("details.hotel-row").forEach((card, index) => { card.open = index === 0; });
    appApi.showToast("已返回访客模式");
  }

  function openAuth() {
    if (mode === "preview") { enterEditMode(); return; }
    if (mode === "editing") return;
    authDialog.querySelector("input").value = "";
    authDialog.querySelector(".auth-error").textContent = "";
    authDialog.showModal();
    setTimeout(() => authDialog.querySelector("input").focus(), 50);
  }

  async function saveChanges() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = 0;
    try { await persistProjectData({ notify: true }); } catch { /* 提示已显示 */ }
  }

  function undo() {
    const previous = history.pop();
    if (!previous) {
      appApi.showToast("没有可撤销的修改");
      return;
    }
    appApi.replaceState(previous);
    markUnsaved();
    appApi.showToast("已撤销上一步");
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(appApi.getState(), null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "nz-star-whale-product-data.json";
    link.click();
    URL.revokeObjectURL(url);
    appApi.showToast("产品数据已导出");
  }

  function resetData() {
    if (!confirm("恢复初始内容会清除当前浏览器中的已保存修改，是否继续？")) return;
    snapshot();
    appApi.clearSaved();
    appApi.replaceState(appApi.getOriginal());
    markUnsaved();
    appApi.showToast("已恢复初始内容，正在自动写入项目");
  }

  /* ---------- 图片编辑 ---------- */

  function switchImageSource(source) {
    imageDialog.querySelectorAll("[data-image-source]").forEach((button) => {
      const active = button.dataset.imageSource === source;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    imageDialog.querySelectorAll("[data-image-panel]").forEach((panel) => {
      const active = panel.dataset.imagePanel === source;
      panel.classList.toggle("active", active);
      panel.hidden = !active;
    });
  }

  function cropRatioLabel(ratio) {
    const presets = [[1, 1], [4, 3], [3, 2], [16, 9], [2, 3], [3, 4]];
    const match = presets.find(([width, height]) => Math.abs(ratio - width / height) < 0.06);
    return match ? `${match[0]}:${match[1]}` : `${ratio.toFixed(2)}:1`;
  }

  function decodeImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = src;
    });
  }

  function cropMetrics() {
    const canvas = imageDialog.querySelector(".crop-frame canvas");
    if (!cropImage) return null;
    const baseScale = Math.max(canvas.width / cropImage.naturalWidth, canvas.height / cropImage.naturalHeight);
    const drawWidth = cropImage.naturalWidth * baseScale * cropZoom;
    const drawHeight = cropImage.naturalHeight * baseScale * cropZoom;
    return { canvas, drawWidth, drawHeight };
  }

  function clampCropOffsets() {
    const metrics = cropMetrics();
    if (!metrics) return;
    const maxX = Math.max(0, (metrics.drawWidth - metrics.canvas.width) / 2);
    const maxY = Math.max(0, (metrics.drawHeight - metrics.canvas.height) / 2);
    cropOffsetX = Math.max(-maxX, Math.min(maxX, cropOffsetX));
    cropOffsetY = Math.max(-maxY, Math.min(maxY, cropOffsetY));
  }

  function renderCrop() {
    const metrics = cropMetrics();
    if (!metrics) return;
    clampCropOffsets();
    const { canvas, drawWidth, drawHeight } = metrics;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      cropImage,
      (canvas.width - drawWidth) / 2 + cropOffsetX,
      (canvas.height - drawHeight) / 2 + cropOffsetY,
      drawWidth,
      drawHeight
    );
  }

  function initializeCrop(image) {
    cropImage = image;
    cropZoom = 1;
    cropOffsetX = 0;
    cropOffsetY = 0;
    const canvas = imageDialog.querySelector(".crop-frame canvas");
    const maxSide = 1600;
    if (cropRatio >= 1) {
      canvas.width = maxSide;
      canvas.height = Math.max(1, Math.round(maxSide / cropRatio));
    } else {
      canvas.height = maxSide;
      canvas.width = Math.max(1, Math.round(maxSide * cropRatio));
    }
    canvas.style.aspectRatio = String(cropRatio);
    imageDialog.querySelector("[data-crop-zoom]").value = "1";
    imageDialog.querySelector("[data-crop-empty]").hidden = true;
    imageDialog.querySelector("[data-crop-workspace]").hidden = false;
    imageDialog.querySelector("[data-video-crop-workspace]").hidden = true;
    imageDialog.querySelector("[data-image-action='crop']").disabled = false;
    imageDialog.querySelector("[data-image-action='crop']").hidden = false;
    imageDialog.querySelector("[data-image-action='video-crop']").hidden = true;
    renderCrop();
  }

  async function prepareCropFile(file) {
    const isImageByType = file?.type?.startsWith("image/");
    const isImageByName = /\.(jpe?g|png|webp|gif|bmp)$/i.test(file?.name || "");
    if (!file || (!isImageByType && !isImageByName)) {
      appApi.showToast("请选择有效图片文件（JPG、PNG、WEBP）");
      return;
    }
    try {
      const image = await decodeImage(await readFile(file));
      initializeCrop(image);
    } catch (error) {
      appApi.showToast("图片读取失败，请换一张图片重试");
    }
  }

  function isVideoFile(file) {
    return Boolean(file && (file.type?.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(file.name || "")));
  }

  function isVideoSource(src = "") {
    return /^data:video\//i.test(src) || /\.(mp4|webm|mov|m4v)(?:[?#].*)?$/i.test(src);
  }

  function normalizeVideoCrop(value = {}) {
    const rawX = Number(value.x);
    const rawY = Number(value.y);
    const rawZoom = Number(value.zoom);
    const round = (number) => Math.round(number * 100) / 100;
    return {
      x: round(Math.max(0, Math.min(100, Number.isFinite(rawX) ? rawX : 50))),
      y: round(Math.max(0, Math.min(100, Number.isFinite(rawY) ? rawY : 50))),
      zoom: round(Math.max(1, Math.min(3, Number.isFinite(rawZoom) ? rawZoom : 1)))
    };
  }

  function renderVideoCrop() {
    const video = imageDialog.querySelector("[data-video-crop-frame] video");
    videoCrop = normalizeVideoCrop(videoCrop);
    video.style.objectPosition = `${videoCrop.x}% ${videoCrop.y}%`;
    video.style.transformOrigin = `${videoCrop.x}% ${videoCrop.y}%`;
    video.style.transform = `scale(${videoCrop.zoom})`;
    imageDialog.querySelector("[data-video-crop-zoom]").value = String(videoCrop.zoom);
  }

  function initializeVideoCrop(src, crop = {}) {
    const video = imageDialog.querySelector("[data-video-crop-frame] video");
    videoCrop = normalizeVideoCrop(crop);
    video.src = src;
    video.poster = appApi.getPath("hero.image.poster") || "";
    imageDialog.querySelector("[data-crop-empty]").hidden = true;
    imageDialog.querySelector("[data-crop-workspace]").hidden = true;
    imageDialog.querySelector("[data-image-action='crop']").hidden = true;
    imageDialog.querySelector("[data-video-crop-workspace]").hidden = false;
    imageDialog.querySelector("[data-image-action='video-crop']").hidden = false;
    renderVideoCrop();
    video.play().catch(() => {});
  }

  function applyVideoCrop() {
    const cropPath = imageDialog.dataset.videoCropPath || "hero.image.desktopCrop";
    snapshot();
    appApi.setPath(cropPath, normalizeVideoCrop(videoCrop));
    appApi.setPath("hero.image.mobileCrop", { x: 50, y: 50, zoom: 1 });
    if (imageDialog.dataset.altPath) {
      appApi.setPath(imageDialog.dataset.altPath, imageDialog.querySelector("[data-image-alt]").value.trim());
    }
    markUnsaved();
    imageDialog.close();
    appApi.render();
    appApi.showToast("桌面横版取景已保存，手机端继续显示完整竖版画面");
  }

  async function applyVideoFile(file) {
    if (!file || !isVideoFile(file) || activeImagePath !== "hero.image.src") {
      appApi.showToast("视频目前仅支持上传到页面主视觉，建议使用 MP4 或 WEBM");
      return;
    }
    snapshot();
    await probeServer(!serverMode);
    if (!serverMode) {
      appApi.showToast("视频压缩需要先运行 start.bat；当前文件未保存");
      return;
    }
    let mediaUrl;
    try {
      appApi.showToast("正在压缩视频，请保持页面打开…");
      const form = new FormData();
      form.append("file", file);
      const currentVideo = appApi.getPath(activeImagePath);
      const currentPoster = appApi.getPath("hero.image.poster");
      if (/^assets\/images\/[^/]+$/i.test(currentVideo || "")) form.append("replacePath", currentVideo);
      if (/^assets\/images\/[^/]+$/i.test(currentPoster || "")) form.append("posterReplacePath", currentPoster);
      const res = await fetch(apiUrl("/api/upload"), { method: "POST", body: form });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "上传失败");
      mediaUrl = data.path;
      if (data.posterPath) appApi.setPath("hero.image.poster", data.posterPath);
    } catch (error) {
      appApi.showToast("视频压缩或保存失败: " + error.message);
      return;
    }
    appApi.setPath(activeImagePath, mediaUrl);
    if (imageDialog.dataset.focusPath) appApi.setPath(imageDialog.dataset.focusPath, "center");
    if (imageDialog.dataset.altPath) {
      const description = imageDialog.querySelector("[data-image-alt]").value.trim() || file.name.replace(/\.[^.]+$/, "");
      appApi.setPath(imageDialog.dataset.altPath, description);
    }
    markUnsaved();
    initializeVideoCrop(mediaUrl, { x: 50, y: 50, zoom: 1 });
    appApi.showToast("视频已转为高清 MP4，请拖动并缩放选择桌面横版画面");
  }

  async function prepareMediaFile(file) {
    if (isVideoFile(file)) return applyVideoFile(file);
    return prepareCropFile(file);
  }

  async function applyCrop() {
    if (!cropImage) return;
    const canvas = imageDialog.querySelector(".crop-frame canvas");
    snapshot();
    await probeServer(!serverMode);
    let imageUrl;
    if (serverMode) {
      try {
        const blob = await new Promise((resolve, reject) => {
          if (!canvas.toBlob) {
            // 旧浏览器先导出 PNG，便携服务仍会转成 WebP。
            const dataUrl = canvas.toDataURL("image/png");
            const byteString = atob(dataUrl.split(",")[1]);
            const mimeString = dataUrl.split(",")[0].split(":")[1].split(";")[0];
            const ab = new ArrayBuffer(byteString.length);
            const ia = new Uint8Array(ab);
            for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
            resolve(new Blob([ab], { type: mimeString }));
            return;
          }
          canvas.toBlob((b) => {
            if (b) resolve(b);
            else reject(new Error("canvas 导出失败"));
          }, "image/png");
        });
        const form = new FormData();
        form.append("file", blob, "cropped-image.png");
        const currentImage = appApi.getPath(activeImagePath);
        if (/^assets\/images\/[^/]+$/i.test(currentImage || "")) form.append("replacePath", currentImage);
        const res = await fetch(apiUrl("/api/upload"), { method: "POST", body: form });
        const data = await res.json();
        if (data.success) {
          imageUrl = data.path;
        } else {
          throw new Error(data.error || "上传失败");
        }
      } catch (err) {
        appApi.showToast("图片服务器上传失败，已转为本地保存: " + err.message);
        imageUrl = canvas.toDataURL("image/webp", 0.82);
      }
    } else {
      imageUrl = canvas.toDataURL("image/webp", 0.82);
    }
    appApi.setPath(activeImagePath, imageUrl);
    if (imageDialog.dataset.focusPath) appApi.setPath(imageDialog.dataset.focusPath, "center");
    if (imageDialog.dataset.altPath) appApi.setPath(imageDialog.dataset.altPath, imageDialog.querySelector("[data-image-alt]").value.trim());
    markUnsaved();
    imageDialog.close();
    appApi.render();
    appApi.showToast(serverMode ? "图片已压缩为 WebP，正在自动写入项目" : "图片已转换为 WebP 并暂存在当前浏览器");
  }

  function openImageEditor(image) {
    activeImagePath = image.dataset.imagePath || "";
    if (!activeImagePath) return;
    const allowVideo = activeImagePath === "hero.image.src";
    const focus = appApi.getPath(image.dataset.focusPath) || "center";
    const bounds = image.getBoundingClientRect();
    const intendedRatio = Number(image.dataset.cropRatio);
    cropRatio = Number.isFinite(intendedRatio) && intendedRatio > 0
      ? intendedRatio
      : bounds.width > 0 && bounds.height > 0 ? bounds.width / bounds.height : 16 / 9;
    cropImage = null;
    cropZoom = 1;
    cropOffsetX = 0;
    cropOffsetY = 0;
    cropDropDepth = 0;
    imageDialog.querySelector("[data-crop-empty]").classList.remove("is-dragover");
    imageDialog.querySelector("[data-image-focus]").value = focus;
    imageDialog.querySelector("input[type='url']").value = "";
    const mediaInput = imageDialog.querySelector("[data-crop-input]");
    mediaInput.value = "";
    mediaInput.accept = allowVideo
      ? "image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime"
      : "image/jpeg,image/png,image/webp";
    imageDialog.querySelector("[data-upload-label]").textContent = allowVideo ? "选择图片 / 视频" : "选择图片";
    imageDialog.querySelector("[data-media-dialog-title]").textContent = allowVideo ? "调整主视觉图片或视频" : "调整展示画面";
    imageDialog.querySelector("[data-media-dialog-copy]").textContent = allowVideo
      ? "图片可裁切并保存为 WebP；视频会保留高清竖版，电脑端可拖动和缩放选择 16:9 取景。"
      : "上传本地图片后，可在固定版位中拖动并缩放；使用 URL 时通过焦点控制展示位置。";
    imageDialog.querySelector("[data-image-alt]").value = image.alt || image.getAttribute("aria-label") || "";
    const imgHint = imageDialog.querySelector("[data-crop-empty] small");
    if (imgHint) {
      imgHint.textContent = serverMode
        ? `本地服务器模式已启用：图片会转为 WebP，${allowVideo ? "视频会转为高清兼容 MP4，" : ""}并自动保存到 assets/images/。`
        : allowVideo
          ? "支持 JPG、PNG、WEBP、MP4、WEBM；视频压缩与永久保存需要运行 start.bat。"
          : "支持 JPG、PNG、WEBP；图片会缩放并转换为 WebP。";
    }
    imageDialog.querySelector("[data-crop-ratio]").textContent = `当前版位 ${cropRatioLabel(cropRatio)} · 拖动并缩放决定展示范围`;
    imageDialog.querySelector("[data-crop-empty]").hidden = false;
    imageDialog.querySelector("[data-crop-workspace]").hidden = true;
    imageDialog.querySelector("[data-video-crop-workspace]").hidden = true;
    imageDialog.querySelector("[data-image-action='crop']").disabled = true;
    imageDialog.querySelector("[data-image-action='crop']").hidden = false;
    imageDialog.querySelector("[data-image-action='video-crop']").hidden = true;
    imageDialog.dataset.focusPath = image.dataset.focusPath;
    imageDialog.dataset.altPath = image.dataset.altPath;
    imageDialog.dataset.videoCropPath = image.dataset.videoCropPath || "";
    switchImageSource("local");
    if (imageDialog.open) imageDialog.close();
    imageDialog.showModal();
    const currentSource = appApi.getPath(activeImagePath) || image.currentSrc || image.src || "";
    if (allowVideo && isVideoSource(currentSource)) {
      const cropPath = imageDialog.dataset.videoCropPath || "hero.image.desktopCrop";
      initializeVideoCrop(currentSource, appApi.getPath(cropPath) || {});
    }
  }

  /* ---------- 文件管理 ---------- */

  function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function fileLabel(name) {
    return name.replace(/\.[^.]+$/, "");
  }

  function fileNote(file, pageCount = null) {
    const extension = (file.name.split(".").pop() || "FILE").toUpperCase();
    const pages = ["PDF", "DOCX"].includes(extension) && pageCount ? ` · ${pageCount}页` : "";
    return `${extension}${pages} · ${formatFileSize(file.size)}`;
  }

  async function detectPdfPageCount(file) {
    const extension = (file.name.split(".").pop() || "").toLowerCase();
    if (extension !== "pdf" && file.type !== "application/pdf") return null;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoder = new TextDecoder("latin1");
      let source = "";
      const chunkSize = 65536;
      for (let index = 0; index < bytes.length; index += chunkSize) {
        source += decoder.decode(bytes.subarray(index, index + chunkSize), { stream: index + chunkSize < bytes.length });
      }
      const pageMarkers = source.match(/\/Type\s*\/Page\b/g)?.length || 0;
      if (pageMarkers) return pageMarkers;
      const counts = [...source.matchAll(/\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/g)].map((match) => Number(match[1]));
      return counts.length ? Math.max(...counts) : null;
    } catch (error) {
      return null;
    }
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function renderFileManager() {
    const list = fileDialog.querySelector("[data-file-editor-list]");
    const files = appApi.getState().downloads.files;
    list.innerHTML = "";
    if (!files.length) {
      const empty = document.createElement("p");
      empty.className = "empty-downloads";
      empty.textContent = "暂未上传行程文件";
      list.appendChild(empty);
      return;
    }
    files.forEach((file, index) => {
      const item = document.createElement("div");
      item.className = "file-editor-item";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      const note = document.createElement("small");
      title.textContent = file.name;
      note.textContent = file.note;
      copy.append(title, note);
      const actions = document.createElement("div");
      actions.className = "file-editor-actions";
      const replace = document.createElement("button");
      replace.type = "button";
      replace.dataset.fileAction = "replace";
      replace.dataset.index = String(index);
      replace.textContent = "替换";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.fileAction = "remove";
      remove.dataset.index = String(index);
      remove.textContent = "删除";
      actions.append(replace, remove);
      item.append(copy, actions);
      list.appendChild(item);
    });
  }

  function openFileEditor() {
    renderFileManager();
    fileDialog.querySelector("[data-file-add]").value = "";
    fileDialog.querySelector("[data-file-replace]").value = "";
    const hint = fileDialog.querySelector(".image-warning");
    if (hint) {
      hint.textContent = serverMode
        ? "本地服务器模式已启用：文件保存到 assets/files/；PDF 与 DOCX 会自动生成 WebP 页面预览。"
        : "本地服务器未连接：上传的文件仅保存在当前浏览器中，换设备或清缓存后会丢失。";
    }
    if (fileDialog.open) fileDialog.close();
    fileDialog.showModal();
  }

  async function deletePreviewAssets(previewPages, previewSrc = "") {
    const paths = Array.isArray(previewPages)
      ? previewPages.filter((path) => /^assets\/images\/.*-page-\d+.*\.webp$/i.test(path))
      : [];
    if (/^assets\/files\/.*-预览(?:_\d+)?\.pdf$/i.test(previewSrc)) paths.push(previewSrc);
    if (!serverMode || !paths.length) return;
    try {
      const response = await fetch(apiUrl("/api/delete-assets"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths })
      });
      const data = await response.json();
      if (!data.success) throw new Error(data.error || "预览页清理失败");
    } catch (error) {
      console.error("PDF preview cleanup failed", error);
      appApi.showToast("PDF 已移除，但旧预览图清理失败，请稍后重试");
    }
  }

  async function makeDownloadEntry(file, existing = {}) {
    let pageCount = await detectPdfPageCount(file);
    await probeServer(!serverMode);
    let src;
    let previewSrc = "";
    let previewPages = [];
    const entryId = existing.id || `file-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    if (serverMode) {
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch(apiUrl("/api/upload"), { method: "POST", body: form });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || "上传失败");
        src = data.path;
        let previewFile = /\.pdf$/i.test(file.name) ? file : null;
        if (data.previewPath) {
          previewSrc = data.previewPath;
          try {
            const previewResponse = await fetch(apiUrl("/" + data.previewPath.replace(/^\/+/, "")), { cache: "no-store" });
            if (!previewResponse.ok) throw new Error(`DOCX 预览文件读取失败（${previewResponse.status}）`);
            const previewBlob = await previewResponse.blob();
            previewFile = new File([previewBlob], data.previewName || "document-preview.pdf", { type: "application/pdf" });
          } catch (previewReadError) {
            previewFile = null;
            appApi.showToast("DOCX 已保存，但页面预览读取失败：" + previewReadError.message);
          }
        } else if (data.previewError) {
          appApi.showToast("DOCX 已保存，但无法生成页面预览：" + data.previewError);
        }
        if (previewFile) {
          try {
            appApi.showToast(`${previewSrc ? "DOCX" : "PDF"} 已保存，正在生成高清页面预览…`);
            const rendered = await appApi.buildPdfPreviewPages(previewFile, (page, total) => {
              appApi.showToast(`正在生成页面预览 ${page} / ${total}`);
            });
            pageCount = rendered.numPages || pageCount;
            const safePrefix = entryId.replace(/[^a-z0-9_-]+/gi, "-") || "pdf-preview";
            for (const page of rendered.pages) {
              const previewForm = new FormData();
              const previewName = `${safePrefix}-page-${String(page.pageNumber).padStart(2, "0")}.webp`;
              previewForm.append("file", page.blob, previewName);
              const previewResponse = await fetch(apiUrl("/api/upload"), { method: "POST", body: previewForm });
              const previewData = await previewResponse.json();
              if (!previewData.success) throw new Error(previewData.error || `第 ${page.pageNumber} 页上传失败`);
              previewPages.push(previewData.path);
            }
          } catch (previewError) {
            await deletePreviewAssets(previewPages);
            previewPages = [];
            appApi.showToast("PDF 已保存，但页面预览生成失败：" + (previewError.message || "未知错误"));
            console.error("PDF preview generation failed", previewError);
          }
        }
      } catch (err) {
        appApi.showToast("服务器上传失败，已转为浏览器临时保存: " + err.message);
        src = await readFile(file);
      }
    } else {
      src = await readFile(file);
    }
    return {
      id: entryId,
      name: file.name,
      label: fileLabel(file.name),
      note: fileNote(file, pageCount),
      src,
      type: file.type || "application/octet-stream",
      ...(previewSrc ? { previewSrc, previewType: "application/pdf" } : {}),
      previewPages
    };
  }

  async function addFiles(fileList) {
    const selected = [...fileList];
    if (!selected.length) return;
    snapshot();
    try {
      const additions = [];
      for (const file of selected) additions.push(await makeDownloadEntry(file));
      appApi.setPath("downloads.files", [...appApi.getState().downloads.files, ...additions]);
      markUnsaved();
      appApi.render();
      renderFileManager();
      appApi.showToast(`已添加 ${additions.length} 份文件，正在自动写入项目`);
    } catch (error) {
      appApi.showToast("文件读取失败，请重试");
    }
  }

  async function replaceFile(file) {
    if (!file || activeFileIndex < 0) return;
    snapshot();
    try {
      const files = [...appApi.getState().downloads.files];
      const previous = files[activeFileIndex];
      files[activeFileIndex] = await makeDownloadEntry(file, previous);
      await deletePreviewAssets(previous?.previewPages, previous?.previewSrc);
      appApi.setPath("downloads.files", files);
      markUnsaved();
      appApi.render();
      renderFileManager();
      appApi.showToast("行程文件已替换，正在自动写入项目");
    } catch (error) {
      appApi.showToast("文件替换失败，请重试");
    }
  }

  /* ---------- 事件绑定 ---------- */

  authDialog.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const pin = authDialog.querySelector("input").value.trim();
    if (pin !== EDITOR_PIN) {
      authDialog.querySelector(".auth-error").textContent = "PIN 不正确，请重试。";
      return;
    }
    authDialog.close();
    enterEditMode();
  });

  document.querySelectorAll(".editor-dialog .dialog-close").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog").close());
  });

  toolbar.addEventListener("click", (event) => {
    const action = event.target.closest("[data-edit-action]")?.dataset.editAction;
    if (action === "save") saveChanges();
    if (action === "undo") undo();
    if (action === "preview") enterPreviewMode();
    if (action === "files") openFileEditor();
    if (action === "export") exportJson();
    if (action === "reset") resetData();
    if (action === "exit") exitEditMode();
  });

  document.querySelector("#app").addEventListener("click", (event) => {
    if (mode !== "editing") return;
    const control = event.target.closest("[data-collection-action]");
    if (!control) return;
    event.preventDefault();
    event.stopPropagation();
    if (control.dataset.collectionAction === "add") addCollectionCard(control.dataset.collection);
    if (control.dataset.collectionAction === "remove") removeCollectionCard(control.dataset.collection, Number(control.dataset.index));
  });

  imageDialog.querySelector(".image-source-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-image-source]");
    if (button) switchImageSource(button.dataset.imageSource);
  });
  const cropInput = imageDialog.querySelector("[data-crop-input]");
  const cropDropZone = imageDialog.querySelector("[data-crop-empty]");
  cropInput.addEventListener("change", (event) => prepareMediaFile(event.target.files[0]));
  cropDropZone.addEventListener("click", () => cropInput.click());
  cropDropZone.addEventListener("keydown", (event) => {
    if (!["Enter", " "].includes(event.key)) return;
    event.preventDefault();
    cropInput.click();
  });
  cropDropZone.addEventListener("dragenter", (event) => {
    event.preventDefault();
    event.stopPropagation();
    cropDropDepth += 1;
    cropDropZone.classList.add("is-dragover");
  });
  cropDropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  cropDropZone.addEventListener("dragleave", (event) => {
    event.preventDefault();
    event.stopPropagation();
    cropDropDepth = Math.max(0, cropDropDepth - 1);
    if (cropDropDepth === 0) cropDropZone.classList.remove("is-dragover");
  });
  cropDropZone.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();
    cropDropDepth = 0;
    cropDropZone.classList.remove("is-dragover");
    prepareMediaFile(event.dataTransfer?.files?.[0]);
  });
  imageDialog.querySelector("[data-crop-zoom]").addEventListener("input", (event) => {
    cropZoom = Number(event.target.value);
    renderCrop();
  });
  imageDialog.querySelector("[data-image-action='recenter']").addEventListener("click", () => {
    cropOffsetX = 0;
    cropOffsetY = 0;
    cropZoom = 1;
    imageDialog.querySelector("[data-crop-zoom]").value = "1";
    renderCrop();
  });
  imageDialog.querySelector("[data-image-action='crop']").addEventListener("click", applyCrop);
  imageDialog.querySelector("[data-video-crop-zoom]").addEventListener("input", (event) => {
    videoCrop.zoom = Number(event.target.value);
    renderVideoCrop();
  });
  imageDialog.querySelector("[data-image-action='video-recenter']").addEventListener("click", () => {
    videoCrop = { x: 50, y: 50, zoom: 1 };
    renderVideoCrop();
  });
  imageDialog.querySelector("[data-image-action='video-crop']").addEventListener("click", applyVideoCrop);

  const videoCropFrame = imageDialog.querySelector("[data-video-crop-frame]");
  videoCropFrame.addEventListener("pointerdown", (event) => {
    videoCropDrag = { x: event.clientX, y: event.clientY, crop: { ...videoCrop } };
    videoCropFrame.classList.add("dragging");
    videoCropFrame.setPointerCapture(event.pointerId);
  });
  videoCropFrame.addEventListener("pointermove", (event) => {
    if (!videoCropDrag) return;
    const bounds = videoCropFrame.getBoundingClientRect();
    videoCrop.x = videoCropDrag.crop.x - ((event.clientX - videoCropDrag.x) / Math.max(1, bounds.width)) * 100;
    videoCrop.y = videoCropDrag.crop.y - ((event.clientY - videoCropDrag.y) / Math.max(1, bounds.height)) * 100;
    renderVideoCrop();
  });
  const finishVideoCropDrag = () => {
    videoCropDrag = null;
    videoCropFrame.classList.remove("dragging");
  };
  videoCropFrame.addEventListener("pointerup", finishVideoCropDrag);
  videoCropFrame.addEventListener("pointercancel", finishVideoCropDrag);
  videoCropFrame.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 5 : 1;
    if (event.key === "ArrowLeft") videoCrop.x -= step;
    if (event.key === "ArrowRight") videoCrop.x += step;
    if (event.key === "ArrowUp") videoCrop.y -= step;
    if (event.key === "ArrowDown") videoCrop.y += step;
    renderVideoCrop();
  });

  const cropCanvas = imageDialog.querySelector(".crop-frame canvas");
  cropCanvas.addEventListener("pointerdown", (event) => {
    if (!cropImage) return;
    cropDrag = { x: event.clientX, y: event.clientY, offsetX: cropOffsetX, offsetY: cropOffsetY };
    cropCanvas.classList.add("dragging");
    cropCanvas.setPointerCapture(event.pointerId);
  });
  cropCanvas.addEventListener("pointermove", (event) => {
    if (!cropDrag) return;
    const scale = cropCanvas.width / cropCanvas.getBoundingClientRect().width;
    cropOffsetX = cropDrag.offsetX + (event.clientX - cropDrag.x) * scale;
    cropOffsetY = cropDrag.offsetY + (event.clientY - cropDrag.y) * scale;
    renderCrop();
  });
  const finishCropDrag = () => {
    cropDrag = null;
    cropCanvas.classList.remove("dragging");
  };
  cropCanvas.addEventListener("pointerup", finishCropDrag);
  cropCanvas.addEventListener("pointercancel", finishCropDrag);
  cropCanvas.addEventListener("keydown", (event) => {
    if (!cropImage || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 24 : 8;
    if (event.key === "ArrowLeft") cropOffsetX -= step;
    if (event.key === "ArrowRight") cropOffsetX += step;
    if (event.key === "ArrowUp") cropOffsetY -= step;
    if (event.key === "ArrowDown") cropOffsetY += step;
    renderCrop();
  });

  fileDialog.querySelector("[data-file-add]").addEventListener("change", (event) => addFiles(event.target.files));
  fileDialog.querySelector("[data-file-replace]").addEventListener("change", (event) => replaceFile(event.target.files[0]));
  fileDialog.querySelector("[data-file-editor-list]").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-file-action]");
    if (!button) return;
    const index = Number(button.dataset.index);
    if (button.dataset.fileAction === "replace") {
      activeFileIndex = index;
      fileDialog.querySelector("[data-file-replace]").click();
      return;
    }
    if (button.dataset.fileAction === "remove") {
      snapshot();
      const files = [...appApi.getState().downloads.files];
      const removed = files[index];
      files.splice(index, 1);
      appApi.setPath("downloads.files", files);
      markUnsaved();
      appApi.render();
      renderFileManager();
      await deletePreviewAssets(removed?.previewPages, removed?.previewSrc);
      appApi.showToast("下载文件及其旧预览图已移除，正在自动写入项目");
    }
  });

  imageDialog.querySelector("[data-image-action='url']").addEventListener("click", () => {
    const url = imageDialog.querySelector("input[type='url']").value.trim();
    const isValidUrl = /^https?:\/\//i.test(url) || url.startsWith("data:image/") || url.startsWith("data:video/") || url.startsWith("assets/") || url.startsWith("/") || url.startsWith("./");
    const isVideoUrl = url.startsWith("data:video/") || /\.(mp4|webm|mov|m4v)(?:[?#].*)?$/i.test(url);
    if (!url || !isValidUrl) {
      appApi.showToast("请输入有效的图片 / 视频 URL 或相对路径");
      return;
    }
    if (isVideoUrl && activeImagePath !== "hero.image.src") {
      appApi.showToast("视频目前仅支持用于页面主视觉");
      return;
    }
    snapshot();
    appApi.setPath(activeImagePath, url);
    if (imageDialog.dataset.focusPath) appApi.setPath(imageDialog.dataset.focusPath, imageDialog.querySelector("[data-image-focus]").value);
    if (imageDialog.dataset.altPath) appApi.setPath(imageDialog.dataset.altPath, imageDialog.querySelector("[data-image-alt]").value.trim());
    markUnsaved();
    if (isVideoUrl) {
      switchImageSource("local");
      initializeVideoCrop(url, appApi.getPath(imageDialog.dataset.videoCropPath || "hero.image.desktopCrop") || {});
      appApi.showToast("视频地址已应用，请继续选择桌面横版取景");
      return;
    }
    imageDialog.close();
    appApi.render();
    appApi.showToast("媒体 URL 已应用");
  });
  imageDialog.querySelector("[data-image-action='alt']").addEventListener("click", () => {
    snapshot();
    if (imageDialog.dataset.altPath) appApi.setPath(imageDialog.dataset.altPath, imageDialog.querySelector("[data-image-alt]").value.trim());
    markUnsaved();
    appApi.render();
    imageDialog.close();
    appApi.showToast("图片说明已更新");
  });
  imageDialog.querySelector("[data-image-action='restore']").addEventListener("click", () => {
    const original = getByPath(appApi.getOriginal(), activeImagePath);
    const originalFocus = getByPath(appApi.getOriginal(), imageDialog.dataset.focusPath);
    const originalAlt = getByPath(appApi.getOriginal(), imageDialog.dataset.altPath);
    const cropPath = imageDialog.dataset.videoCropPath;
    const originalVideoCrop = cropPath ? getByPath(appApi.getOriginal(), cropPath) : null;
    snapshot();
    appApi.setPath(activeImagePath, original);
    if (imageDialog.dataset.focusPath) appApi.setPath(imageDialog.dataset.focusPath, originalFocus || "center");
    if (imageDialog.dataset.altPath) appApi.setPath(imageDialog.dataset.altPath, originalAlt || "");
    if (cropPath) appApi.setPath(cropPath, originalVideoCrop || { x: 50, y: 50, zoom: 1 });
    markUnsaved();
    imageDialog.close();
    appApi.render();
    appApi.showToast("已恢复原图");
  });

  document.querySelector("#app").addEventListener("focusin", (event) => {
    if (mode === "editing" && event.target.matches("[data-editable]")) snapshot();
  });

  /* 酒店轮播在访客态拥有自己的点击链；编辑态提前截获图片，确保始终打开媒体编辑器。 */
  document.querySelector("#app").addEventListener("click", (event) => {
    if (mode !== "editing") return;
    const hotelImage = event.target.closest(".hotel-slide [data-image-path]");
    if (!hotelImage) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      openImageEditor(hotelImage);
    } catch (err) {
      console.error("[Editor] open hotel image editor failed:", err);
      appApi.showToast("打开酒店图片编辑器失败: " + err.message);
    }
  }, true);

  document.querySelector("#app").addEventListener("input", (event) => {
    if (mode !== "editing" || !event.target.matches("[data-editable]")) return;
    appApi.setPath(event.target.dataset.path, event.target.innerText.trim());
    markUnsaved();
  });

  document.querySelector("#app").addEventListener("paste", (event) => {
    if (mode !== "editing" || !event.target.matches("[data-editable]")) return;
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain");
    document.execCommand("insertText", false, text);
  });

  document.querySelector("#app").addEventListener("click", (event) => {
    if (mode !== "editing") return;
    const mediaTrigger = event.target.closest("[data-media-edit]");
    if (mediaTrigger) {
      event.preventDefault();
      const heroMedia = mediaTrigger.closest(".hero")?.querySelector("[data-image-path]");
      if (heroMedia) openImageEditor(heroMedia);
      return;
    }
    const downloadLink = event.target.closest(".document-card a");
    if (downloadLink) {
      event.preventDefault();
      if (!event.target.closest("[data-editable]")) openFileEditor();
      return;
    }
    const image = event.target.closest("[data-image-path]");
    if (image) {
      event.preventDefault();
      try {
        openImageEditor(image);
      } catch (err) {
        console.error("[Editor] openImageEditor failed:", err);
        appApi.showToast("打开图片编辑器失败: " + err.message);
      }
      return;
    }
    const container = event.target.closest(".day-visual, .experience-visual, .hero-visual, .closing-visual, .closing");
    if (container) {
      event.preventDefault();
      const img = container.querySelector("[data-image-path]");
      if (img) {
        try {
          openImageEditor(img);
        } catch (err) {
          console.error("[Editor] openImageEditor failed:", err);
          appApi.showToast("打开图片编辑器失败: " + err.message);
        }
      }
      return;
    }
  });

  document.querySelector("#app").addEventListener("dragover", (event) => {
    if (mode === "editing" && event.target.closest("[data-image-path], .day-visual, .experience-visual, .hero-visual, .closing")) {
      event.preventDefault();
    }
  });

  document.querySelector("#app").addEventListener("drop", async (event) => {
    if (mode !== "editing") return;
    const container = event.target.closest("[data-image-path], .day-visual, .experience-visual, .hero-visual, .closing");
    if (!container) return;
    event.preventDefault();
    const image = container.matches("img, video") ? container : container.querySelector("[data-image-path]");
    if (!image) return;
    openImageEditor(image);
    await prepareMediaFile(event.dataTransfer.files[0]);
  });

  document.addEventListener("travel:render", () => {
    if (mode === "editing") requestAnimationFrame(activateEditable);
  });

  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "e") {
      event.preventDefault();
      openAuth();
    }
    if (event.key === "Escape" && mode === "preview") enterEditMode();
  });
})();
