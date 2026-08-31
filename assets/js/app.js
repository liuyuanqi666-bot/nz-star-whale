/* 渲染与交互层：读取数据 → 渲染模块 → 访客交互（导航/横滑/弹窗/分享/下载） */
(() => {
  "use strict";

  const STORAGE_KEY = "travel-page:nz-star-whale:editor-state";
  const STORAGE_VERSION = 1;
  const originalData = structuredClone(window.TRAVEL_PRODUCT);
  let state = normalizeState(loadState());
  let stopExperienceOrbit = null;
  let stopHotelCarousel = null;
  let stopRouteMarquees = null;

  const app = document.querySelector("#app");
  const appScriptUrl = document.currentScript?.src || location.href;
  const localServerOrigin = `http://${"localhost:8321"}/`;
  const pdfJsModuleUrl = location.protocol === "file:"
    ? new URL("assets/vendor/pdfjs/pdf.min.mjs", localServerOrigin).href
    : new URL("../vendor/pdfjs/pdf.min.mjs", appScriptUrl).href;
  const pdfJsWorkerUrl = location.protocol === "file:"
    ? new URL("assets/vendor/pdfjs/pdf.worker.min.mjs", localServerOrigin).href
    : new URL("../vendor/pdfjs/pdf.worker.min.mjs", appScriptUrl).href;
  const pdfJsCompatUrl = location.protocol === "file:"
    ? new URL("assets/vendor/pdfjs/pdf.compat.min.mjs", localServerOrigin).href
    : new URL("../vendor/pdfjs/pdf.compat.min.mjs", appScriptUrl).href;
  const pdfJsCompatWorkerUrl = location.protocol === "file:"
    ? new URL("assets/vendor/pdfjs/pdf.worker.compat.min.mjs", localServerOrigin).href
    : new URL("../vendor/pdfjs/pdf.worker.compat.min.mjs", appScriptUrl).href;
  let pdfJsPromise = null;
  let pdfJsCompatPromise = null;
  let activePdfLoadingTask = null;
  let activePdfDocument = null;
  let activePdfRenderTask = null;
  let pdfRenderToken = 0;
  let reopenDownloadDialogAfterPdf = false;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(originalData);
      const envelope = JSON.parse(raw);
      if (!envelope || typeof envelope !== "object" || !envelope.data) return structuredClone(originalData);
      if (envelope.storageVersion > STORAGE_VERSION) {
        console.warn("Saved data is newer than this page; ignoring saved version.");
        return structuredClone(originalData);
      }
      const projectSavedAt = Date.parse(originalData.projectSavedAt || "");
      const cachedProjectSavedAt = Date.parse(envelope.data.projectSavedAt || "");
      if (Number.isFinite(projectSavedAt) && (!Number.isFinite(cachedProjectSavedAt) || projectSavedAt > cachedProjectSavedAt)) {
        console.info("Project data is newer than the browser cache; using product-data.js.");
        return structuredClone(originalData);
      }
      if (envelope.schemaVersion !== originalData.schemaVersion) {
        return mergeData(originalData, envelope.data);
      }
      return mergeData(originalData, envelope.data);
    } catch (error) {
      console.warn("Saved product data could not be parsed; using defaults.", error);
      return structuredClone(originalData);
    }
  }

  /* 合并：数组整组替换，对象按键深合并 */
  function mergeData(base, saved) {
    if (saved === undefined || saved === null) return structuredClone(base);
    if (Array.isArray(base)) {
      if (!Array.isArray(saved)) return structuredClone(base);
      return saved.map((item, index) => (
        index < base.length ? mergeData(base[index], item) : structuredClone(item)
      ));
    }
    if (base && typeof base === "object") {
      const merged = {};
      Object.keys(base).forEach((key) => { merged[key] = mergeData(base[key], saved[key]); });
      Object.keys(saved).forEach((key) => {
        if (!(key in merged)) merged[key] = structuredClone(saved[key]);
      });
      return merged;
    }
    return saved;
  }

  function normalizeState(data) {
    const normalized = structuredClone(data);
    normalized.page.moduleOrder = structuredClone(originalData.page.moduleOrder);
    normalized.page.navigation = structuredClone(originalData.page.navigation);
    const savedPriceGroups = normalized.pricing.groups || [];
    const basePriceIds = new Set(originalData.pricing.groups.map((group) => group.id));
    const requiredPriceGroups = originalData.pricing.groups.map((baseGroup) => {
      const savedGroup = savedPriceGroups.find((group) => group.id === baseGroup.id);
      const savedDates = savedGroup?.dates || [];
      const baseDateIds = new Set(baseGroup.dates.map((date) => date.id));
      const dates = baseGroup.dates.map((baseDate) => ({
        ...structuredClone(baseDate),
        ...(savedDates.find((date) => date.id === baseDate.id) || {})
      }));
      savedDates.forEach((date) => {
        if (!baseDateIds.has(date.id) && date.status !== "sold-out") dates.push(structuredClone(date));
      });
      return {
        ...structuredClone(baseGroup),
        ...(savedGroup || {}),
        dates: dates.filter((date) => date.status !== "sold-out")
      };
    });
    const customPriceGroups = savedPriceGroups.filter((group) => (
      !basePriceIds.has(group.id) && group.id !== "tier-33800" &&
      (group.dates || []).some((date) => date.status !== "sold-out")
    )).map((group) => ({
      ...group,
      dates: group.dates.filter((date) => date.status !== "sold-out")
    }));
    normalized.pricing.groups = [...requiredPriceGroups, ...customPriceGroups];
    normalized.pricing.facts = [];
    normalized.pricing.note = "";
    normalized.sellingPoints.points = (normalized.sellingPoints.points || [])
      .filter((point) => point.id !== "sp-service");
    return normalized;
  }

  function escapeHtml(value = "") {
    return String(value).replace(/[&<>'"]/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
    })[char]);
  }

  function editable(path, value, tag = "span", className = "", id = "") {
    const idAttribute = id ? ` id="${escapeHtml(id)}"` : "";
    return `<${tag}${idAttribute} class="${className}" data-editable data-path="${path}" data-placeholder="点击填写">${escapeHtml(value ?? "")}</${tag}>`;
  }

  function imageMarkup(image, path, className = "", cropRatio = "", loading = "lazy") {
    if (!image || !image.src) return "";
    const ratioAttribute = cropRatio ? ` data-crop-ratio="${escapeHtml(cropRatio)}"` : "";
    return `<img class="${className} zoomable" src="${escapeHtml(image.src)}" alt="${escapeHtml(image.alt)}" style="object-position:${escapeHtml(image.focus || "center")}" data-image-path="${path}.src" data-alt-path="${path}.alt" data-focus-path="${path}.focus"${ratioAttribute} loading="${escapeHtml(loading)}" />`;
  }

  function isVideoSource(src = "") {
    return /^data:video\//i.test(src) || /\.(mp4|webm|mov|m4v)(?:[?#].*)?$/i.test(src);
  }

  function heroMediaMarkup(media, path) {
    if (!media || !media.src) return "";
    if (!isVideoSource(media.src)) return imageMarkup(media, path, "hero-image", 16 / 9);
    const crop = media.desktopCrop || {};
    const rawX = Number(crop.x);
    const rawY = Number(crop.y);
    const rawZoom = Number(crop.zoom);
    const cropX = Math.max(0, Math.min(100, Number.isFinite(rawX) ? rawX : 50));
    const cropY = Math.max(0, Math.min(100, Number.isFinite(rawY) ? rawY : 50));
    const cropZoom = Math.max(1, Math.min(3, Number.isFinite(rawZoom) ? rawZoom : 1));
    const cropStyle = `--hero-video-x:${cropX}%;--hero-video-y:${cropY}%;--hero-video-zoom:${cropZoom}`;
    const poster = media.poster ? ` poster="${escapeHtml(media.poster)}"` : "";
    return `<video class="hero-image hero-video" src="${escapeHtml(media.src)}"${poster} style="${cropStyle}" aria-label="${escapeHtml(media.alt || "旅行主视觉视频")}" data-image-path="${path}.src" data-alt-path="${path}.alt" data-focus-path="${path}.focus" data-video-crop-path="${path}.desktopCrop" data-crop-ratio="${16 / 9}" autoplay muted loop playsinline preload="metadata"></video>`;
  }

  function imageBadge(image) {
    if (!image || !image.label) return "";
    return `<span class="image-badge">${escapeHtml(image.label)}</span>`;
  }

  function serviceIconMarkup(name) {
    const icons = {
      plane: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M22 2 9.8 14.2M15 2l-7 7-5-2-2 2 6 4 4 6 2-2-2-5 7-7z"/></svg>',
      coach: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4" y="3" width="16" height="16" rx="3"/><path d="M4 11h16M8 7h8M7 19v2m10-2v2"/><circle cx="8" cy="15" r="1"/><circle cx="16" cy="15" r="1"/></svg>',
      hotel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 20V5h8v15M11 10h10v10M2 20h20M6 8h2m-2 4h2m-2 4h2m8-2h2"/></svg>',
      meal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 2v8m-3-8v5a3 3 0 0 0 6 0V2M6 10v12M16 2c3 3 3 8 0 11v9M16 2v11"/></svg>',
      ticket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 8a2 2 0 0 0 0 4v4h18v-4a2 2 0 0 0 0-4V4H3zM12 4v12"/></svg>',
      guide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5h5v9h-3l-3 3v-3h-1"/></svg>',
      shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 2 20 5v6c0 5-3.3 9-8 11-4.7-2-8-6-8-11V5z"/><path d="m8.5 12 2.2 2.2 4.8-5"/></svg>'
    };
    return icons[name] || icons.shield;
  }

  function dateStatusLabel(date) {
    if (date.status === "sold-out") return "售罄";
    return date.note || "";
  }

  function downloadFileMarkup(file, index, compact = false) {
    const label = compact
      ? `<strong>${escapeHtml(file.label)}</strong>`
      : editable(`downloads.files.${index}.label`, file.label, "strong");
    const note = compact
      ? `<small>${escapeHtml(file.note)}</small>`
      : editable(`downloads.files.${index}.note`, file.note, "small");
    const type = (file.name.split(".").pop() || "FILE").toUpperCase();
    return `
      <article class="document-card${compact ? " compact" : ""}" data-file-index="${index}">
        <div class="document-main">
          <span class="document-icon" aria-hidden="true">${escapeHtml(type)}</span>
          <span class="document-copy">${label}${note}</span>
        </div>
        <div class="document-actions">
          <button type="button" data-action="view-file" data-file-src="${escapeHtml(file.src)}" data-file-name="${escapeHtml(file.name)}" data-file-note="${escapeHtml(file.note)}">查看</button>
          <a href="${escapeHtml(file.src)}" download="${escapeHtml(file.name)}">下载</a>
        </div>
      </article>`;
  }

  /* ---------- 模块渲染器 ---------- */

  function renderHero() {
    const hero = state.hero;
    return `
      <section class="hero" id="top" data-section="hero">
        ${heroMediaMarkup(hero.image, "hero.image")}
        <button class="hero-media-edit" type="button" data-media-edit>更换主图 / 视频</button>
        <div class="hero-shade"></div>
        <div class="hero-content">
          ${editable("hero.eyebrow", hero.eyebrow, "p", "eyebrow")}
          ${editable("hero.title", hero.title, "h1")}
          ${editable("hero.subtitle", hero.subtitle, "p", "hero-subtitle")}
          ${editable("hero.promise", hero.promise, "p", "hero-promise")}
          <div class="tag-row">
            ${hero.tags.map((tag, index) => editable(`hero.tags.${index}`, tag)).join("")}
          </div>
          <a class="hero-cta" href="${escapeHtml(hero.primaryAction.target)}">${editable("hero.primaryAction.label", hero.primaryAction.label)}<span aria-hidden="true">↓</span></a>
        </div>
        ${imageBadge(hero.image)}
      </section>`;
  }

  function renderSnapshot() {
    return `
      <section class="snapshot" id="snapshot" data-section="snapshot">
        <div class="stat-grid">
          ${state.snapshot.map((item, index) => `
            <article>
              <strong>${editable(`snapshot.${index}.value`, item.value)}<small>${editable(`snapshot.${index}.unit`, item.unit)}</small></strong>
              ${editable(`snapshot.${index}.label`, item.label, "span")}
            </article>`).join("")}
        </div>
      </section>`;
  }

  function renderPricing() {
    const price = state.pricing;
    const tiers = price.groups.map((group, groupIndex) => ({ group, groupIndex }));
    const lowest = price.groups.reduce((best, group, index) => {
      const amount = parsePrice(group.price) || Infinity;
      return amount < best.amount ? { amount, group, index } : best;
    }, { amount: Infinity, group: price.groups[0], index: 0 });
    return `
      <section class="pricing section-light" id="pricing" data-section="pricing">
        <div class="pricing-timeline-layout">
          <aside class="pricing-summary">
            ${editable("pricing.eyebrow", price.eyebrow, "p", "eyebrow dark")}
            ${editable("pricing.title", price.title, "h2")}
            <div class="pricing-from">
              <span>¥</span>${editable(`pricing.groups.${lowest.index}.price`, formatPrice(lowest.group?.price), "strong")}
            </div>
            <p>最低价格 / 人起</p>
          </aside>
          <div class="price-tier-board" aria-label="按价格查看全部出发班期">
            ${tiers.map(({ group, groupIndex }) => `
              <article class="price-tier-card${groupIndex === lowest.index ? " is-lowest" : ""}" data-collection="pricing.groups" data-item-id="${escapeHtml(group.id)}">
                <header>
                  ${editable(`pricing.groups.${groupIndex}.label`, group.label, "small")}
                  <div><span>¥</span>${editable(`pricing.groups.${groupIndex}.price`, formatPrice(group.price), "strong")}</div>
                  <em>每人</em>
                </header>
                <div class="price-date-list${group.dates.length > 3 ? " has-scroll" : ""}">
                  ${group.dates.map((date, dateIndex) => ({ date, dateIndex }))
                    .sort((a, b) => dateSortValue(a.date.label) - dateSortValue(b.date.label))
                    .map(({ date, dateIndex }) => `
                      <div class="price-date-row ${date.status}">
                        ${editable(`pricing.groups.${groupIndex}.dates.${dateIndex}.label`, date.label, "b")}
                        ${dateStatusLabel(date)
                          ? editable(`pricing.groups.${groupIndex}.dates.${dateIndex}.note`, date.note, "span")
                          : "<span>可报名</span>"}
                      </div>`).join("")}
                </div>
              </article>`).join("")}
          </div>
        </div>
      </section>`;
  }

  function dateSortValue(label) {
    const match = String(label).match(/(\d{1,2})月(\d{1,2})日/);
    if (!match) return 9999;
    const month = Number(match[1]);
    const day = Number(match[2]);
    return (month < 6 ? month + 12 : month) * 100 + day;
  }

  function parsePrice(value) {
    return Number(String(value ?? "").replace(/,/g, ""));
  }

  function formatPrice(value) {
    const amount = parsePrice(value);
    return Number.isFinite(amount) ? amount.toLocaleString("en-US") : String(value ?? "");
  }

  function timelineDateLabel(label) {
    const match = String(label).match(/(\d{1,2})月(\d{1,2})日/);
    if (!match) return label;
    const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    return `${months[Number(match[1]) - 1]} ${String(match[2]).padStart(2, "0")}`;
  }

  function renderSellingPoints() {
    const sp = state.sellingPoints;
    return `
      <section class="selling-points section-dark cosmos-section" id="selling-points" data-section="sellingPoints">
        <div class="section-head">
          ${editable("sellingPoints.eyebrow", sp.eyebrow, "p", "eyebrow")}
          ${editable("sellingPoints.title", sp.title, "h2")}
          ${editable("sellingPoints.lead", sp.lead, "p", "section-lead")}
        </div>
        <div class="cosmos-explorer" data-cosmos-explorer>
          <div class="cosmos-frame-stars" aria-hidden="true">
            <i></i><i></i><i></i><i></i><i></i><i></i><i></i>
            <i></i><i></i><i></i><i></i><i></i><i></i><i></i>
            <i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>
            <i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>
          </div>
          <div class="cosmos-scene" aria-label="可探索的南北岛微型宇宙旅行地图">
            ${imageMarkup(sp.sceneImage, "sellingPoints.sceneImage", "cosmos-scene-bg", 1120 / 680)}
            <div class="cosmos-veil"></div>
            <div class="cosmos-nebula" aria-hidden="true"></div>
            <div class="cosmos-meteor-field" aria-hidden="true">
              <i></i><i></i><i></i><i></i>
            </div>
            <div class="cosmos-ambient-lights" aria-hidden="true">
              <i></i><i></i><i></i>
            </div>
            <div class="cosmos-horizon" aria-hidden="true"><span>AOTEAROA</span></div>
            <div class="cosmos-idle-prompt"><b>探索五重浪漫</b><span>点击画面中的场景入口</span></div>
            <div class="cosmos-hotspots">
              ${sp.points.map((point, index) => `
                <article class="cosmos-hotspot cosmos-hotspot-${index + 1}" role="button" tabindex="0" aria-pressed="false" data-scene-index="${index}" data-collection="sellingPoints.points" data-item-id="${escapeHtml(point.id)}">
                  <div class="cosmos-window">
                    ${imageMarkup(point.image, `sellingPoints.points.${index}.image`)}
                    <span class="cosmos-window-shade"></span>
                  </div>
                  <span class="cosmos-marker"><i>${escapeHtml(point.number)}</i>${editable(`sellingPoints.points.${index}.kicker`, point.kicker, "b")}</span>
                </article>`).join("")}
            </div>
          </div>
          <div class="cosmos-mobile-prompt"><b>探索五重浪漫</b><span>点击画面中的场景入口</span></div>
          <div class="cosmos-info-dock" aria-live="polite">
            ${sp.points.map((point, index) => `
              <article class="cosmos-info-panel" data-scene-panel="${index}" aria-hidden="true">
                <span>ROMANCE ${escapeHtml(point.number)} · ${escapeHtml(point.kicker)}</span>
                ${editable(`sellingPoints.points.${index}.title`, point.title, "h3")}
                ${editable(`sellingPoints.points.${index}.text`, point.text, "p")}
              </article>`).join("")}
          </div>
        </div>
        <p class="cosmos-hint">先看见完整宇宙，再点亮属于你的旅行坐标</p>
      </section>`;
  }

  function renderRoute() {
    const route = state.route;
    const gallerySet = (stage, stageIndex, duplicate = false) => (stage.gallery || []).map((item, itemIndex) => `
      <article class="island-photo-card" role="button" tabindex="${duplicate ? "-1" : "0"}" aria-pressed="false"
        data-route-card data-route-stage="${stageIndex}" data-route-item="${itemIndex}">
        ${imageMarkup(item.image, `route.stages.${stageIndex}.gallery.${itemIndex}.image`, "", "", "eager")}
        <div class="island-photo-copy">
          ${editable(`route.stages.${stageIndex}.gallery.${itemIndex}.title`, item.title, "h4")}
          ${editable(`route.stages.${stageIndex}.gallery.${itemIndex}.text`, item.text, "p")}
        </div>
      </article>`).join("");
    return `
      <section class="route section-light" id="route" data-section="route">
        <div class="section-head">
          ${editable("route.eyebrow", route.eyebrow, "p", "eyebrow dark")}
          ${editable("route.title", route.title, "h2")}
        </div>
        <div class="island-marquee-stack">
          ${route.stages.map((stage, index) => `
            <article class="island-marquee island-marquee-${index === 0 ? "south" : "north"}" data-route-strip>
              <header class="island-marquee-head">
                <span>${index === 0 ? "SOUTH ISLAND" : "NORTH ISLAND"}</span>
                ${editable(`route.stages.${index}.code`, stage.code, "h3")}
                <small>触碰照片 · 暂停探索</small>
              </header>
              <div class="island-marquee-viewport">
                <div class="island-marquee-track">
                  <div class="island-marquee-group" data-marquee-primary>${gallerySet(stage, index)}</div>
                  <div class="island-marquee-group" aria-hidden="true">${gallerySet(stage, index, true)}</div>
                </div>
              </div>
            </article>`).join("")}
        </div>
        ${editable("route.note", route.note, "p", "fine-print")}
      </section>`;
  }

  function renderExperiences() {
    const exp = state.experiences;
    return `
      <section class="experiences section-dark" id="experiences" data-section="experiences">
        <div class="experience-orbit-shell" data-exp-orbit>
          <div class="experience-orbit-space">
            <div class="exp-orbit-line exp-orbit-line-1" aria-hidden="true"></div>
            <div class="exp-orbit-line exp-orbit-line-2" aria-hidden="true"></div>
            <div class="exp-orbit-line exp-orbit-line-3" aria-hidden="true"></div>
            <div class="exp-orbit-center-glow" aria-hidden="true"></div>
            <div class="exp-orbit-center-copy">
              ${editable("experiences.eyebrow", exp.eyebrow, "p", "eyebrow")}
              ${editable("experiences.title", exp.title, "h2")}
              ${editable("experiences.lead", exp.lead, "p")}
            </div>
            ${exp.items.map((item, index) => `
              <article class="exp-orbit-node" role="button" tabindex="0" aria-pressed="false" data-exp-index="${index}" data-collection="experiences.items" data-item-id="${escapeHtml(item.id)}">
                <div class="exp-orbit-thumb">${imageMarkup(item.image, `experiences.items.${index}.image`)}</div>
                <span>${editable(`experiences.items.${index}.number`, item.number, "i")}${editable(`experiences.items.${index}.title`, item.title, "b")}</span>
              </article>`).join("")}
          </div>
          <div class="experience-detail-dock" aria-live="polite">
            ${exp.items.map((item, index) => `
              <article class="experience-detail${index === 0 ? " is-active" : ""}" data-exp-panel="${index}" aria-hidden="${index !== 0}">
                <span class="exp-number">SIGNATURE ${escapeHtml(item.number)}</span>
                ${editable(`experiences.items.${index}.title`, item.title, "h3")}
                ${editable(`experiences.items.${index}.text`, item.text, "p")}
              </article>`).join("")}
          </div>
        </div>
        <p class="experience-orbit-hint">点击持续公转的景点卫星，切换体验详情</p>
      </section>`;
  }

  function renderMeals() {
    const meals = state.meals;
    const mealTile = (meal, index, clone = false) => `
      <article class="meal-tile meal-tile-${(index % 6) + 1}${clone ? " is-clone" : ""}"
        ${clone ? 'aria-hidden="true"' : `data-collection="meals.list" data-item-id="${escapeHtml(meal.id)}"`}>
        <div class="meal-image">${imageMarkup(meal.image, `meals.list.${index}.image`)}</div>
        <div class="meal-tile-shade"></div>
        <b>${String(index + 1).padStart(2, "0")}</b>
        <div class="meal-name">${clone ? `<strong>${escapeHtml(meal.name)}</strong>` : editable(`meals.list.${index}.name`, meal.name, "strong")}</div>
      </article>`;
    return `
      <section class="meals section-light" id="meals" data-section="meals">
        <div class="section-head">
          ${editable("meals.eyebrow", meals.eyebrow, "p", "eyebrow dark")}
          ${editable("meals.title", meals.title, "h2")}
          ${editable("meals.lead", meals.lead, "p", "section-lead")}
        </div>
        <div class="meal-marquee" aria-label="特色美食照片墙">
          <div class="meal-marquee-track">
            <div class="meal-grid">${meals.list.map((meal, index) => mealTile(meal, index)).join("")}</div>
            <div class="meal-grid" aria-hidden="true">${meals.list.map((meal, index) => mealTile(meal, index, true)).join("")}</div>
          </div>
        </div>
        ${editable("meals.note", meals.note, "p", "fine-print")}
      </section>`;
  }

  function renderHotels() {
    const hotels = state.hotels;
    const gallery = hotels.gallery || [];
    const items = hotels.items || [];
    const expandHotelCards = document.body.classList.contains("edit-mode");
    return `
      <section class="hotels hotel-intro section-light alt" id="hotels" data-section="hotels">
        <div class="section-head hotel-intro-copy">
          ${editable("hotels.eyebrow", hotels.eyebrow, "p", "eyebrow dark")}
          ${editable("hotels.title", hotels.title, "h2")}
        </div>
        <aside class="hotel-note-card">
          <span aria-hidden="true">STAY NOTE</span>
          ${editable("hotels.note", hotels.note, "p", "section-lead")}
        </aside>
        ${gallery.length ? `
          <div class="hotel-carousel" data-hotel-carousel aria-label="住宿影像轮播">
            <div class="hotel-carousel-stage" tabindex="0">
              ${gallery.map((image, index) => `
                <article class="hotel-slide${index === 0 ? " is-active" : ""}"
                  data-hotel-slide="${index}" role="button" tabindex="0"
                  aria-label="查看${escapeHtml(image.label || `住宿图片 ${index + 1}`)}"
                  aria-pressed="${index === 0}">
                  ${imageMarkup(image, `hotels.gallery.${index}`)}
                  <div class="hotel-slide-caption">
                    <small>${String(index + 1).padStart(2, "0")}</small>
                    ${editable(`hotels.gallery.${index}.label`, image.label || `住宿图片 ${index + 1}`, "strong")}
                  </div>
                </article>`).join("")}
            </div>
            <div class="hotel-carousel-controls" aria-label="轮播控制">
              <button type="button" data-hotel-dir="-1" aria-label="上一张酒店图片">←</button>
              <span><b data-hotel-current>01</b><i>/</i>${String(gallery.length).padStart(2, "0")}</span>
              <button type="button" data-hotel-dir="1" aria-label="下一张酒店图片">→</button>
            </div>
          </div>` : ""}
        ${items.length ? `
          <div class="hotel-reference" aria-labelledby="hotel-reference-title">
            <header class="hotel-reference-head">
              <div>
                ${editable("hotels.referenceEyebrow", hotels.referenceEyebrow || "REFERENCE STAYS", "p", "eyebrow dark")}
                ${editable("hotels.referenceTitle", hotels.referenceTitle || "参考酒店", "h3", "", "hotel-reference-title")}
              </div>
              ${editable("hotels.referenceLead", hotels.referenceLead || "酒店按行程地区顺序列出，最终入住以出团通知及同等级实际安排为准。", "p")}
            </header>
            <div class="hotel-list">
              ${items.map((hotel, index) => {
                const names = hotel.names?.length ? hotel.names : [""];
                return `
                  <details class="hotel-row" data-collection="hotels.items" data-item-id="${escapeHtml(hotel.id)}"${index === 0 || expandHotelCards ? " open" : ""}>
                    <summary class="hotel-row-summary">
                      <span class="hotel-row-index" aria-hidden="true">${String(index + 1).padStart(2, "0")}</span>
                      <span class="hotel-place">
                        ${editable(`hotels.items.${index}.city`, hotel.city, "strong", "hotel-city")}
                        <span class="hotel-meta">
                          ${editable(`hotels.items.${index}.nights`, hotel.nights, "b")}
                          ${editable(`hotels.items.${index}.level`, hotel.level, "small")}
                        </span>
                      </span>
                      <span class="hotel-row-toggle" aria-hidden="true"></span>
                    </summary>
                    <div class="hotel-names">
                      <ul aria-label="${escapeHtml(hotel.city)}参考酒店">
                        ${names.map((name, nameIndex) => `<li>${editable(`hotels.items.${index}.names.${nameIndex}`, name)}</li>`).join("")}
                      </ul>
                      ${editable(`hotels.items.${index}.note`, hotel.note, "small")}
                    </div>
                  </details>`;
              }).join("")}
            </div>
          </div>` : ""}
      </section>`;
  }

  function renderRouteSummary() {
    const summary = state.routeSummary;
    return `
      <section class="route-summary section-light" data-section="routeSummary">
        <div class="section-head">
          ${editable("routeSummary.eyebrow", summary.eyebrow, "p", "eyebrow dark")}
          ${editable("routeSummary.title", summary.title, "h2")}
        </div>
        <div class="route-summary-visual">
          ${imageMarkup(summary.image, "routeSummary.image")}
        </div>
      </section>`;
  }

  function mealSummary(meals) {
    return `早 ${meals.breakfast} · 午 ${meals.lunch} · 晚 ${meals.dinner}`;
  }

  function renderItinerary() {
    return `
      <section class="itinerary section-dark" id="itinerary" data-section="itinerary">
        <div class="rail-heading">
          <div class="section-head">
            <p class="eyebrow">DAY BY DAY</p>
            <h2>每日行程</h2>
            <p class="itinerary-switch-hint">点击日期切换行程<span> · 手机端可左右滑动</span></p>
          </div>
        </div>
        <nav class="day-tabs" id="day-tabs" role="tablist" aria-label="选择行程天数">
          ${state.itinerary.map((day, index) => `
            <button type="button" class="day-tab${index === 0 ? " active" : ""}"
              role="tab" id="day-tab-${index}" aria-controls="day-card-${index}"
              aria-selected="${index === 0 ? "true" : "false"}" data-day-index="${index}">
              D${day.day}
            </button>`).join("")}
        </nav>
        <div class="daily-rail" id="daily-rail" tabindex="0">
          ${state.itinerary.map((day, index) => `
            <article class="day-card" id="day-card-${index}" role="tabpanel" aria-labelledby="day-tab-${index}"
              data-day-card data-day-index="${index}" data-collection="itinerary" data-item-id="${escapeHtml(day.id)}">
              <div class="day-visual">
                ${imageMarkup(day.image, `itinerary.${index}.image`, "day-image")}
                <div class="day-image-shade"></div>
                <header><span>DAY</span><b>${String(day.day).padStart(2, "0")}</b></header>
                <div class="day-mobile-heading" aria-hidden="true">
                  <span>${escapeHtml(day.route)}</span>
                  <strong>${escapeHtml(day.title)}</strong>
                </div>
              </div>
              <div class="day-main" tabindex="0" aria-label="第${day.day}天行程正文，可上下滚动">
                ${editable(`itinerary.${index}.route`, day.route, "h3")}
                ${editable(`itinerary.${index}.title`, day.title, "h4")}
                <div class="sight-tags">${day.tags.map((tag, tagIndex) => editable(`itinerary.${index}.tags.${tagIndex}`, tag)).join("")}</div>
                ${editable(`itinerary.${index}.summary`, day.summary, "p", "day-summary")}
                ${day.details.length ? `<ul class="day-details">${day.details.map((detail, detailIndex) => `<li>${editable(`itinerary.${index}.details.${detailIndex}`, detail)}</li>`).join("")}</ul>` : ""}
                ${day.notes.length ? `<div class="day-notes">${day.notes.map((note, noteIndex) => editable(`itinerary.${index}.notes.${noteIndex}`, note, "small")).join("")}</div>` : ""}
              </div>
              <dl class="day-meta">
                <div><dt>交通</dt><dd>${editable(`itinerary.${index}.transport`, day.transport)}</dd></div>
                <div><dt>餐饮</dt><dd>${escapeHtml(mealSummary(day.meals))}</dd></div>
                <div><dt>住宿</dt><dd>${editable(`itinerary.${index}.accommodation`, day.accommodation)}</dd></div>
              </dl>
            </article>`).join("")}
        </div>
      </section>`;
  }

  function renderDownloads() {
    const downloads = state.downloads;
    return `
      <section class="downloads section-light" id="downloads" data-section="downloads">
        <div class="download-panel">
          <div class="section-head">
            ${editable("downloads.eyebrow", downloads.eyebrow, "p", "eyebrow dark")}
            ${editable("downloads.title", downloads.title, "h2")}
            ${editable("downloads.lead", downloads.lead, "p", "section-lead")}
          </div>
          <div class="download-files">
            ${downloads.files.length ? downloads.files.map((file, index) => downloadFileMarkup(file, index)).join("") : '<p class="empty-downloads">行程单 PDF 暂未上传 —— 可进入编辑模式添加文件</p>'}
          </div>
        </div>
      </section>`;
  }

  function renderServices() {
    const services = state.services;
    return `
      <section class="services section-light alt" id="services" data-section="services">
        <div class="section-head">
          <p class="eyebrow dark">WHAT'S INCLUDED</p>
          <h2>费用说明</h2>
        </div>
        <h3 class="services-sub">费用包含</h3>
        <div class="service-grid">
          ${services.included.map((item, index) => `
            <article>
              <span class="service-icon" aria-hidden="true">${serviceIconMarkup(item.icon)}</span>
              <div>${editable(`services.included.${index}.title`, item.title, "h4")}${editable(`services.included.${index}.text`, item.text, "p")}</div>
            </article>`).join("")}
        </div>
        <details class="exclude-block">
          <summary>费用不含 <span class="accordion-plus" aria-hidden="true">＋</span></summary>
          <ol>${services.excluded.map((item, index) => `<li>${editable(`services.excluded.${index}.text`, item.text)}</li>`).join("")}</ol>
        </details>
        <div class="service-notes">
          ${services.notes.map((note, index) => editable(`services.notes.${index}.text`, note.text, "p", "fine-print")).join("")}
        </div>
      </section>`;
  }

  function renderOptionalTours() {
    const opt = state.optionalTours;
    return `
      <section class="optional section-light" id="optional" data-section="optionalTours">
        <div class="section-head">
          ${editable("optionalTours.eyebrow", opt.eyebrow, "p", "eyebrow dark")}
          ${editable("optionalTours.title", opt.title, "h2")}
          ${editable("optionalTours.lead", opt.lead, "p", "section-lead")}
        </div>
        <div class="optional-list">
          ${opt.items.map((item, index) => `
            <article class="optional-row" data-collection="optionalTours.items" data-item-id="${escapeHtml(item.id)}">
              <div class="optional-main">
                ${editable(`optionalTours.items.${index}.name`, item.name, "h4")}
                ${editable(`optionalTours.items.${index}.desc`, item.desc, "p")}
              </div>
              <div class="optional-meta">
                ${editable(`optionalTours.items.${index}.duration`, item.duration, "small")}
                ${editable(`optionalTours.items.${index}.price`, item.price, "b")}
              </div>
            </article>`).join("")}
        </div>
        ${editable("optionalTours.note", opt.note, "p", "fine-print")}
      </section>`;
  }

  function renderFaq() {
    return `
      <section class="faq section-light alt" id="faq" data-section="faq">
        <div class="section-head">
          <p class="eyebrow dark">Q & A</p>
          <h2>常见问题</h2>
        </div>
        <div class="faq-list">
          ${state.faq.map((item, index) => `
            <details ${index === 0 ? "open" : ""}>
              <summary><b>${String(index + 1).padStart(2, "0")}</b>${editable(`faq.${index}.question`, item.question, "span")}<i aria-hidden="true">＋</i></summary>
              ${editable(`faq.${index}.answer`, item.answer, "p")}
            </details>`).join("")}
        </div>
      </section>`;
  }

  function renderClosing() {
    const closing = state.closing;
    const footer = state.footer;
    return `
      <section class="closing" data-section="closing">
        ${imageMarkup(closing.image, "closing.image", "closing-image")}
        <div class="closing-shade"></div>
        <div class="closing-copy">
          ${editable("closing.eyebrow", closing.eyebrow, "p", "eyebrow")}
          ${editable("closing.title", closing.title, "h2")}
          ${editable("closing.lead", closing.lead, "p")}
          <button type="button" data-action="share">${editable("closing.cta", closing.cta)}</button>
        </div>
      </section>
      <footer class="site-footer">
        <div>${editable("footer.brand", footer.brand, "b")}${editable("footer.subtitle", footer.subtitle, "span")}</div>
        <p>${editable("meta.sourceNote", state.meta.sourceNote)}<span aria-hidden="true"> · </span>${editable("meta.versionLabel", state.meta.versionLabel)}</p>
        <button type="button" data-action="top">${editable("footer.topLabel", footer.topLabel)}</button>
      </footer>`;
  }

  const renderers = {
    hero: renderHero,
    snapshot: renderSnapshot,
    pricing: renderPricing,
    sellingPoints: renderSellingPoints,
    route: renderRoute,
    experiences: renderExperiences,
    meals: renderMeals,
    hotels: renderHotels,
    routeSummary: renderRouteSummary,
    itinerary: renderItinerary,
    downloads: renderDownloads,
    services: renderServices,
    optionalTours: renderOptionalTours,
    faq: renderFaq,
    closing: renderClosing
  };

  function render() {
    if (stopRouteMarquees) {
      stopRouteMarquees();
      stopRouteMarquees = null;
    }
    if (stopExperienceOrbit) {
      stopExperienceOrbit();
      stopExperienceOrbit = null;
    }
    if (stopHotelCarousel) {
      stopHotelCarousel();
      stopHotelCarousel = null;
    }
    app.innerHTML = state.page.moduleOrder
      .filter((key) => state.page.enabledModules[key] !== false && renderers[key])
      .map((key) => renderers[key]())
      .join("");

    renderDownloadDialog();
    bindRails();
    stopRouteMarquees = initRouteMarquees();
    stopExperienceOrbit = initExperienceOrbit();
    stopHotelCarousel = initHotelCarousel();
    document.dispatchEvent(new CustomEvent("travel:render"));
  }

  /*
   * 双组轨道使用显式像素宽度与逐帧取模，不再把手机内核测得的固有宽度
   * 直接塞进固定时长 CSS 关键帧。每张卡约 7 秒移动一个卡位：内容增减只会
   * 改变完整循环时长，不会改变视觉速度。浏览器后台恢复或主线程卡顿时限制
   * 单帧时间差，避免时间轴追赶造成猛冲和跨进空白区域。
   */
  function initRouteMarquees() {
    const strips = [...document.querySelectorAll("[data-route-strip]")];
    if (!strips.length) return () => {};
    let stopped = false;
    let measureFrame = 0;
    let animationFrame = 0;
    let resizeTimer = 0;
    let lastFrameTime = 0;
    let lastViewportWidth = window.innerWidth;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const states = strips.map((strip) => {
      const track = strip.querySelector(".island-marquee-track");
      const primary = track?.querySelector("[data-marquee-primary]");
      return {
        strip,
        track,
        primary,
        duplicate: primary?.nextElementSibling || null,
        northbound: strip.classList.contains("island-marquee-north"),
        distance: 0,
        offset: 0,
        pixelsPerSecond: 0,
        visible: true
      };
    }).filter((item) => item.track && item.primary && item.duplicate);

    const applyPosition = (state) => {
      if (!state.distance) return;
      const x = reducedMotion.matches
        ? 0
        : state.northbound
          ? state.offset - state.distance
          : -state.offset;
      state.track.style.transform = `translate3d(${x.toFixed(3)}px,0,0)`;
    };

    const measure = () => {
      measureFrame = 0;
      if (stopped || document.body.classList.contains("edit-mode")) return;
      states.forEach((state) => {
        const cards = [...state.primary.children];
        if (!cards.length) return;
        // 只累加真实卡片外宽，完全绕过旧版手机内核对 inline-flex 固有宽度的推断。
        const cardWidths = cards.map((card) => {
          const style = getComputedStyle(card);
          return card.getBoundingClientRect().width
            + (Number.parseFloat(style.marginLeft) || 0)
            + (Number.parseFloat(style.marginRight) || 0);
        });
        const distance = cardWidths.reduce((sum, width) => sum + width, 0);
        if (!Number.isFinite(distance) || distance <= 0) return;
        const progress = state.distance > 0 ? state.offset / state.distance : 0;
        state.distance = distance;
        state.offset = (progress * distance) % distance;
        // 每张卡移动一个卡位约 7 秒，速度不再受整组长度和错误测量放大。
        state.pixelsPerSecond = cardWidths[0] / 7;
        [state.primary, state.duplicate].forEach((group) => {
          group.style.width = `${distance}px`;
          group.style.flexBasis = `${distance}px`;
        });
        state.track.style.width = `${distance * 2}px`;
        state.track.dataset.cycleDistance = distance.toFixed(3);
        state.track.dataset.pixelsPerSecond = state.pixelsPerSecond.toFixed(3);
        state.track.classList.add("is-ready");
        applyPosition(state);
      });
    };

    const scheduleMeasure = () => {
      if (stopped || measureFrame) return;
      measureFrame = requestAnimationFrame(measure);
    };
    const animate = (timestamp) => {
      if (stopped) return;
      // 最大只补 50ms。页面冻结或切回前台时绝不按墙钟时间追赶。
      const elapsed = lastFrameTime ? Math.min(50, Math.max(0, timestamp - lastFrameTime)) : 0;
      lastFrameTime = timestamp;
      if (!document.hidden && !document.body.classList.contains("edit-mode") && !reducedMotion.matches) {
        states.forEach((state) => {
          if (!state.distance || !state.visible || state.strip.classList.contains("is-paused")) return;
          state.offset = (state.offset + state.pixelsPerSecond * elapsed / 1000) % state.distance;
          applyPosition(state);
        });
      }
      animationFrame = requestAnimationFrame(animate);
    };
    const handleResize = () => {
      const viewportWidth = window.innerWidth;
      if (Math.abs(viewportWidth - lastViewportWidth) < 1) return;
      lastViewportWidth = viewportWidth;
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(scheduleMeasure, 120);
    };
    const handleVisibility = () => { lastFrameTime = 0; };
    const handleReducedMotion = () => {
      lastFrameTime = 0;
      states.forEach(applyPosition);
    };
    const visibilityObserver = "IntersectionObserver" in window
      ? new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            const state = states.find((item) => item.strip === entry.target);
            if (state) state.visible = entry.isIntersecting;
          });
        }, { rootMargin: "160px 0px" })
      : null;
    const resizeObserver = "ResizeObserver" in window
      ? new ResizeObserver(scheduleMeasure)
      : null;

    window.addEventListener("resize", handleResize, { passive: true });
    window.addEventListener("orientationchange", handleResize, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility);
    if (reducedMotion.addEventListener) reducedMotion.addEventListener("change", handleReducedMotion);
    else reducedMotion.addListener(handleReducedMotion);
    states.forEach((state) => {
      visibilityObserver?.observe(state.strip);
      const viewport = state.strip.querySelector(".island-marquee-viewport");
      if (viewport) resizeObserver?.observe(viewport);
    });
    if (document.fonts?.ready) document.fonts.ready.then(scheduleMeasure).catch(() => {});
    scheduleMeasure();
    animationFrame = requestAnimationFrame(animate);

    return () => {
      stopped = true;
      if (measureFrame) cancelAnimationFrame(measureFrame);
      if (animationFrame) cancelAnimationFrame(animationFrame);
      clearTimeout(resizeTimer);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
      document.removeEventListener("visibilitychange", handleVisibility);
      if (reducedMotion.removeEventListener) reducedMotion.removeEventListener("change", handleReducedMotion);
      else reducedMotion.removeListener(handleReducedMotion);
      visibilityObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }

  function setCosmosScene(explorer, index) {
    const hotspots = [...explorer.querySelectorAll("[data-scene-index]")];
    const panels = [...explorer.querySelectorAll("[data-scene-panel]")];
    const selected = hotspots.find((item) => Number(item.dataset.sceneIndex) === index);
    const closing = selected?.classList.contains("is-active");
    explorer.classList.toggle("has-active", !closing);
    hotspots.forEach((item) => {
      const active = !closing && Number(item.dataset.sceneIndex) === index;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-pressed", String(active));
    });
    panels.forEach((panel) => {
      const active = !closing && Number(panel.dataset.scenePanel) === index;
      panel.classList.toggle("is-active", active);
      panel.setAttribute("aria-hidden", String(!active));
    });
    if (!closing) {
      const activePanel = panels.find((panel) => Number(panel.dataset.scenePanel) === index);
      requestAnimationFrame(() => activePanel?.scrollIntoView({ behavior: "smooth", block: "center" }));
    }
  }

  function clearCosmosScene(explorer) {
    if (!explorer) return;
    explorer.classList.remove("has-active");
    explorer.querySelectorAll("[data-scene-index]").forEach((item) => {
      item.classList.remove("is-active");
      item.setAttribute("aria-pressed", "false");
    });
    explorer.querySelectorAll("[data-scene-panel]").forEach((panel) => {
      panel.classList.remove("is-active");
      panel.setAttribute("aria-hidden", "true");
    });
  }

  function setRouteMarqueeCard(card) {
    const strip = card?.closest("[data-route-strip]");
    if (!strip) return false;
    const closing = card.classList.contains("is-active");
    document.querySelectorAll("[data-route-strip]").forEach((item) => {
      item.classList.remove("is-paused");
      item.querySelectorAll("[data-route-card]").forEach((routeCard) => {
        routeCard.classList.remove("is-active");
        routeCard.setAttribute("aria-pressed", "false");
        if (routeCard !== card || closing) routeCard.blur();
      });
    });
    if (!closing) {
      strip.classList.add("is-paused");
      card.classList.add("is-active");
      card.setAttribute("aria-pressed", "true");
    }
    return !closing;
  }

  function clearRouteMarquees() {
    document.querySelectorAll("[data-route-strip].is-paused").forEach((strip) => {
      strip.classList.remove("is-paused");
      strip.querySelectorAll("[data-route-card]").forEach((card) => {
        card.classList.remove("is-active");
        card.setAttribute("aria-pressed", "false");
        card.blur();
      });
    });
  }

  function setExperienceActive(shell, index) {
    shell.querySelectorAll("[data-exp-index]").forEach((node) => {
      const active = Number(node.dataset.expIndex) === index;
      node.classList.toggle("is-selected", active);
      node.setAttribute("aria-pressed", String(active));
    });
    shell.querySelectorAll("[data-exp-panel]").forEach((panel) => {
      const active = Number(panel.dataset.expPanel) === index;
      panel.classList.toggle("is-active", active);
      panel.setAttribute("aria-hidden", String(!active));
    });
  }

  function initExperienceOrbit() {
    const shell = document.querySelector("[data-exp-orbit]");
    const space = shell?.querySelector(".experience-orbit-space");
    const nodes = space ? [...space.querySelectorAll(".exp-orbit-node")] : [];
    if (!space || !nodes.length) return null;

    const configs = [
      { radiusX: .38, radiusY: .13, rotation: -25, speed: 28, phase: 0 / 6, depthStrength: .9 },
      { radiusX: .38, radiusY: .13, rotation: -25, speed: 28, phase: 1 / 6, depthStrength: .9 },
      { radiusX: .38, radiusY: .13, rotation: -25, speed: 28, phase: 2 / 6, depthStrength: .9 },
      { radiusX: .38, radiusY: .13, rotation: -25, speed: 28, phase: 3 / 6, depthStrength: .9 },
      { radiusX: .38, radiusY: .13, rotation: -25, speed: 28, phase: 4 / 6, depthStrength: .9 },
      { radiusX: .38, radiusY: .13, rotation: -25, speed: 28, phase: 5 / 6, depthStrength: .9 }
    ];
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let width = 1;
    let height = 1;
    let stopped = false;
    const startedAt = performance.now();

    const measure = () => {
      const rect = space.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
    };
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(space);
    measure();

    const draw = (now) => {
      if (stopped) return;
      const elapsed = reducedMotion ? 0 : now - startedAt;
      const centerX = width / 2;
      const centerY = height * .46;
      nodes.forEach((node, index) => {
        const config = configs[index % configs.length];
        const baseAngle = config.phase * Math.PI * 2;
        const angularSpeed = Math.PI * 2 / (config.speed * 1000);
        const t = baseAngle + elapsed * angularSpeed;
        const localX = width * config.radiusX * Math.cos(t);
        const localY = height * config.radiusY * Math.sin(t);
        const rotation = config.rotation * Math.PI / 180;
        const x = localX * Math.cos(rotation) - localY * Math.sin(rotation);
        const y = localX * Math.sin(rotation) + localY * Math.cos(rotation);
        const depth = Math.sin(t) * config.depthStrength;
        const normalizedDepth = (depth + 1) / 2;
        const scale = .86 + normalizedDepth * .16;
        const opacity = .68 + normalizedDepth * .3;
        node.style.transform = `translate3d(${centerX + x}px, ${centerY + y}px, 0) translate(-50%, -50%) scale(${scale})`;
        node.style.opacity = opacity.toFixed(3);
        node.style.zIndex = depth > 0 ? "8" : "2";
        node.style.setProperty("--depth", normalizedDepth.toFixed(3));
      });
      if (!reducedMotion) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
    };
  }

  function initHotelCarousel() {
    const carousel = document.querySelector("[data-hotel-carousel]");
    const stage = carousel?.querySelector(".hotel-carousel-stage");
    const slides = stage ? [...stage.querySelectorAll("[data-hotel-slide]")] : [];
    if (!carousel || !stage || slides.length < 2 || document.body.classList.contains("edit-mode")) return null;

    const counter = carousel.querySelector("[data-hotel-current]");
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let active = 0;
    let timer = 0;
    let stopped = false;

    const signedOffset = (index) => {
      let offset = (index - active + slides.length) % slides.length;
      if (offset > slides.length / 2) offset -= slides.length;
      return offset;
    };

    const paint = () => {
      const compact = matchMedia("(max-width: 639px)").matches;
      slides.forEach((slide, index) => {
        const offset = signedOffset(index);
        const distance = Math.abs(offset);
        const visibleDistance = Math.min(distance, 3);
        slide.style.setProperty("--hotel-offset", String(offset));
        slide.style.setProperty("--hotel-x", `${offset * (compact ? 64 : 72)}%`);
        slide.style.setProperty("--hotel-scale", distance === 0 ? (compact ? "1" : "1.08") : distance === 1 ? (compact ? ".84" : ".88") : (compact ? ".68" : ".72"));
        slide.style.setProperty("--hotel-opacity", distance === 0 ? "1" : distance === 1 ? ".68" : distance === 2 ? ".2" : "0");
        slide.style.setProperty("--hotel-tilt", `${offset * -1.65}deg`);
        slide.style.zIndex = String(12 - visibleDistance);
        slide.style.pointerEvents = distance <= 2 ? "auto" : "none";
        slide.classList.toggle("is-active", offset === 0);
        slide.setAttribute("aria-pressed", String(offset === 0));
        slide.setAttribute("aria-hidden", String(distance > 2));
        slide.tabIndex = distance <= 1 ? 0 : -1;
      });
      if (counter) counter.textContent = String(active + 1).padStart(2, "0");
    };

    const clearAuto = () => {
      window.clearTimeout(timer);
      timer = 0;
    };
    const schedule = () => {
      clearAuto();
      if (stopped || reducedMotion) return;
      timer = window.setTimeout(() => {
        active = (active + 1) % slides.length;
        paint();
        schedule();
      }, matchMedia("(max-width: 639px)").matches ? 3400 : 2500);
    };
    const goTo = (index, restart = true) => {
      active = (index + slides.length) % slides.length;
      paint();
      if (restart) schedule();
    };

    slides.forEach((slide, index) => {
      slide.addEventListener("click", (event) => {
        if (document.body.classList.contains("edit-mode")) return;
        goTo(index);
      });
      slide.addEventListener("keydown", (event) => {
        if (document.body.classList.contains("edit-mode")) return;
        if (!["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        goTo(index);
      });
    });
    carousel.querySelectorAll("[data-hotel-dir]").forEach((button) => {
      button.addEventListener("click", () => goTo(active + Number(button.dataset.hotelDir)));
    });
    stage.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") { event.preventDefault(); goTo(active - 1); }
      if (event.key === "ArrowRight") { event.preventDefault(); goTo(active + 1); }
    });
    const handleVisibility = () => {
      if (document.hidden) clearAuto();
      else schedule();
    };
    document.addEventListener("visibilitychange", handleVisibility);

    paint();
    schedule();
    return () => {
      stopped = true;
      clearAuto();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }

  function renderDownloadDialog() {
    const dialog = document.querySelector("#download-dialog");
    dialog.querySelector("h2").textContent = state.downloads.title;
    dialog.querySelector("[data-download-lead]").textContent = state.downloads.lead;
    const list = dialog.querySelector("[data-download-list]");
    list.innerHTML = state.downloads.files.length
      ? state.downloads.files.map((file, index) => downloadFileMarkup(file, index, true)).join("")
      : '<p class="empty-downloads">暂未上传行程文件</p>';
  }

  /* ---------- 分享 / 下载 ---------- */

  function getCompatPdfJs() {
    if (window.pdfjsLib?.getDocument) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = pdfJsCompatWorkerUrl;
      return Promise.resolve(window.pdfjsLib);
    }
    if (!pdfJsCompatPromise) {
      pdfJsCompatPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = pdfJsCompatUrl;
        script.async = true;
        script.dataset.pdfjsCompat = "";
        script.onload = () => {
          if (!window.pdfjsLib?.getDocument) {
            reject(new Error("PDF.js 兼容构建未正确初始化"));
            return;
          }
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = pdfJsCompatWorkerUrl;
          resolve(window.pdfjsLib);
        };
        script.onerror = () => reject(new Error("PDF.js 兼容构建加载失败"));
        document.head.appendChild(script);
      }).catch((error) => {
        pdfJsCompatPromise = null;
        throw error;
      });
    }
    return pdfJsCompatPromise;
  }

  async function getPdfJs() {
    if (!pdfJsPromise) {
      pdfJsPromise = import(pdfJsModuleUrl).then((pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = pdfJsWorkerUrl;
        return pdfjs;
      }).catch((error) => {
        console.warn("PDF.js 标准构建不可用，切换到兼容构建。", error);
        return getCompatPdfJs();
      }).catch((error) => {
        pdfJsPromise = null;
        throw error;
      });
    }
    return pdfJsPromise;
  }

  function setPdfStatus(message, isError = false) {
    const status = document.querySelector("#pdf-viewer .pdf-viewer-status");
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("error", isError);
  }

  function previewFileUrl(src) {
    if (location.protocol !== "file:" || /^(?:data:|blob:|https?:)/i.test(src)) return src;
    return new URL(src.replace(/^\.\//, ""), localServerOrigin).href;
  }

  function nativeFileUrl(src) {
    if (/^(?:data:|blob:|https?:|file:)/i.test(src)) return src;
    try {
      return new URL(src.replace(/^\.\//, ""), location.href).href;
    } catch {
      return src;
    }
  }

  function cancelActivePdfWork() {
    pdfRenderToken += 1;
    if (activePdfRenderTask) {
      try { activePdfRenderTask.cancel(); } catch {}
      activePdfRenderTask = null;
    }
    const loadingTask = activePdfLoadingTask;
    const documentToDestroy = activePdfDocument;
    activePdfLoadingTask = null;
    activePdfDocument = null;
    if (loadingTask) {
      Promise.resolve(loadingTask.destroy()).catch(() => {});
    } else if (documentToDestroy) {
      Promise.resolve(documentToDestroy.destroy()).catch(() => {});
    }
  }

  async function buildPdfPreviewPages(file, onProgress) {
    if (!file || !/\.pdf$/i.test(file.name || "")) return { pages: [], numPages: 0 };
    const pdfjs = await getPdfJs();
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      isEvalSupported: false
    });
    const pdf = await loadingTask.promise;
    const output = [];
    try {
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(1080 / baseViewport.width, 2.5) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        try {
          await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
          if (!blob || blob.type !== "image/webp") throw new Error(`第 ${pageNumber} 页无法生成 WebP 预览图`);
          output.push({ pageNumber, blob });
          onProgress?.(pageNumber, pdf.numPages);
        } finally {
          page.cleanup();
          canvas.width = 1;
          canvas.height = 1;
        }
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { pages: output, numPages: pdf.numPages };
    } finally {
      try { await pdf.destroy(); } catch {}
    }
  }

  async function showPdfImagePages(viewer, previewPages, pageInfo, renderToken, name) {
    const container = viewer.querySelector(".pdf-viewer-pages");
    const fragment = document.createDocumentFragment();
    let firstImage;
    previewPages.forEach((src, index) => {
      const pageElement = document.createElement("figure");
      const image = document.createElement("img");
      const caption = document.createElement("figcaption");
      pageElement.className = "pdf-image-page";
      image.className = "pdf-page-image";
      image.src = nativeFileUrl(src);
      image.alt = `${name} · 第 ${index + 1} 页`;
      image.loading = index === 0 ? "eager" : "lazy";
      image.decoding = "async";
      caption.textContent = `${index + 1} / ${previewPages.length}`;
      pageElement.append(image, caption);
      fragment.appendChild(pageElement);
      if (!firstImage) firstImage = image;
    });
    container.appendChild(fragment);
    await new Promise((resolve, reject) => {
      if (firstImage.complete) {
        if (firstImage.naturalWidth) resolve();
        else reject(new Error("PDF 页面预览图加载失败"));
        return;
      }
      firstImage.addEventListener("load", resolve, { once: true });
      firstImage.addEventListener("error", () => reject(new Error("PDF 页面预览图加载失败")), { once: true });
    });
    if (renderToken !== pdfRenderToken) return false;
    viewer.classList.add("is-image-preview");
    pageInfo.textContent = `共 ${previewPages.length} 页 · 图片预览`;
    setPdfStatus("");
    return true;
  }

  async function openPdfViewer(src, name, note, previewPages = [], downloadSrc = src, downloadName = name) {
    const viewer = document.querySelector("#pdf-viewer");
    const pages = viewer.querySelector(".pdf-viewer-pages");
    const downloadLink = viewer.querySelector(".pdf-download");
    const nativeLink = viewer.querySelector(".pdf-open-native");
    const pageInfo = viewer.querySelector(".pdf-page-info");
    cancelActivePdfWork();
    const renderToken = ++pdfRenderToken;
    const resolvedSrc = previewFileUrl(src);
    const directSrc = nativeFileUrl(src);
    const directDownloadSrc = nativeFileUrl(downloadSrc);

    pages.replaceChildren();
    viewer.classList.remove("is-native-preview", "is-image-preview");
    viewer.querySelector("h3").textContent = name;
    downloadLink.href = directDownloadSrc;
    downloadLink.download = downloadName;
    downloadLink.textContent = `下载 ${(downloadName.split(".").pop() || "文件").toUpperCase()}`;
    nativeLink.href = directSrc;
    const pageMatch = String(note || "").match(/(\d+)\s*页/);
    pageInfo.textContent = pageMatch ? `预计 ${pageMatch[1]} 页` : "";
    setPdfStatus("正在加载 PDF…");
    if (!viewer.open) viewer.showModal();

    if (Array.isArray(previewPages) && previewPages.length) {
      setPdfStatus("正在加载高清页面预览…");
      try {
        if (await showPdfImagePages(viewer, previewPages, pageInfo, renderToken, name)) return;
      } catch (error) {
        if (renderToken !== pdfRenderToken) return;
        console.warn("PDF 页面图片预览失败，切换到动态预览。", error);
        pages.replaceChildren();
        viewer.classList.remove("is-image-preview");
        setPdfStatus("页面图片未能加载，正在尝试兼容预览…");
      }
    }

    try {
      const pdfjs = await getPdfJs();
      if (renderToken !== pdfRenderToken) return;
      const response = await fetch(resolvedSrc, { cache: "no-store" });
      if (!response.ok) throw new Error(`PDF 请求失败（${response.status}）`);
      if (renderToken !== pdfRenderToken) return;
      // 禁用动态代码求值，兼容旧内核并降低预览不受信任 PDF 时的风险。
      const source = { data: new Uint8Array(await response.arrayBuffer()), isEvalSupported: false };
      const loadingTask = pdfjs.getDocument(source);
      activePdfLoadingTask = loadingTask;
      const pdf = await loadingTask.promise;
      if (renderToken !== pdfRenderToken) {
        loadingTask.destroy().catch(() => {});
        return;
      }
      activePdfDocument = pdf;
      pageInfo.textContent = `共 ${pdf.numPages} 页`;
      setPdfStatus("");

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        if (renderToken !== pdfRenderToken) return;
        const page = await pdf.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const availableWidth = Math.max(280, Math.min(pages.clientWidth - 24, 960));
        const cssScale = availableWidth / baseViewport.width;
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale * outputScale });
        const canvas = document.createElement("canvas");
        const pageElement = document.createElement("figure");
        const caption = document.createElement("figcaption");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / outputScale)}px`;
        canvas.style.height = `${Math.floor(viewport.height / outputScale)}px`;
        canvas.setAttribute("aria-label", `第 ${pageNumber} 页`);
        caption.textContent = `${pageNumber} / ${pdf.numPages}`;
        pageElement.append(canvas, caption);
        pages.appendChild(pageElement);
        const renderTask = page.render({ canvasContext: canvas.getContext("2d"), viewport });
        activePdfRenderTask = renderTask;
        try {
          await renderTask.promise;
        } finally {
          if (activePdfRenderTask === renderTask) activePdfRenderTask = null;
        }
        if (renderToken !== pdfRenderToken) return;
        page.cleanup();
      }
    } catch (error) {
      if (renderToken !== pdfRenderToken) return;
      console.error("PDF preview failed", error);
      pages.replaceChildren();
      const fallbackFrame = document.createElement("iframe");
      fallbackFrame.className = "pdf-native-frame";
      fallbackFrame.src = directSrc;
      fallbackFrame.title = `${name} 浏览器预览`;
      pages.appendChild(fallbackFrame);
      viewer.classList.add("is-native-preview");
      pageInfo.textContent = "已切换为浏览器预览";
      setPdfStatus("兼容预览未能加载，已使用浏览器预览；也可点右上角“浏览器打开”。", true);
    }
  }

  function shareData() {
    const sharedUrl = new URL(location.href);
    sharedUrl.hash = "";
    sharedUrl.searchParams.delete("qa");
    return { title: document.title, text: state.hero.subtitle, url: sharedUrl.href };
  }

  function openShareDialog(message = "") {
    const dialog = document.querySelector("#share-dialog");
    const status = dialog.querySelector("[data-share-status]");
    const systemButton = dialog.querySelector("[data-action='system-share']");
    const canSystemShare = typeof navigator.share === "function";
    dialog.classList.toggle("copy-only", !canSystemShare);
    systemButton.hidden = !canSystemShare;
    status.textContent = canSystemShare
      ? (message || "可以复制页面链接，或再次尝试打开系统分享面板。")
      : "复制页面链接后，即可发送给好友或分享到聊天。";
    if (!dialog.open) dialog.showModal();
  }

  async function copyShareLink() {
    const url = shareData().url;
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch (error) {
      const input = document.createElement("textarea");
      input.value = url;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      copied = document.execCommand("copy");
      input.remove();
    }
    if (copied) {
      document.querySelector("#share-dialog [data-share-status]").textContent = "页面链接已复制，可以直接粘贴到微信或聊天窗口。";
      showToast("页面链接已复制，可粘贴到微信");
    } else {
      openShareDialog(`自动复制未成功，请手动复制：${url}`);
    }
  }

  async function systemShare() {
    if (typeof navigator.share !== "function") {
      openShareDialog();
      return;
    }
    try {
      await Promise.race([
        navigator.share(shareData()),
        new Promise((_, reject) => setTimeout(() => reject(new Error("ShareTimeout")), 4000))
      ]);
    } catch (error) {
      if (error?.name !== "AbortError") openShareDialog("系统分享没有成功，请复制链接后发送。");
    }
  }

  /* ---------- 横滑 ---------- */

  function scrollRail(rail, direction) {
    const card = rail.querySelector(":scope > article");
    const amount = card ? card.getBoundingClientRect().width + 16 : rail.clientWidth * 0.85;
    rail.scrollBy({ left: direction * amount, behavior: "smooth" });
  }

  function bindRails() {
    document.querySelectorAll("[data-controls]").forEach((control) => {
      const rail = document.getElementById(control.dataset.controls);
      if (!rail) return;
      control.querySelectorAll("[data-dir]").forEach((button) => {
        button.addEventListener("click", () => scrollRail(rail, Number(button.dataset.dir)));
      });
    });

    document.querySelectorAll(".media-rail, .daily-rail").forEach((rail) => {
      rail.addEventListener("keydown", (event) => {
        if (event.key === "ArrowRight") scrollRail(rail, 1);
        if (event.key === "ArrowLeft") scrollRail(rail, -1);
      });
    });

    const dailyRail = document.querySelector("#daily-rail");
    const dayTabs = document.querySelector("#day-tabs");
    const dayCards = dailyRail ? [...dailyRail.querySelectorAll("[data-day-card]")] : [];
    const dayButtons = dayTabs ? [...dayTabs.querySelectorAll("[data-day-index]")] : [];
    let activeDayIndex = -1;
    let programmaticDayTarget = null;
    let programmaticDayStart = null;
    let dayScrollSettleTimer = 0;

    const setActiveDay = (index, revealTab = true) => {
      const safeIndex = Math.max(0, Math.min(dayCards.length - 1, index));
      const changed = safeIndex !== activeDayIndex;
      activeDayIndex = safeIndex;
      dayButtons.forEach((button, buttonIndex) => {
        const active = buttonIndex === safeIndex;
        button.classList.toggle("active", active);
        button.setAttribute("aria-selected", String(active));
        if (active) button.setAttribute("aria-current", "step");
        else button.removeAttribute("aria-current");
      });
      const activeButton = dayButtons[safeIndex];
      if (changed && revealTab && dayTabs && activeButton) {
        const tabsRect = dayTabs.getBoundingClientRect();
        const buttonRect = activeButton.getBoundingClientRect();
        const safeInset = 16;
        // 只有按钮将要离开可视区时才移动日期条，避免连续状态更新相互拉扯。
        if (buttonRect.left < tabsRect.left + safeInset || buttonRect.right > tabsRect.right - safeInset) {
          const tabLeft = dayTabs.scrollLeft + buttonRect.left - tabsRect.left;
          const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
          dayTabs.scrollTo({ left: tabLeft - (dayTabs.clientWidth - activeButton.offsetWidth) / 2, behavior });
        }
      }
    };

    const finishProgrammaticDayScroll = () => {
      clearTimeout(dayScrollSettleTimer);
      dayScrollSettleTimer = 0;
      if (programmaticDayTarget === null) return;
      const target = programmaticDayTarget;
      programmaticDayTarget = null;
      programmaticDayStart = null;
      setActiveDay(target);
    };

    const scheduleProgrammaticDaySettle = (delay = 320) => {
      clearTimeout(dayScrollSettleTimer);
      dayScrollSettleTimer = window.setTimeout(finishProgrammaticDayScroll, delay);
    };

    const scrollToDay = (index, behavior = "smooth") => {
      const card = dayCards[index];
      if (!dailyRail || !card) return;
      const railRect = dailyRail.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const target = dailyRail.scrollLeft + cardRect.left - railRect.left - (dailyRail.clientWidth - cardRect.width) / 2;
      const scrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : behavior;
      programmaticDayTarget = index;
      programmaticDayStart = activeDayIndex;
      dailyRail.scrollTo({ left: Math.max(0, target), behavior: scrollBehavior });
      // 保留原来的空间连续性：轨道经过哪个 Day，日期按钮就单向逐个跟进。
      // 点击当前卡片时可能不会产生 scroll 事件，兜底定时器负责最终归位。
      if (scrollBehavior === "auto") finishProgrammaticDayScroll();
      else scheduleProgrammaticDaySettle(1200);
    };

    if (dailyRail && dayCards.length) {
      let dayScrollFrame = 0;
      const updateDayFromScroll = () => {
        dayScrollFrame = 0;
        const railCenter = dailyRail.getBoundingClientRect().left + dailyRail.clientWidth / 2;
        let nearest = 0;
        let distance = Infinity;
        dayCards.forEach((card, index) => {
          const rect = card.getBoundingClientRect();
          const currentDistance = Math.abs(rect.left + rect.width / 2 - railCenter);
          if (currentDistance < distance) { nearest = index; distance = currentDistance; }
        });
        if (programmaticDayTarget !== null) {
          const start = programmaticDayStart ?? activeDayIndex;
          const direction = Math.sign(programmaticDayTarget - start);
          if (direction > 0) nearest = Math.min(programmaticDayTarget, Math.max(activeDayIndex, nearest));
          else if (direction < 0) nearest = Math.max(programmaticDayTarget, Math.min(activeDayIndex, nearest));
          else nearest = programmaticDayTarget;
        }
        setActiveDay(nearest);
      };
      dailyRail.addEventListener("scroll", () => {
        if (programmaticDayTarget !== null) {
          scheduleProgrammaticDaySettle();
        }
        if (!dayScrollFrame) dayScrollFrame = requestAnimationFrame(updateDayFromScroll);
      }, { passive: true });
      dailyRail.addEventListener("scrollend", () => {
        if (programmaticDayTarget !== null) {
          updateDayFromScroll();
          finishProgrammaticDayScroll();
        }
        else updateDayFromScroll();
      }, { passive: true });
      dailyRail.addEventListener("pointerdown", () => {
        programmaticDayTarget = null;
        programmaticDayStart = null;
        clearTimeout(dayScrollSettleTimer);
        dayScrollSettleTimer = 0;
      }, { passive: true });
      dayButtons.forEach((button) => {
        button.addEventListener("click", () => scrollToDay(Number(button.dataset.dayIndex)));
      });
      setActiveDay(0, false);
    }

    document.querySelectorAll("[data-goto-day]").forEach((link) => {
      link.addEventListener("click", () => {
        const index = Number(link.dataset.gotoDay);
        if (dailyRail && dayCards[index]) setTimeout(() => scrollToDay(index), 60);
      });
    });
  }

  /* ---------- 全局交互 ---------- */

  function bindGlobalInteractions() {
    const menuButton = document.querySelector(".menu-button");
    const menu = document.querySelector(".site-menu");
    const backdrop = document.querySelector(".menu-backdrop");
    const closeButton = menu.querySelector(".menu-top button");

    const setMenu = (open) => {
      menu.classList.toggle("open", open);
      menu.setAttribute("aria-hidden", String(!open));
      menuButton.setAttribute("aria-expanded", String(open));
      backdrop.hidden = !open;
      document.body.classList.toggle("menu-open", open);
    };
    menuButton.addEventListener("click", () => setMenu(!menu.classList.contains("open")));
    closeButton.addEventListener("click", () => setMenu(false));
    backdrop.addEventListener("click", () => setMenu(false));
    menu.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => setMenu(false)));

    document.addEventListener("toggle", (event) => {
      const openedCard = event.target;
      if (!(openedCard instanceof HTMLDetailsElement) || !openedCard.matches("details.hotel-row") || !openedCard.open) return;
      if (document.body.classList.contains("edit-mode")) return;
      document.querySelectorAll("details.hotel-row[open]").forEach((card) => {
        if (card !== openedCard) card.open = false;
      });
    }, true);

    document.addEventListener("click", async (event) => {
      if (document.body.classList.contains("edit-mode") && event.target.closest("[data-editable]")) return;
      const action = event.target.closest("[data-action]")?.dataset.action;
      if (action === "top") window.scrollTo({ top: 0, behavior: "smooth" });
      if (action === "download") document.querySelector("#download-dialog").showModal();
      if (action === "share") openShareDialog("请选择复制页面链接，或使用设备的系统分享功能。");
      if (action === "copy-link") await copyShareLink();
      if (action === "system-share") await systemShare();
      if (action === "view-file") {
        const btn = event.target.closest("[data-action='view-file']");
        const index = Number(btn?.closest("[data-file-index]")?.dataset.fileIndex);
        const file = Number.isInteger(index) ? state.downloads.files[index] : null;
        const src = file?.src || btn?.dataset.fileSrc || "";
        const name = file?.name || btn?.dataset.fileName || "file";
        const note = file?.note || btn?.dataset.fileNote || "";
        if (!src) return;
        const ext = (name.split(".").pop() || "").toLowerCase();
        const isPdf = ext === "pdf" || src.startsWith("data:application/pdf");
        const previewSrc = file?.previewSrc || src;
        const previewIsPdf = /\.pdf(?:[?#].*)?$/i.test(previewSrc) || previewSrc.startsWith("data:application/pdf");
        const hasPagePreview = Array.isArray(file?.previewPages) && file.previewPages.length > 0;
        if (isPdf || previewIsPdf || hasPagePreview) {
          const sourceDialog = btn.closest("dialog");
          reopenDownloadDialogAfterPdf = sourceDialog?.id === "download-dialog";
          if (reopenDownloadDialogAfterPdf) sourceDialog.close();
          openPdfViewer(previewSrc, name, note, file?.previewPages || [], src, name);
        } else {
          reopenDownloadDialogAfterPdf = false;
          window.open(previewFileUrl(src), "_blank", "noopener");
        }
        return;
      }

      const routeCard = event.target.closest("[data-route-card]");
      if (routeCard && !document.body.classList.contains("edit-mode")) {
        const opened = setRouteMarqueeCard(routeCard);
        if (opened) routeCard.focus({ preventScroll: true });
        else routeCard.blur();
        return;
      }

      if (!event.target.closest("[data-route-strip]")) clearRouteMarquees();

      const cosmosHotspot = event.target.closest("[data-scene-index]");
      if (cosmosHotspot && !document.body.classList.contains("edit-mode")) {
        const explorer = cosmosHotspot.closest("[data-cosmos-explorer]");
        setCosmosScene(explorer, Number(cosmosHotspot.dataset.sceneIndex));
        cosmosHotspot.focus({ preventScroll: true });
        return;
      }

      const experienceNode = event.target.closest("[data-exp-index]");
      if (experienceNode && !document.body.classList.contains("edit-mode")) {
        const shell = experienceNode.closest("[data-exp-orbit]");
        setExperienceActive(shell, Number(experienceNode.dataset.expIndex));
        experienceNode.focus({ preventScroll: true });
        return;
      }

      const activeCosmos = document.querySelector("[data-cosmos-explorer].has-active");
      if (activeCosmos && !event.target.closest(".cosmos-info-panel")) {
        clearCosmosScene(activeCosmos);
      }

      const image = event.target.closest("img.zoomable");
      if (image && !image.closest(".hotel-slide") && !document.body.classList.contains("edit-mode")) {
        const lightbox = document.querySelector("#lightbox");
        lightbox.querySelector("img").src = image.src;
        lightbox.querySelector("img").alt = image.alt;
        lightbox.querySelector("p").textContent = image.alt;
        lightbox.showModal();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (document.body.classList.contains("edit-mode") || !["Enter", " "].includes(event.key)) return;
      const cosmosHotspot = event.target.closest?.("[data-scene-index]");
      if (cosmosHotspot) {
        event.preventDefault();
        setCosmosScene(cosmosHotspot.closest("[data-cosmos-explorer]"), Number(cosmosHotspot.dataset.sceneIndex));
        return;
      }
      const routeCard = event.target.closest?.("[data-route-card]");
      if (routeCard) {
        event.preventDefault();
        const opened = setRouteMarqueeCard(routeCard);
        if (opened) routeCard.focus({ preventScroll: true });
        else routeCard.blur();
        return;
      }
      const experienceNode = event.target.closest?.("[data-exp-index]");
      if (experienceNode) {
        event.preventDefault();
        setExperienceActive(experienceNode.closest("[data-exp-orbit]"), Number(experienceNode.dataset.expIndex));
      }
    });

    document.querySelectorAll("dialog .dialog-close").forEach((button) => {
      button.addEventListener("click", () => button.closest("dialog").close());
    });
    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
      });
    });
    document.querySelector("#pdf-viewer")?.addEventListener("close", () => {
      const shouldReopenDownloads = reopenDownloadDialogAfterPdf;
      reopenDownloadDialogAfterPdf = false;
      cancelActivePdfWork();
      document.querySelector("#pdf-viewer .pdf-viewer-pages").replaceChildren();
      document.querySelector("#pdf-viewer").classList.remove("is-native-preview", "is-image-preview");
      setPdfStatus("");
      if (shouldReopenDownloads) {
        requestAnimationFrame(() => {
          const downloadDialog = document.querySelector("#download-dialog");
          if (!downloadDialog.open) downloadDialog.showModal();
        });
      }
    });

    window.addEventListener("scroll", () => {
      const total = document.documentElement.scrollHeight - window.innerHeight;
      const progress = total > 0 ? (window.scrollY / total) * 100 : 0;
      document.querySelector(".scroll-progress span").style.width = `${progress}%`;
      document.querySelector(".site-header").classList.toggle("scrolled", window.scrollY > 24);
      document.querySelector(".action-bar").classList.toggle("visible", window.scrollY > window.innerHeight * 0.7);
    }, { passive: true });
  }

  function showToast(message) {
    let toast = document.querySelector(".toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove("show"), 2200);
  }

  window.TravelApp = {
    STORAGE_KEY,
    STORAGE_VERSION,
    render,
    getState: () => state,
    getOriginal: () => originalData,
    replaceState: (nextState) => { state = normalizeState(nextState); render(); },
    getPath(path) {
      if (!path) return undefined;
      return path.split(".").reduce((value, key) => value?.[key], state);
    },
    setPath(path, value) {
      const keys = path.split(".");
      const last = keys.pop();
      const target = keys.reduce((value, key) => value?.[key], state);
      if (target) target[last] = value;
    },
    save() {
      const envelope = {
        storageVersion: STORAGE_VERSION,
        schemaVersion: originalData.schemaVersion,
        savedAt: new Date().toISOString(),
        data: state
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
    },
    clearSaved() {
      localStorage.removeItem(STORAGE_KEY);
    },
    showToast,
    buildPdfPreviewPages
  };

  render();
  bindGlobalInteractions();
})();
