(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

  const elements = {
    root: document.documentElement,
    themeButton: $("#themeButton"),
    themeLabel: $("#themeLabel"),
    themeMenu: $("#themeMenu"),
    status: $("#statusPill"),
    fileInput: $("#fileInput"),
    choose: $("#chooseButton"),
    paste: $("#pasteButton"),
    dropCard: $("#dropCard"),
    sourceLabel: $("#sourceLabel"),
    dropOverlay: $("#dropOverlay"),
    previewFrame: $("#previewFrame"),
    previewCanvas: $("#previewCanvas"),
    emptyPreview: $("#emptyPreview"),
    fileMeta: $("#fileMeta"),
    process: $("#processButton"),
    progress: $("#progressBar"),
    saveOriginal: $("#saveOriginal"),
    saveScaled: $("#saveScaled"),
    saveZip: $("#saveZip"),
    openFolder: $("#openFolder"),
    toast: $("#toast"),
  };

  const state = {
    themeMode: localStorage.getItem("perfect-pixel-theme") || "system",
    sourceCanvas: null,
    sourceName: "pixel_art.png",
    sourceType: "image/png",
    result: null,
    view: "source",
    busy: false,
    currentPreset: "smart",
    dragDepth: 0,
    toastTimer: 0,
  };

  const themeNames = { system: "跟随系统", light: "浅色", dark: "深色" };
  const mediaTheme = matchMedia("(prefers-color-scheme: light)");

  function applyTheme(mode = state.themeMode) {
    state.themeMode = mode;
    const effective = mode === "system" ? (mediaTheme.matches ? "light" : "dark") : mode;
    elements.root.dataset.theme = effective;
    elements.themeLabel.textContent = themeNames[mode];
    $("meta[name='theme-color']").setAttribute("content", effective === "light" ? "#f5f7f6" : "#0b1014");
    $$("button[data-theme]", elements.themeMenu).forEach((button) => {
      $("span", button).textContent = button.dataset.theme === mode ? "✓" : "";
    });
    localStorage.setItem("perfect-pixel-theme", mode);
    requestAnimationFrame(drawPreview);
  }

  function setStatus(text, kind = "normal") {
    elements.status.textContent = text;
    elements.status.classList.toggle("working", kind === "working");
    elements.status.classList.toggle("error", kind === "error");
  }

  function showToast(text) {
    clearTimeout(state.toastTimer);
    elements.toast.textContent = text;
    elements.toast.hidden = false;
    state.toastTimer = setTimeout(() => {
      elements.toast.hidden = true;
    }, 3200);
  }

  function updateRange(input, output, formatter = (value) => value) {
    const refresh = () => {
      const value = Number(input.value);
      const ratio = ((value - Number(input.min)) / (Number(input.max) - Number(input.min))) * 100;
      input.style.setProperty("--fill", `${ratio}%`);
      output.textContent = formatter(value);
    };
    input.addEventListener("input", refresh);
    refresh();
  }

  const rangeBindings = [
    ["scaleFactor", "scaleFactorValue", (v) => `${v}x`],
    ["maxColors", "maxColorsValue", (v) => (v === 0 ? "不限" : `${v}`)],
    ["posterizeBits", "posterizeBitsValue", (v) => `${v} bit`],
    ["minPixelSize", "minPixelSizeValue", (v) => `${Number.isInteger(v) ? v : v.toFixed(1)} px`],
    ["peakWidth", "peakWidthValue", (v) => `${v}`],
    ["refineIntensity", "refineIntensityValue", (v) => v.toFixed(2)],
    ["dominantThreshold", "dominantThresholdValue", (v) => v.toFixed(2)],
    ["antialiasThreshold", "antialiasThresholdValue", (v) => `${v}`],
    ["backgroundTolerance", "backgroundToleranceValue", (v) => `${v}`],
    ["alphaThreshold", "alphaThresholdValue", (v) => `${v}`],
  ];
  rangeBindings.forEach(([input, output, formatter]) => updateRange($(`#${input}`), $(`#${output}`), formatter));

  const presets = {
    smart: {
      sampleMethod: "center",
      maxColors: 0,
      posterizeEnabled: false,
      morphCleanup: false,
      backgroundEnabled: false,
      alphaBinarize: false,
    },
    original: {
      sampleMethod: "median",
      maxColors: 0,
      posterizeEnabled: false,
      morphCleanup: false,
      backgroundEnabled: false,
      alphaBinarize: false,
    },
    retro: {
      sampleMethod: "majority",
      maxColors: 16,
      posterizeEnabled: true,
      posterizeBits: 5,
      morphCleanup: true,
      backgroundEnabled: false,
      alphaBinarize: false,
    },
    transparent: {
      sampleMethod: "center",
      maxColors: 0,
      posterizeEnabled: false,
      morphCleanup: false,
      backgroundEnabled: true,
      backgroundTransparent: true,
      alphaBinarize: true,
    },
  };

  const presetNames = {
    smart: "智能优化",
    original: "保留原色",
    retro: "复古限色",
    transparent: "透明背景",
  };

  function applyPreset(name) {
    const values = presets[name];
    Object.entries(values).forEach(([id, value]) => {
      const input = $(`#${id}`);
      if (!input) return;
      if (input.type === "checkbox") input.checked = value;
      else input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    state.currentPreset = name;
    $$("[data-preset]").forEach((button) => button.classList.toggle("selected", button.dataset.preset === name));
    setStatus(`已应用“${presetNames[name]}”预设`);
  }

  function getSettings() {
    const number = (id) => Number($(`#${id}`).value);
    const checked = (id) => $(`#${id}`).checked;
    const gridWidth = Math.trunc(number("gridWidth") || 0);
    const gridHeight = Math.trunc(number("gridHeight") || 0);
    if (gridWidth < 0 || gridHeight < 0) throw new Error("手动网格宽和高不能小于 0。");
    if ((gridWidth > 0) !== (gridHeight > 0)) throw new Error("手动网格的宽和高需要同时填写。");
    return {
      sampleMethod: $("#sampleMethod").value,
      processingOrder: $("#processingOrder").value,
      scaleFactor: Math.max(1, Math.trunc(number("scaleFactor"))),
      maxColors: Math.trunc(number("maxColors")),
      colorSpace: $("#colorSpace").value,
      posterizeEnabled: checked("posterizeEnabled"),
      posterizeBits: Math.trunc(number("posterizeBits")),
      gridWidth,
      gridHeight,
      minPixelSize: number("minPixelSize"),
      peakWidth: Math.trunc(number("peakWidth")),
      refineIntensity: number("refineIntensity"),
      fixSquare: checked("fixSquare"),
      dominantEnabled: checked("dominantEnabled"),
      dominantThreshold: number("dominantThreshold"),
      morphCleanup: checked("morphCleanup"),
      antialiasCleanup: checked("antialiasCleanup"),
      antialiasThreshold: number("antialiasThreshold"),
      backgroundEnabled: checked("backgroundEnabled"),
      backgroundColor: $("#backgroundColorText").value,
      backgroundTolerance: number("backgroundTolerance"),
      backgroundTransparent: checked("backgroundTransparent"),
      alphaBinarize: checked("alphaBinarize"),
      alphaThreshold: Math.trunc(number("alphaThreshold")),
    };
  }

  function canvasFromImage(source, width = source.width, height = source.height, smoothing = true) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.imageSmoothingEnabled = smoothing;
    context.drawImage(source, 0, 0, width, height);
    return canvas;
  }

  async function decodeImage(file) {
    if ("createImageBitmap" in window) {
      try {
        return await createImageBitmap(file);
      } catch (_) {
        // Safari and older browsers fall back to an object URL.
      }
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.decoding = "async";
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function isSupportedImage(file) {
    return file && (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name || ""));
  }

  async function loadFile(file) {
    if (state.busy) return;
    if (!isSupportedImage(file)) {
      setStatus("拖入的文件不是受支持的图片", "error");
      showToast("请选择 PNG、JPG、WEBP、GIF、BMP 或 TIFF 图片。");
      return;
    }
    try {
      setStatus("正在读取图片…", "working");
      const image = await decodeImage(file);
      const width = image.width;
      const height = image.height;
      if (width < 2 || height < 2) throw new Error("图片尺寸太小，至少需要 2 × 2 像素。");
      state.sourceCanvas = canvasFromImage(image);
      if (typeof image.close === "function") image.close();
      state.sourceName = file.name || "clipboard.png";
      state.sourceType = file.type || "image/png";
      state.result = null;
      state.view = "source";
      elements.sourceLabel.innerHTML = `${escapeHtml(state.sourceName)}<br>${width} × ${height}&nbsp;&nbsp;·&nbsp;&nbsp;${hasAlpha(state.sourceCanvas) ? "RGBA" : "RGB"}`;
      elements.fileMeta.textContent = `${state.sourceName}   ${width} × ${height}`;
      resetResult();
      refreshTabs();
      drawPreview(true);
      setStatus("图片已就绪，点击“开始精修”");
    } catch (error) {
      setStatus("无法打开图片", "error");
      showToast(error.message || "文件可能已损坏或格式不受支持。");
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[character]));
  }

  function hasAlpha(canvas) {
    const data = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    for (let index = 3; index < data.length; index += 4) if (data[index] < 255) return true;
    return false;
  }

  function resetResult() {
    elements.progress.className = "";
    elements.progress.style.width = "0";
    $("#metricGrid").textContent = "—";
    $("#metricSize").textContent = "—";
    $("#metricColors").textContent = "—";
    $("#metricFormat").textContent = "—";
    [elements.saveOriginal, elements.saveScaled, elements.saveZip, elements.openFolder].forEach((button) => { button.disabled = true; });
  }

  function refreshTabs() {
    $$("[data-view]").forEach((button) => {
      const enabled = button.dataset.view === "source" || Boolean(state.result);
      button.disabled = !enabled;
      const selected = button.dataset.view === state.view;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-selected", String(selected));
    });
  }

  function setView(view) {
    if (view !== "source" && !state.result) {
      setStatus("先完成一次精修，才能查看结果");
      return;
    }
    state.view = view;
    refreshTabs();
    drawPreview();
  }

  function drawPreview(animate = false) {
    const canvas = elements.previewCanvas;
    const width = elements.previewFrame.clientWidth;
    const height = elements.previewFrame.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    if (!state.sourceCanvas) {
      elements.previewFrame.classList.add("empty");
      elements.emptyPreview.hidden = false;
      return;
    }
    elements.previewFrame.classList.remove("empty");
    elements.emptyPreview.hidden = true;
    const source = state.view === "source"
      ? state.sourceCanvas
      : state.view === "original"
        ? state.result.originalCanvas
        : state.result.scaledCanvas;
    const availableWidth = Math.max(100, width - 72);
    const availableHeight = Math.max(100, height - 72);
    let scale = Math.min(availableWidth / source.width, availableHeight / source.height);
    if (state.view !== "source" && scale > 1) scale = Math.max(1, Math.floor(scale));
    const drawWidth = Math.max(1, Math.floor(source.width * scale));
    const drawHeight = Math.max(1, Math.floor(source.height * scale));
    const x = Math.floor((width - drawWidth) / 2);
    const y = Math.floor((height - drawHeight) / 2);
    context.imageSmoothingEnabled = state.view === "source";
    const lineColor = getComputedStyle(elements.root).getPropertyValue("--line").trim();
    context.strokeStyle = lineColor;
    context.lineWidth = 1;
    context.strokeRect(x - 1.5, y - 1.5, drawWidth + 3, drawHeight + 3);
    context.drawImage(source, x, y, drawWidth, drawHeight);
    if (animate) {
      canvas.classList.remove("image-enter");
      void canvas.offsetWidth;
      canvas.classList.add("image-enter");
    }
  }

  function edgeProjection(imageData, axis) {
    const { data, width, height } = imageData;
    const length = axis === "x" ? width : height;
    const cross = axis === "x" ? height : width;
    const projection = new Float64Array(length);
    const step = Math.max(1, Math.floor(cross / 180));
    for (let position = 1; position < length; position += 1) {
      let total = 0;
      let samples = 0;
      for (let other = 0; other < cross; other += step) {
        const a = axis === "x" ? (other * width + position) * 4 : (position * width + other) * 4;
        const b = axis === "x" ? a - 4 : a - width * 4;
        total += Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]);
        samples += 1;
      }
      projection[position] = total / Math.max(1, samples);
    }
    return projection;
  }

  function detectGridCount(projection, minCellSize, peakWidth) {
    const length = projection.length;
    const average = projection.reduce((sum, value) => sum + value, 0) / Math.max(1, length - 1);
    const maxCount = Math.min(128, Math.max(2, Math.floor(length / Math.max(1, minCellSize))));
    let bestCount = Math.max(2, Math.min(32, Math.round(length / Math.max(minCellSize, 8))));
    let bestScore = -Infinity;
    const radius = Math.max(0, Math.min(3, Math.floor(peakWidth / 3)));
    for (let count = 2; count <= maxCount; count += 1) {
      let boundaryTotal = 0;
      for (let index = 1; index < count; index += 1) {
        const boundary = Math.round((index * length) / count);
        let local = projection[boundary] || 0;
        for (let offset = 1; offset <= radius; offset += 1) {
          local = Math.max(local, projection[boundary - offset] || 0, projection[boundary + offset] || 0);
        }
        boundaryTotal += local;
      }
      const boundaryAverage = boundaryTotal / (count - 1);
      const cellSize = length / count;
      const score = (boundaryAverage - average * 0.28) * Math.log2(count + 1) - Math.abs(cellSize - Math.round(cellSize)) * 0.35;
      if (score > bestScore) {
        bestScore = score;
        bestCount = count;
      }
    }
    return bestCount;
  }

  function sampleCell(data, sourceWidth, sourceHeight, x0, y0, x1, y1, settings) {
    const centerX = Math.min(sourceWidth - 1, Math.floor((x0 + x1) / 2));
    const centerY = Math.min(sourceHeight - 1, Math.floor((y0 + y1) / 2));
    if (settings.sampleMethod === "center" && !settings.dominantEnabled) {
      const index = (centerY * sourceWidth + centerX) * 4;
      return [data[index], data[index + 1], data[index + 2], data[index + 3]];
    }

    const values = [[], [], [], []];
    const counts = new Map();
    const stepX = Math.max(1, Math.ceil((x1 - x0) / 8));
    const stepY = Math.max(1, Math.ceil((y1 - y0) / 8));
    let sampleCount = 0;
    for (let y = y0; y < y1; y += stepY) {
      for (let x = x0; x < x1; x += stepX) {
        const index = (Math.min(sourceHeight - 1, y) * sourceWidth + Math.min(sourceWidth - 1, x)) * 4;
        const pixel = [data[index], data[index + 1], data[index + 2], data[index + 3]];
        pixel.forEach((value, channel) => values[channel].push(value));
        const key = pixel.join(",");
        counts.set(key, (counts.get(key) || 0) + 1);
        sampleCount += 1;
      }
    }
    let dominantKey = "";
    let dominantCount = -1;
    counts.forEach((count, key) => {
      if (count > dominantCount) { dominantKey = key; dominantCount = count; }
    });
    if (settings.sampleMethod === "majority" || (settings.dominantEnabled && dominantCount / sampleCount >= settings.dominantThreshold)) {
      return dominantKey.split(",").map(Number);
    }
    if (settings.sampleMethod === "median") {
      return values.map((channel) => {
        channel.sort((a, b) => a - b);
        return channel[Math.floor(channel.length / 2)];
      });
    }
    const center = (centerY * sourceWidth + centerX) * 4;
    return [data[center], data[center + 1], data[center + 2], data[center + 3]];
  }

  function sampleGrid(imageData, gridWidth, gridHeight, settings) {
    const output = new Uint8ClampedArray(gridWidth * gridHeight * 4);
    for (let row = 0; row < gridHeight; row += 1) {
      const y0 = Math.floor((row * imageData.height) / gridHeight);
      const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * imageData.height) / gridHeight));
      for (let column = 0; column < gridWidth; column += 1) {
        const x0 = Math.floor((column * imageData.width) / gridWidth);
        const x1 = Math.max(x0 + 1, Math.floor(((column + 1) * imageData.width) / gridWidth));
        const pixel = sampleCell(imageData.data, imageData.width, imageData.height, x0, y0, x1, y1, settings);
        output.set(pixel, (row * gridWidth + column) * 4);
      }
    }
    return new ImageData(output, gridWidth, gridHeight);
  }

  function posterize(imageData, bits) {
    const step = 256 / 2 ** bits;
    const data = imageData.data;
    for (let index = 0; index < data.length; index += 4) {
      for (let channel = 0; channel < 3; channel += 1) data[index + channel] = Math.min(255, Math.floor(data[index + channel] / step) * step + step / 2);
    }
  }

  function rgbToOklab(rgb) {
    const linear = rgb.map((value) => {
      const normalized = value / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    const l = 0.4122214708 * linear[0] + 0.5363325363 * linear[1] + 0.0514459929 * linear[2];
    const m = 0.2119034982 * linear[0] + 0.6806995451 * linear[1] + 0.1073969566 * linear[2];
    const s = 0.0883024619 * linear[0] + 0.2164607794 * linear[1] + 0.6652567587 * linear[2];
    const a = [Math.cbrt(Math.max(0, l)), Math.cbrt(Math.max(0, m)), Math.cbrt(Math.max(0, s))];
    return [0.2104542553 * a[0] + 0.793617785 * a[1] - 0.0040720468 * a[2], 1.9779984951 * a[0] - 2.428592205 * a[1] + 0.4505937099 * a[2], 0.0259040371 * a[0] + 0.7827717662 * a[1] - 0.808675766 * a[2]];
  }

  function distanceSquared(a, b) {
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  }

  function reduceColors(imageData, maxColors, colorSpace) {
    if (maxColors <= 0) return;
    const data = imageData.data;
    const colors = new Map();
    for (let index = 0; index < data.length; index += 4) {
      const key = `${data[index]},${data[index + 1]},${data[index + 2]}`;
      colors.set(key, (colors.get(key) || 0) + 1);
    }
    if (colors.size <= maxColors) return;
    const entries = [...colors.entries()].map(([key, count]) => {
      const rgb = key.split(",").map(Number);
      return { key, count, rgb, space: colorSpace === "OKLab" ? rgbToOklab(rgb) : rgb };
    });
    const palette = [entries.reduce((best, entry) => entry.count > best.count ? entry : best, entries[0])];
    const minimum = new Float64Array(entries.length).fill(Infinity);
    while (palette.length < maxColors) {
      let bestIndex = 0;
      let bestScore = -1;
      const latest = palette[palette.length - 1];
      entries.forEach((entry, index) => {
        minimum[index] = Math.min(minimum[index], distanceSquared(entry.space, latest.space));
        const score = minimum[index] * (1 + (entry.count / data.length) * 20);
        if (!palette.includes(entry) && score > bestScore) { bestScore = score; bestIndex = index; }
      });
      palette.push(entries[bestIndex]);
    }
    const mapping = new Map();
    entries.forEach((entry) => {
      let best = palette[0];
      let bestDistance = distanceSquared(entry.space, best.space);
      for (let index = 1; index < palette.length; index += 1) {
        const distance = distanceSquared(entry.space, palette[index].space);
        if (distance < bestDistance) { best = palette[index]; bestDistance = distance; }
      }
      mapping.set(entry.key, best.rgb);
    });
    for (let index = 0; index < data.length; index += 4) {
      const replacement = mapping.get(`${data[index]},${data[index + 1]},${data[index + 2]}`);
      data[index] = replacement[0]; data[index + 1] = replacement[1]; data[index + 2] = replacement[2];
    }
  }

  function morphologicalCleanup(imageData) {
    const { width, height, data } = imageData;
    const source = new Uint8ClampedArray(data);
    const keyAt = (x, y) => {
      const index = (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * 4;
      return `${source[index]},${source[index + 1]},${source[index + 2]},${source[index + 3]}`;
    };
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const current = keyAt(x, y);
        const neighbours = [keyAt(x, y - 1), keyAt(x, y + 1), keyAt(x - 1, y), keyAt(x + 1, y)];
        if (neighbours.every((key) => key !== current)) {
          const counts = new Map();
          neighbours.forEach((key) => counts.set(key, (counts.get(key) || 0) + 1));
          const replacement = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
          data.set(replacement, (y * width + x) * 4);
        }
      }
    }
  }

  function antialiasCleanup(imageData, threshold) {
    const { width, height, data } = imageData;
    const source = new Uint8ClampedArray(data);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const channels = [[], [], []];
        for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const index = (Math.max(0, Math.min(height - 1, y + dy)) * width + Math.max(0, Math.min(width - 1, x + dx))) * 4;
          for (let c = 0; c < 3; c += 1) channels[c].push(source[index + c]);
        }
        const median = channels.map((values) => values.sort((a, b) => a - b)[4]);
        const index = (y * width + x) * 4;
        const distance = Math.sqrt((source[index] - median[0]) ** 2 + (source[index + 1] - median[1]) ** 2 + (source[index + 2] - median[2]) ** 2);
        if (distance > 0 && distance < threshold) { data[index] = median[0]; data[index + 1] = median[1]; data[index + 2] = median[2]; }
      }
    }
  }

  function parseHexColor(value) {
    const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
    const hex = match ? match[1] : "ffffff";
    return [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  }

  function processTransparency(imageData, settings) {
    const data = imageData.data;
    const background = parseHexColor(settings.backgroundColor);
    if (settings.backgroundEnabled) {
      for (let index = 0; index < data.length; index += 4) {
        const distance = Math.sqrt((data[index] - background[0]) ** 2 + (data[index + 1] - background[1]) ** 2 + (data[index + 2] - background[2]) ** 2);
        if (distance <= settings.backgroundTolerance) {
          if (settings.backgroundTransparent) data[index + 3] = 0;
          else { data[index] = background[0]; data[index + 1] = background[1]; data[index + 2] = background[2]; }
        }
      }
    }
    if (settings.alphaBinarize) for (let index = 3; index < data.length; index += 4) data[index] = data[index] >= settings.alphaThreshold ? 255 : 0;
  }

  function canvasFromImageData(imageData) {
    const canvas = document.createElement("canvas");
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    canvas.getContext("2d").putImageData(imageData, 0, 0);
    return canvas;
  }

  function countColors(imageData) {
    const colors = new Set();
    for (let index = 0; index < imageData.data.length; index += 4) if (imageData.data[index + 3] > 0) colors.add(`${imageData.data[index]},${imageData.data[index + 1]},${imageData.data[index + 2]}`);
    return colors.size;
  }

  async function startProcessing() {
    if (state.busy) return;
    if (!state.sourceCanvas) {
      setStatus("请先导入图片", "error");
      showToast("选择或粘贴一张图片后，就可以开始精修。");
      return;
    }
    let settings;
    try {
      settings = getSettings();
      if (settings.gridWidth > state.sourceCanvas.width || settings.gridHeight > state.sourceCanvas.height) throw new Error(`手动网格不能大于原图尺寸：当前原图为 ${state.sourceCanvas.width} × ${state.sourceCanvas.height}。`);
    } catch (error) {
      setStatus("参数需要调整", "error");
      showToast(error.message);
      return;
    }

    state.busy = true;
    elements.process.disabled = true;
    elements.process.textContent = "正在精修…";
    [elements.saveOriginal, elements.saveScaled, elements.saveZip].forEach((button) => { button.disabled = true; });
    elements.progress.style.width = "32%";
    elements.progress.className = "indeterminate";
    setStatus("正在读取颜色与网格…", "working");
    await sleep(30);

    try {
      const sourceContext = state.sourceCanvas.getContext("2d", { willReadFrequently: true });
      const imageData = sourceContext.getImageData(0, 0, state.sourceCanvas.width, state.sourceCanvas.height);
      let gridWidth = settings.gridWidth;
      let gridHeight = settings.gridHeight;
      if (!gridWidth) {
        setStatus("正在校正像素网格…", "working");
        await sleep(25);
        gridWidth = detectGridCount(edgeProjection(imageData, "x"), settings.minPixelSize, settings.peakWidth);
        gridHeight = detectGridCount(edgeProjection(imageData, "y"), settings.minPixelSize, settings.peakWidth);
        if (settings.fixSquare && Math.abs(gridWidth - gridHeight) === 1) {
          const size = Math.min(gridWidth, gridHeight);
          gridWidth = size; gridHeight = size;
        }
      }

      let output = sampleGrid(imageData, gridWidth, gridHeight, settings);
      setStatus("正在精修颜色与边缘…", "working");
      await sleep(20);
      if (settings.posterizeEnabled) posterize(output, settings.posterizeBits);
      if (settings.maxColors > 0) reduceColors(output, settings.maxColors, settings.colorSpace);
      if (settings.morphCleanup) morphologicalCleanup(output);
      if (settings.antialiasCleanup) antialiasCleanup(output, settings.antialiasThreshold);
      processTransparency(output, settings);

      const originalCanvas = canvasFromImageData(output);
      const scaledCanvas = canvasFromImage(originalCanvas, output.width * settings.scaleFactor, output.height * settings.scaleFactor, false);
      state.result = {
        originalCanvas,
        scaledCanvas,
        imageData: output,
        gridWidth: output.width,
        gridHeight: output.height,
        scaleFactor: settings.scaleFactor,
        colorCount: countColors(output),
        hasAlpha: [...output.data].some((value, index) => index % 4 === 3 && value < 255),
        settings,
      };
      state.view = "scaled";
      $("#metricGrid").textContent = `${output.width} × ${output.height}`;
      $("#metricSize").textContent = `${scaledCanvas.width} × ${scaledCanvas.height}`;
      $("#metricColors").textContent = `${state.result.colorCount} 种`;
      $("#metricFormat").textContent = state.result.hasAlpha ? "PNG · RGBA" : "PNG · RGB";
      elements.progress.className = "";
      elements.progress.style.width = "100%";
      [elements.saveOriginal, elements.saveScaled, elements.saveZip, elements.openFolder].forEach((button) => { button.disabled = false; });
      refreshTabs();
      drawPreview(true);
      setStatus("精修完成，可以保存 PNG 或导出 ZIP");
    } catch (error) {
      elements.progress.className = "";
      elements.progress.style.width = "0";
      setStatus("处理失败，请调整参数", "error");
      showToast(error.message || "浏览器处理图片时遇到了问题。");
    } finally {
      state.busy = false;
      elements.process.disabled = false;
      elements.process.textContent = state.result ? "重新精修" : "开始精修";
    }
  }

  function safeStem(name) {
    return (name.replace(/\.[^.]+$/, "").trim() || "pixel_art").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[ .]+$/, "").slice(0, 80) || "pixel_art";
  }

  function resultNames() {
    const stem = safeStem(state.sourceName);
    const size = `${state.result.gridWidth}x${state.result.gridHeight}`;
    return {
      original: `${stem}_perfect_${size}.png`,
      scaled: `${stem}_perfect_${size}_${state.result.scaleFactor}x.png`,
      zip: `${stem}_perfect_${size}.zip`,
    };
  }

  function canvasBlob(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法生成 PNG。")), "image/png"));
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`已保存：${filename}`);
  }

  async function saveCanvas(kind) {
    if (!state.result) return;
    const names = resultNames();
    const canvas = kind === "original" ? state.result.originalCanvas : state.result.scaledCanvas;
    downloadBlob(await canvasBlob(canvas), names[kind]);
  }

  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      table[index] = value >>> 0;
    }
    return table;
  })();

  function crc32(data) {
    let crc = 0xffffffff;
    for (const value of data) crc = crcTable[(crc ^ value) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function write16(view, offset, value) { view.setUint16(offset, value, true); }
  function write32(view, offset, value) { view.setUint32(offset, value >>> 0, true); }
  function concatArrays(arrays) {
    const output = new Uint8Array(arrays.reduce((sum, array) => sum + array.length, 0));
    let offset = 0;
    arrays.forEach((array) => { output.set(array, offset); offset += array.length; });
    return output;
  }

  function createZip(files) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let localOffset = 0;
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    files.forEach(({ name, data }) => {
      const nameBytes = encoder.encode(name);
      const checksum = crc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const localView = new DataView(local.buffer);
      write32(localView, 0, 0x04034b50); write16(localView, 4, 20); write16(localView, 6, 0x0800); write16(localView, 8, 0);
      write16(localView, 10, dosTime); write16(localView, 12, dosDate); write32(localView, 14, checksum); write32(localView, 18, data.length); write32(localView, 22, data.length);
      write16(localView, 26, nameBytes.length); write16(localView, 28, 0); local.set(nameBytes, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      const centralView = new DataView(central.buffer);
      write32(centralView, 0, 0x02014b50); write16(centralView, 4, 20); write16(centralView, 6, 20); write16(centralView, 8, 0x0800); write16(centralView, 10, 0);
      write16(centralView, 12, dosTime); write16(centralView, 14, dosDate); write32(centralView, 16, checksum); write32(centralView, 20, data.length); write32(centralView, 24, data.length);
      write16(centralView, 28, nameBytes.length); write16(centralView, 30, 0); write16(centralView, 32, 0); write16(centralView, 34, 0); write16(centralView, 36, 0);
      write32(centralView, 38, 0); write32(centralView, 42, localOffset); central.set(nameBytes, 46);
      centralParts.push(central);
      localOffset += local.length + data.length;
    });
    const centralData = concatArrays(centralParts);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    write32(endView, 0, 0x06054b50); write16(endView, 4, 0); write16(endView, 6, 0); write16(endView, 8, files.length); write16(endView, 10, files.length);
    write32(endView, 12, centralData.length); write32(endView, 16, localOffset); write16(endView, 20, 0);
    return new Blob([...localParts, centralData, end], { type: "application/zip" });
  }

  function reportText() {
    const result = state.result;
    const settings = result.settings;
    const sampling = { center: "中心取样", median: "中位数", majority: "多数色" }[settings.sampleMethod];
    const rows = [
      "Perfect Pixel 处理报告",
      "============================",
      `原图尺寸：${state.sourceCanvas.width} × ${state.sourceCanvas.height}`,
      `像素网格：${result.gridWidth} × ${result.gridHeight}`,
      `放大尺寸：${result.scaledCanvas.width} × ${result.scaledCanvas.height} (${result.scaleFactor}x)`,
      `实际颜色：${result.colorCount} 种`,
      `采样方式：${sampling}`,
      `处理顺序：${settings.processingOrder === "align_first" ? "先对齐，再量化" : "先量化，再对齐"}`,
      `量化空间：${settings.colorSpace}`,
      `透明通道：${result.hasAlpha ? "是" : "否"}`,
    ];
    if (settings.maxColors) rows.push(`颜色上限：${settings.maxColors}`);
    if (settings.posterizeEnabled) rows.push(`色阶位数：${settings.posterizeBits} bit`);
    if (settings.backgroundEnabled) rows.push(`背景处理：${settings.backgroundColor} / 容差 ${settings.backgroundTolerance}`);
    return `${rows.join("\n")}\n`;
  }

  async function saveZip() {
    if (!state.result) return;
    setStatus("正在创建 ZIP…", "working");
    const names = resultNames();
    const [original, scaled] = await Promise.all([canvasBlob(state.result.originalCanvas), canvasBlob(state.result.scaledCanvas)]);
    const encoder = new TextEncoder();
    const zip = createZip([
      { name: names.original, data: new Uint8Array(await original.arrayBuffer()) },
      { name: names.scaled, data: new Uint8Array(await scaled.arrayBuffer()) },
      { name: "处理说明.txt", data: concatArrays([new Uint8Array([0xef, 0xbb, 0xbf]), encoder.encode(reportText())]) },
    ]);
    downloadBlob(zip, names.zip);
  }

  async function pasteFromClipboard() {
    if (!navigator.clipboard?.read) {
      showToast("浏览器未开放主动读取剪贴板，请直接按 Ctrl + V 粘贴图片。");
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((value) => value.startsWith("image/"));
        if (type) {
          const blob = await item.getType(type);
          await loadFile(new File([blob], "clipboard.png", { type }));
          return;
        }
      }
      showToast("剪贴板中没有图片。");
    } catch (_) {
      showToast("无法直接读取剪贴板，请按 Ctrl + V 粘贴图片。");
    }
  }

  elements.themeButton.addEventListener("click", () => {
    const open = elements.themeMenu.hidden;
    elements.themeMenu.hidden = !open;
    elements.themeButton.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".theme-control")) {
      elements.themeMenu.hidden = true;
      elements.themeButton.setAttribute("aria-expanded", "false");
    }
  });
  $$("button[data-theme]").forEach((button) => button.addEventListener("click", () => {
    applyTheme(button.dataset.theme);
    elements.themeMenu.hidden = true;
    elements.themeButton.setAttribute("aria-expanded", "false");
  }));
  mediaTheme.addEventListener("change", () => { if (state.themeMode === "system") applyTheme(); });

  $$("[data-preset]").forEach((button) => button.addEventListener("click", () => applyPreset(button.dataset.preset)));
  $$(".collapse-header").forEach((button) => button.addEventListener("click", () => {
    const section = button.closest(".collapsible");
    const open = section.classList.toggle("open");
    button.setAttribute("aria-expanded", String(open));
    $("b", button).textContent = open ? "−" : "+";
  }));
  $$("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));

  const chooseFile = () => elements.fileInput.click();
  elements.choose.addEventListener("click", (event) => { event.stopPropagation(); chooseFile(); });
  elements.dropCard.addEventListener("click", chooseFile);
  elements.dropCard.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); chooseFile(); } });
  elements.fileInput.addEventListener("change", () => { if (elements.fileInput.files[0]) loadFile(elements.fileInput.files[0]); elements.fileInput.value = ""; });
  elements.paste.addEventListener("click", (event) => { event.stopPropagation(); pasteFromClipboard(); });
  elements.previewFrame.addEventListener("dblclick", chooseFile);
  elements.process.addEventListener("click", startProcessing);
  elements.saveOriginal.addEventListener("click", () => saveCanvas("original"));
  elements.saveScaled.addEventListener("click", () => saveCanvas("scaled"));
  elements.saveZip.addEventListener("click", saveZip);
  elements.openFolder.addEventListener("click", () => {
    setStatus("文件已保存到浏览器的默认下载目录");
    showToast("出于浏览器安全限制，网页不能直接打开系统文件夹。请从浏览器下载记录中打开文件位置。");
  });

  $("#colorButton").addEventListener("click", () => $("#backgroundColor").click());
  $("#backgroundColor").addEventListener("input", (event) => { $("#backgroundColorText").value = event.target.value; });
  $("#backgroundColorText").addEventListener("change", (event) => {
    const color = /^#[0-9a-f]{6}$/i.test(event.target.value) ? event.target.value : "#ffffff";
    event.target.value = color;
    $("#backgroundColor").value = color;
  });

  window.addEventListener("dragenter", (event) => {
    event.preventDefault();
    state.dragDepth += 1;
    if ([...event.dataTransfer.types].includes("Files")) {
      elements.dropOverlay.classList.add("visible");
      setStatus("已识别拖入操作，松开即可导入图片");
    }
  });
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("dragleave", (event) => {
    event.preventDefault();
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (!state.dragDepth) elements.dropOverlay.classList.remove("visible");
  });
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    state.dragDepth = 0;
    elements.dropOverlay.classList.remove("visible");
    const file = [...event.dataTransfer.files].find(isSupportedImage);
    if (file) loadFile(file);
    else setStatus("拖入的文件不是受支持的图片", "error");
  });
  window.addEventListener("paste", (event) => {
    const item = [...(event.clipboardData?.items || [])].find((entry) => entry.type.startsWith("image/"));
    if (item) {
      event.preventDefault();
      const blob = item.getAsFile();
      loadFile(new File([blob], "clipboard.png", { type: blob.type }));
    }
  });
  window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.key.toLowerCase() === "o") { event.preventDefault(); chooseFile(); }
    if (event.key === "Enter") { event.preventDefault(); startProcessing(); }
    if (event.key.toLowerCase() === "s" && state.result) { event.preventDefault(); saveCanvas("scaled"); }
  });

  new ResizeObserver(() => requestAnimationFrame(drawPreview)).observe(elements.previewFrame);
  applyTheme();
  elements.previewFrame.classList.add("empty");
  refreshTabs();
  requestAnimationFrame(drawPreview);
})();
