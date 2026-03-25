(() => {
  const VOLCENGINE_CONFIG = {
    // 火山引擎视觉服务网关（按实际服务文档调整 path）
    endpoint: "https://open.volcengineapi.com/visual/defect-detect",
    apiKey: "YOUR_VOLCENGINE_API_KEY",
    timeoutMs: 45000,
  };
  const DETECT_PROMPT = "请执行PCB板缺陷检测任务，识别虚焊、桥接、少锡/多锡和元件偏移等缺陷类型";
  const MODEL_DOWNLOAD_URL = "https://huggingface.co/Qwen/Qwen-VL";
  const MODEL_META = {
    size: "约 14 GB",
    format: "PyTorch / SafeTensors",
    usage: "下载后可使用 Transformers 加载模型，结合视觉输入与缺陷检测提示词进行推理，并根据产线数据进行二次微调。",
  };
  const RESULT_STORAGE_KEY = "ivDefectResult";
  const maxFileSize = 20 * 1024 * 1024;
  const allowedTypes = new Set(["image/jpeg", "image/png"]);

  const uploadPageElements = {
    fileInput: document.querySelector("#datasetFiles"),
    progressText: document.querySelector(".upload-progress"),
    progressBar: document.querySelector("#uploadProgressBar"),
    progressPercent: document.querySelector("#uploadProgressPercent"),
    errorBox: document.querySelector("#uploadError"),
    thumbnailList: document.querySelector("#thumbnailList"),
    startUploadBtn: document.querySelector("#startUploadBtn"),
  };

  function sendDebugLog(runId, hypothesisId, location, message, data) {
    // #region agent log
    fetch("http://127.0.0.1:7330/ingest/970cbc37-f586-46dd-bf44-12156745255b", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "618dbc" },
      body: JSON.stringify({ sessionId: "618dbc", runId, hypothesisId, location, message, data, timestamp: Date.now() }),
    }).catch(() => {});
    // #endregion
  }

  function setProgress(progressBar, progressPercent, value) {
    if (!progressBar || !progressPercent) {
      return;
    }
    const safeValue = Math.max(0, Math.min(100, Math.round(value)));
    progressBar.value = safeValue;
    progressPercent.textContent = `${safeValue}%`;
  }

  function truncateName(name) {
    return name.length > 16 ? `${name.slice(0, 13)}...` : name;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function getApiHeaders() {
    if (!VOLCENGINE_CONFIG.apiKey || VOLCENGINE_CONFIG.apiKey === "YOUR_VOLCENGINE_API_KEY") {
      throw new Error("请先在 script.js 中配置有效的火山引擎 API Key。");
    }
    return {
      Authorization: `Bearer ${VOLCENGINE_CONFIG.apiKey}`,
    };
  }

  function validateFiles(files) {
    const validFiles = [];
    const errors = [];

    files.forEach((file) => {
      if (!allowedTypes.has(file.type)) {
        errors.push(`${file.name} 不是 JPG/PNG 格式`);
        return;
      }
      if (file.size > maxFileSize) {
        errors.push(`${file.name} 超过 20MB 限制`);
        return;
      }
      validFiles.push(file);
    });

    sendDebugLog("upload-run", "H1", "script.js:validateFiles", "File validation result", {
      total: files.length,
      validCount: validFiles.length,
      errorCount: errors.length,
    });

    return { validFiles, errors };
  }

  function renderPreview(validFiles, thumbnailList) {
    thumbnailList.innerHTML = "";
    const fragment = document.createDocumentFragment();

    validFiles.forEach((file) => {
      const card = document.createElement("div");
      card.className = "thumbnail-card";

      const img = document.createElement("img");
      img.alt = `预览-${file.name}`;

      const name = document.createElement("div");
      name.className = "thumbnail-name";
      name.title = file.name;
      name.textContent = truncateName(file.name);

      const reader = new FileReader();
      reader.onload = (event) => {
        img.src = event.target?.result || "";
      };
      reader.readAsDataURL(file);

      card.appendChild(img);
      card.appendChild(name);
      fragment.appendChild(card);
    });

    thumbnailList.appendChild(fragment);
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        // data:image/png;base64,xxxx -> xxxx
        const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
        resolve(base64);
      };
      reader.onerror = () => reject(new Error(`文件读取失败：${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function buildDetectRequestPayload(files) {
    const images = await Promise.all(
      files.map(async (file) => ({
        fileName: file.name,
        mimeType: file.type,
        imageBase64: await fileToBase64(file),
      }))
    );

    return {
      prompt: DETECT_PROMPT,
      images,
    };
  }

  async function callVolcEngineDetectAPI(validFiles, progressText, progressBar, progressPercent) {
    sendDebugLog("upload-run", "H3", "script.js:callVolcEngineDetectAPI:start", "Start API request flow", {
      fileCount: validFiles.length,
      endpoint: VOLCENGINE_CONFIG.endpoint,
    });
    progressText.textContent = "上传进度：正在处理图片并构建请求...";
    let pseudoProgress = 5;
    setProgress(progressBar, progressPercent, pseudoProgress);
    const progressTimer = window.setInterval(() => {
      // fetch 无法直接读取上传进度，这里使用平滑递增方式实时反馈阶段进度
      pseudoProgress = Math.min(90, pseudoProgress + 4);
      setProgress(progressBar, progressPercent, pseudoProgress);
    }, 180);

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), VOLCENGINE_CONFIG.timeoutMs);

    let response;
    try {
      const requestBody = await buildDetectRequestPayload(validFiles);
      sendDebugLog("upload-run", "H2", "script.js:callVolcEngineDetectAPI:payload", "Built request payload", {
        imageCount: requestBody.images.length,
        promptLength: requestBody.prompt.length,
      });
      progressText.textContent = "上传进度：正在提交检测请求...";
      response = await fetch(VOLCENGINE_CONFIG.endpoint, {
        method: "POST",
        body: JSON.stringify(requestBody),
        headers: {
          ...getApiHeaders(),
          "Content-Type": "application/json",
        },
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new Error("请求超时，请稍后重试或检查网络状态。");
      }
      throw new Error(`网络请求失败：${error instanceof Error ? error.message : "未知错误"}`);
    } finally {
      window.clearTimeout(timeoutId);
      window.clearInterval(progressTimer);
    }

    setProgress(progressBar, progressPercent, 100);
    progressText.textContent = "上传完成，检测中...";
    sendDebugLog("upload-run", "H3", "script.js:callVolcEngineDetectAPI:response", "Received API response", {
      status: response.status,
      ok: response.ok,
    });

    if (!response.ok) {
      let errorMessage = "";
      try {
        const errorJson = await response.json();
        errorMessage = errorJson?.message || errorJson?.error || JSON.stringify(errorJson);
      } catch {
        errorMessage = await response.text();
      }
      throw new Error(`接口请求失败(${response.status})：${errorMessage || "未知错误"}`);
    }

    try {
      return await response.json();
    } catch {
      throw new Error("接口返回数据解析失败，请检查返回格式是否为 JSON。");
    }
  }

  function normalizeDetectResult(rawResult, fallbackFileName) {
    const defects = rawResult?.defects || rawResult?.data?.defects || [];
    const modelName = rawResult?.model || rawResult?.data?.model || "volcengine-model";
    const status = rawResult?.status || "已完成";
    const report =
      rawResult?.report ||
      rawResult?.data?.report ||
      "检测报告：未发现高风险缺陷，请结合人工复核结果进行最终判定。";

    const normalizedDefects = Array.isArray(defects)
      ? defects.map((item) => {
          if (typeof item === "string") {
            return {
              type: item,
              confidence: null,
              bbox: null,
            };
          }
          return {
            type: item?.type || item?.name || "未知缺陷",
            confidence: typeof item?.confidence === "number" ? item.confidence : null,
            bbox: item?.bbox || item?.position || null,
          };
        })
      : [];

    const normalized = {
      sampleName: rawResult?.sampleName || fallbackFileName || "未命名样本",
      status,
      defects: normalizedDefects,
      modelName,
      report,
    };
    sendDebugLog("upload-run", "H4", "script.js:normalizeDetectResult", "Normalized result", {
      status: normalized.status,
      defectCount: normalized.defects.length,
      hasReport: Boolean(normalized.report),
    });
    return normalized;
  }

  function initUploadPage() {
    const { fileInput, progressText, progressBar, progressPercent, errorBox, thumbnailList, startUploadBtn } =
      uploadPageElements;
    if (!fileInput || !progressText || !errorBox || !thumbnailList || !startUploadBtn || !progressBar || !progressPercent) {
      return;
    }

    sendDebugLog("upload-run", "H5", "script.js:initUploadPage", "Upload page initialized", {
      hasInput: Boolean(fileInput),
      hasButton: Boolean(startUploadBtn),
    });

    let currentValidFiles = [];
    setProgress(progressBar, progressPercent, 0);

    fileInput.addEventListener("change", (event) => {
      const selectedFiles = Array.from(event.target.files || []);
      const { validFiles, errors } = validateFiles(selectedFiles);
      currentValidFiles = validFiles;

      errorBox.textContent = errors.length ? errors.join("；") : "";

      if (validFiles.length > 0) {
        renderPreview(validFiles, thumbnailList);
        progressText.textContent = `上传进度：已选择 ${validFiles.length} 张图片，待上传`;
        setProgress(progressBar, progressPercent, 0);
      } else {
        thumbnailList.innerHTML = "";
        progressText.textContent = "上传进度：等待选择文件...";
        setProgress(progressBar, progressPercent, 0);
      }
    });

    startUploadBtn.addEventListener("click", async () => {
      sendDebugLog("upload-run", "H6", "script.js:startUploadBtn:click", "Start upload button clicked", {
        selectedCount: currentValidFiles.length,
      });
      if (currentValidFiles.length === 0) {
        errorBox.textContent = "请先选择符合要求的 JPG/PNG 图片。";
        return;
      }

      try {
        startUploadBtn.disabled = true;
        errorBox.textContent = "";
        progressText.textContent = "上传进度：准备请求...";
        setProgress(progressBar, progressPercent, 0);

        const apiResult = await callVolcEngineDetectAPI(currentValidFiles, progressText, progressBar, progressPercent);
        const normalized = normalizeDetectResult(apiResult, currentValidFiles[0]?.name);

        localStorage.setItem(RESULT_STORAGE_KEY, JSON.stringify(normalized));
        progressText.textContent = "上传完成，检测中...";

        window.setTimeout(() => {
          window.location.href = "results.html";
        }, 1000);
      } catch (error) {
        errorBox.textContent = error instanceof Error ? error.message : "检测失败，请稍后重试。";
        progressText.textContent = "上传进度：失败";
        setProgress(progressBar, progressPercent, 0);
      } finally {
        startUploadBtn.disabled = false;
      }
    });
  }

  function initResultsPage() {
    const resultsPanel = document.querySelector("#resultsPanel");
    if (!resultsPanel) {
      return;
    }

    const raw = localStorage.getItem(RESULT_STORAGE_KEY);
    if (!raw) {
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const statusText = parsed.status === "检测中" ? "检测中" : "已完成";
    const statusClass = statusText === "检测中" ? "status-badge status-pending" : "status-badge status-done";

    const defectsTagMarkup =
      parsed.defects && parsed.defects.length
        ? parsed.defects
            .map((defect) => {
              const confidenceText =
                typeof defect.confidence === "number" ? `（置信度 ${(defect.confidence * 100).toFixed(1)}%）` : "";
              return `<span class="defect-tag">${escapeHtml(defect.type)}${confidenceText}</span>`;
            })
            .join("")
        : '<span class="defect-tag">未识别到明显缺陷</span>';

    const defectLocationRows =
      parsed.defects && parsed.defects.length
        ? parsed.defects
            .map((defect, index) => {
              const bbox = defect.bbox;
              const bboxText =
                bbox && typeof bbox === "object"
                  ? `x:${bbox.x ?? "-"}, y:${bbox.y ?? "-"}, w:${bbox.width ?? bbox.w ?? "-"}, h:${
                      bbox.height ?? bbox.h ?? "-"
                    }`
                  : "未提供坐标";
              return `<li><strong>${index + 1}. ${escapeHtml(defect.type)}</strong> - ${escapeHtml(bboxText)}</li>`;
            })
            .join("")
        : "<li>未检测到缺陷位置</li>";

    resultsPanel.innerHTML = `
      <div class="result-item">
        <div class="result-image" role="img" aria-label="检测样本预览">${parsed.sampleName}</div>
        <div class="result-info">
          <h2>样本：${parsed.sampleName}</h2>
          <p>检测状态：<span class="${statusClass}">${statusText}</span></p>
          <div class="defect-types" aria-label="缺陷类型">${defectsTagMarkup}</div>
          <div class="result-detail-block">
            <h3>缺陷位置</h3>
            <ul class="location-list">${defectLocationRows}</ul>
          </div>
          <div class="result-detail-block">
            <h3>检测报告</h3>
            <p class="detect-report">${escapeHtml(parsed.report || "暂无报告")}</p>
          </div>
        </div>
      </div>
      <div class="model-download">
        <div class="model-info">
          <p>当前模型：\`${escapeHtml(parsed.modelName)}\`，可用于本地部署与离线检测。</p>
          <p>模型大小：${MODEL_META.size}</p>
          <p>模型格式：${MODEL_META.format}</p>
          <p>使用说明：${MODEL_META.usage}</p>
        </div>
        <a class="download-btn" href="${MODEL_DOWNLOAD_URL}" target="_blank" rel="noopener noreferrer">下载预训练模型</a>
      </div>
    `;
  }

  initUploadPage();
  initResultsPage();

  // Test hooks for browser-based JS verification.
  window.__ivTestHooks = {
    validateFiles,
    buildDetectRequestPayload,
    normalizeDetectResult,
    getApiHeaders,
  };
})();
