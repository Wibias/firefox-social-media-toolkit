"use strict";

(() => {
  const viewer = document.querySelector("#viewer");
  const stage = document.querySelector("#media-stage");
  const status = document.querySelector("#status");
  const zoomControls = document.querySelector("#zoom-controls");
  const zoomOut = document.querySelector("#zoom-out");
  const zoomLevel = document.querySelector("#zoom-level");
  const zoomIn = document.querySelector("#zoom-in");
  const zoomReset = document.querySelector("#zoom-reset");
  const volumeControls = document.querySelector("#volume-controls");
  const volumeMute = document.querySelector("#volume-mute");
  const volumeSlider = document.querySelector("#volume-slider");
  const debugPanel = document.querySelector("#debug-panel");
  const debugOutput = document.querySelector("#debug-log");
  const requestId = new URLSearchParams(location.search).get("request");
  const debugEnabledFromQuery = new URLSearchParams(location.search).get("debug") === "1";
  const zoomApi = globalThis.BlobMediaZoom;
  const zoomFactor = 1.25;
  const videoControlStripHeight = 56;
  const streamBufferLimitBytes = 16 * 1024 * 1024;
  const streamSetupTimeoutMs = 15000;
  const mediaLoadTimeoutMs = 45000;
  const videoSeekStepSeconds = 5;
  const volumeStorageKey = "blobViewerVolume";
  const debugLogLimit = 80;
  const debugActionLimit = 24;
  const captureEventOptions = { capture: true };
  let objectUrl = null;
  let audioObjectUrl = null;
  let mediaElement = null;
  let audioElement = null;
  let mediaWrap = null;
  let mediaSize = null;
  let state = null;
  let drag = null;
  let mediaSource = null;
  let sourceBuffer = null;
  let streamMimeType = "";
  let streamMode = false;
  let streamFailed = false;
  let streamEnded = false;
  let streamClosed = false;
  let streamErrorReported = false;
  let streamQueue = [];
  let streamQueuedBytes = 0;
  let streamSetupTimer = 0;
  let pendingStreamMessages = [];
  let pendingStreamBytes = 0;
  let pendingStreamOverflow = false;
  let debugEnabled = debugEnabledFromQuery;
  let lastDebugMoveAt = 0;
  let savedVolume = 1;
  let volumeMuted = false;
  const debugEntries = [];
  const debugActions = [];
  const debugStats = Object.create(null);

  function renderDebugPanel() {
    if (!debugOutput) {
      return;
    }

    const count = (name) => debugStats[name] || 0;
    const scale = state ? state.scale.toFixed(3) : "-";
    const translation = state
      ? `${Math.round(state.translationX)},${Math.round(state.translationY)}`
      : "-";
    debugOutput.textContent = [
      `pointer down=${count("pointerdown")} move=${count("pointermove")} up=${count("pointerup")} cancel=${count("pointercancel")}`,
      `mouse down=${count("mousedown")} move=${count("mousemove")} up=${count("mouseup")}`,
      `drag starts=${count("dragStarts")} updates=${count("dragUpdates")} fallback=${count("dragFallbacks")} rejected=${count("dragRejected")} active=${drag ? drag.mode : "no"}`,
      `state scale=${scale} translation=${translation} canPan=${canPan()}`,
      "",
      "recent actions",
      ...debugActions,
      "",
      "recent sampled events",
      ...debugEntries
    ].join("\n");
  }

  function setDebugEnabled(enabled) {
    debugEnabled = enabled;
    if (debugPanel) {
      debugPanel.hidden = !debugEnabled;
    }
    if (debugEnabled) {
      renderDebugPanel();
    }
  }

  function debugLog(message) {
    const line = `${new Date().toISOString().slice(11, 23)} ${message}`;
    debugEntries.push(line);
    if (debugEntries.length > debugLogLimit) {
      debugEntries.splice(0, debugEntries.length - debugLogLimit);
    }
    if (!/^(pointermove|mousemove|drag updated)/.test(message)) {
      debugActions.push(line);
      if (debugActions.length > debugActionLimit) {
        debugActions.splice(0, debugActions.length - debugActionLimit);
      }
    }
    console.debug(`[Blob Media Viewer] ${line}`);
    if (debugEnabled) {
      renderDebugPanel();
    }
  }

  function getDebugTarget(event) {
    if (event.target === stage) {
      return "stage";
    }
    if (event.target === mediaElement || event.target === mediaWrap) {
      return mediaElement?.tagName?.toLowerCase() || "media";
    }
    if (event.target?.id) {
      return `#${event.target.id}`;
    }
    return event.target?.tagName?.toLowerCase() || event.target?.nodeName || "unknown";
  }

  function recordDebugEvent(name, event) {
    debugStats[name] = (debugStats[name] || 0) + 1;
    const isMove = name === "pointermove" || name === "mousemove";
    if (isMove && !drag && !(event.buttons > 0)) {
      return false;
    }
    const now = Date.now();
    if (isMove && now - lastDebugMoveAt < 120) {
      return false;
    }
    if (isMove) {
      lastDebugMoveAt = now;
    }
    const pointerType = event.pointerType || "mouse";
    const pointerId = Number.isFinite(event.pointerId) ? event.pointerId : "-";
    debugLog(
      `${name} target=${getDebugTarget(event)} pointer=${pointerType}/${pointerId}`
      + ` button=${event.button ?? "-"} buttons=${event.buttons ?? "-"}`
      + ` client=${Math.round(event.clientX)},${Math.round(event.clientY)}`
    );
    return true;
  }

  function getMediaSize(media) {
    const width = media.tagName === "VIDEO" ? media.videoWidth : media.naturalWidth;
    const height = media.tagName === "VIDEO" ? media.videoHeight : media.naturalHeight;
    return width > 0 && height > 0 ? { width, height } : null;
  }

  function getViewport() {
    return {
      width: Math.max(1, stage.clientWidth || viewer.clientWidth || window.innerWidth),
      height: Math.max(1, stage.clientHeight || viewer.clientHeight || window.innerHeight)
    };
  }

  function showError(message) {
    cleanup();
    stage.hidden = true;
    zoomControls.hidden = true;
    volumeControls.hidden = true;
    status.hidden = false;
    status.classList.add("error");
    status.textContent = message;
  }

  function getStreamErrorMessage(error) {
    return error instanceof Error && error.message
      ? error.message
      : "The video stream could not be displayed.";
  }

  function notifyStreamError(error) {
    if (!streamMode || streamErrorReported) {
      return;
    }

    streamErrorReported = true;
    void browser.runtime.sendMessage({
      type: "viewerStreamError",
      requestId,
      error: getStreamErrorMessage(error)
    }).catch(() => undefined);
  }

  function failStream(error) {
    if (streamFailed) {
      return;
    }

    streamFailed = true;
    notifyStreamError(error);
    showError(getStreamErrorMessage(error));
  }

  function cleanup() {
    cancelDrag();
    if (streamSetupTimer) {
      window.clearTimeout(streamSetupTimer);
      streamSetupTimer = 0;
    }
    mediaSource?.removeEventListener("sourceopen", handleSourceOpen);
    sourceBuffer?.removeEventListener("updateend", flushStreamQueue);
    sourceBuffer?.removeEventListener("error", handleSourceBufferError);
    mediaElement?.removeEventListener("loadedmetadata", handleStreamMetadata);
    mediaElement?.removeEventListener("error", handleStreamMediaError);
    mediaElement?.removeEventListener("volumechange", handleVolumeChange);
    mediaElement?.pause?.();
    if (mediaSource?.readyState === "open" && !streamClosed) {
      try {
        mediaSource.endOfStream();
      } catch {
      }
    }
    mediaElement?.removeAttribute?.("src");
    mediaElement?.load?.();
    stage.removeEventListener("wheel", handleWheel);
    stage.removeEventListener("dblclick", toggleFitOrActual);
    document.removeEventListener("pointerdown", handlePointerDown, captureEventOptions);
    stage.removeEventListener("lostpointercapture", handleLostPointerCapture, captureEventOptions);
    stage.removeEventListener("dragstart", preventNativeDrag);
    document.removeEventListener("pointermove", handlePointerMove, captureEventOptions);
    document.removeEventListener("pointerup", handlePointerUp, captureEventOptions);
    document.removeEventListener("pointercancel", handlePointerCancel, captureEventOptions);
    document.removeEventListener("mousedown", handleMouseDown, captureEventOptions);
    document.removeEventListener("mousemove", handleMouseMove, captureEventOptions);
    document.removeEventListener("mouseup", handleMouseUp, captureEventOptions);
    window.removeEventListener("blur", cancelDrag);
    window.removeEventListener("keydown", handleKeyboard);
    window.removeEventListener("resize", handleResize);
    browser.runtime.onMessage.removeListener(handleStreamMessage);
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    if (audioObjectUrl) {
      URL.revokeObjectURL(audioObjectUrl);
      audioObjectUrl = null;
    }
    audioElement?.pause?.();
    audioElement?.removeAttribute?.("src");
    audioElement?.load?.();
    audioElement = null;
    mediaWrap = null;
    mediaSource = null;
    sourceBuffer = null;
    streamMimeType = "";
    streamMode = false;
    streamQueue = [];
    streamQueuedBytes = 0;
    pendingStreamMessages = [];
    pendingStreamBytes = 0;
  }

  function waitForMedia(media, isVideo) {
    return new Promise((resolve, reject) => {
      const readyEvent = isVideo ? "loadedmetadata" : "load";
      let settled = false;
      let timer = 0;

      const removeListeners = () => {
        media.removeEventListener(readyEvent, finish);
        media.removeEventListener("error", fail);
        window.clearTimeout(timer);
      };

      const finish = () => {
        if (settled) {
          return;
        }

        const size = getMediaSize(media);
        if (!size) {
          fail();
          return;
        }

        settled = true;
        removeListeners();
        resolve(size);
      };

      const fail = (error = new Error("The media format could not be displayed by this browser.")) => {
        if (settled) {
          return;
        }

        settled = true;
        removeListeners();
        reject(error);
      };

      media.addEventListener(readyEvent, finish);
      media.addEventListener("error", () => fail());
      // Plain page images arrive with their CDN URL already set; only the
      // blob pipeline provides an object URL.
      if (objectUrl) {
        media.src = objectUrl;
      }
      if (isVideo) {
        media.load();
      }

      timer = window.setTimeout(() => {
        fail(new Error("The media did not become ready in time."));
      }, mediaLoadTimeoutMs);

      const isReady = isVideo
        ? media.readyState >= 1
        : media.complete && media.naturalWidth > 0;
      if (isReady) {
        finish();
      }
    });
  }

  function waitForVideoPlayable(media) {
    if (media.readyState >= 3) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let timer = 0;
      const finish = () => {
        media.removeEventListener("canplay", finish);
        window.clearTimeout(timer);
        resolve();
      };
      media.addEventListener("canplay", finish);
      timer = window.setTimeout(finish, 8000);
    });
  }

  // A recorded WebM has no seek index and few keyframes, so the first jump
  // forward decodes silently from the last keyframe. Say so instead of looking
  // frozen.
  let seekHintElement = null;
  let seekHintTimer = 0;

  function hideSeekHint() {
    if (seekHintTimer) {
      window.clearTimeout(seekHintTimer);
      seekHintTimer = 0;
    }
    if (seekHintElement) {
      seekHintElement.hidden = true;
    }
  }

  function bindSeekFeedback(media) {
    media.addEventListener("seeking", () => {
      if (seekHintTimer) {
        return;
      }
      seekHintTimer = window.setTimeout(() => {
        seekHintTimer = 0;
        if (!seekHintElement) {
          seekHintElement = document.createElement("div");
          seekHintElement.className = "seek-hint";
          seekHintElement.textContent = "Rebuilding the video index…";
          seekHintElement.hidden = true;
          document.body.append(seekHintElement);
        }
        seekHintElement.hidden = false;
      }, 500);
    });
    media.addEventListener("seeked", hideSeekHint);
    media.addEventListener("playing", hideSeekHint);
  }

  function seekVideoBy(deltaSeconds) {
    if (!mediaElement || mediaElement.tagName !== "VIDEO") {
      return false;
    }

    const duration = Number.isFinite(mediaElement.duration) ? mediaElement.duration : null;
    const nextTime = Math.max(0, mediaElement.currentTime + deltaSeconds);
    mediaElement.currentTime = duration === null ? nextTime : Math.min(duration, nextTime);
    return true;
  }

  function isAtFitScale() {
    return state && Math.abs(state.scale - state.fitScale) < 0.001;
  }

  function canPan() {
    if (!state || !mediaSize) {
      return false;
    }

    const viewport = getViewport();
    return mediaSize.width * state.scale > viewport.width + 1
      || mediaSize.height * state.scale > viewport.height + 1;
  }

  function formatZoom() {
    return isAtFitScale() ? "Fit" : `${Math.round(state.scale * 100)}%`;
  }

  function applyState() {
    if (!state || !mediaElement || !mediaWrap || !mediaSize) {
      return;
    }

    const viewport = getViewport();
    const translation = zoomApi.clampTranslation({
      x: state.translationX,
      y: state.translationY,
      mediaWidth: mediaSize.width,
      mediaHeight: mediaSize.height,
      scale: state.scale,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height
    });
    state.translationX = translation.x;
    state.translationY = translation.y;
    // Avoid CSS scale() on video wrappers — Firefox often freezes decoded
    // frames after seek while audio continues. Resize the box instead.
    if (mediaElement.tagName === "VIDEO") {
      mediaWrap.style.width = `${mediaSize.width * state.scale}px`;
      mediaWrap.style.height = `${mediaSize.height * state.scale}px`;
      mediaWrap.style.transform = `translate3d(calc(-50% + ${state.translationX}px), calc(-50% + ${state.translationY}px), 0)`;
    } else {
      mediaWrap.style.width = `${mediaSize.width}px`;
      mediaWrap.style.height = `${mediaSize.height}px`;
      mediaWrap.style.transform = `translate3d(calc(-50% + ${state.translationX}px), calc(-50% + ${state.translationY}px), 0) scale(${state.scale})`;
    }
    zoomLevel.textContent = formatZoom();
    zoomOut.disabled = state.scale <= zoomApi.MIN_ZOOM;
    zoomIn.disabled = state.scale >= zoomApi.MAX_ZOOM;
    const pannable = canPan();
    stage.classList.toggle("is-pannable", pannable);
    mediaWrap.classList.toggle("is-pannable", pannable);
    mediaWrap.classList.toggle("is-dragging", Boolean(drag));
  }

  function resetZoom() {
    if (!state) {
      return;
    }

    state = {
      ...state,
      scale: state.fitScale,
      translationX: 0,
      translationY: 0
    };
    applyState();
  }

  function changeScale(nextScale, pointer) {
    if (!state || !mediaSize) {
      return;
    }

    const viewport = getViewport();
    const point = pointer || {
      x: viewport.width / 2,
      y: viewport.height / 2
    };
    const nextState = zoomApi.zoomAroundPoint({
      scale: state.scale,
      nextScale,
      translationX: state.translationX,
      translationY: state.translationY,
      pointerX: point.x,
      pointerY: point.y,
      mediaWidth: mediaSize.width,
      mediaHeight: mediaSize.height,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height
    });
    state = { ...state, ...nextState };
    applyState();
  }

  function handleWheel(event) {
    if (!mediaElement || !state || isVideoControlArea(event)) {
      return;
    }

    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const pointer = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
    const nextScale = event.deltaY < 0
      ? state.scale * zoomFactor
      : state.scale / zoomFactor;
    changeScale(nextScale, pointer);
  }

  function isVideoControlArea(event) {
    if (!mediaElement || mediaElement.tagName !== "VIDEO") {
      return false;
    }

    const rect = mediaElement.getBoundingClientRect();
    return event.clientX >= rect.left
      && event.clientX <= rect.right
      && event.clientY >= rect.bottom - videoControlStripHeight
      && event.clientY <= rect.bottom;
  }

  function getDragBlockReason(event, { allowHeldPointerMove = false } = {}) {
    if (drag) {
      return "already-dragging";
    }
    if (allowHeldPointerMove) {
      if (!(event.buttons & 1)) {
        return "primary-button-not-held";
      }
    } else if (event.button !== 0) {
      return `button-${event.button}`;
    }
    if (!state || !mediaSize) {
      return "media-not-ready";
    }
    if (!isEventInsideStage(event)) {
      return "outside-stage";
    }
    if (isVideoControlArea(event)) {
      return "video-controls";
    }
    return "";
  }

  function getDebugPanState() {
    const viewport = getViewport();
    const scale = state ? state.scale.toFixed(3) : "-";
    const fitScale = state ? state.fitScale.toFixed(3) : "-";
    const media = mediaSize ? `${mediaSize.width}x${mediaSize.height}` : "-";
    return `scale=${scale} fit=${fitScale} media=${media}`
      + ` viewport=${viewport.width}x${viewport.height} canPan=${canPan()}`;
  }

  function handlePointerDown(event) {
    recordDebugEvent("pointerdown", event);
    debugLog(`pointer state ${getDebugPanState()}`);
    const blockReason = getDragBlockReason(event);
    if (blockReason) {
      debugStats.dragRejected = (debugStats.dragRejected || 0) + 1;
      debugLog(`drag rejected reason=${blockReason}`);
      return;
    }

    startDrag(event, event.pointerId, "pointer");
  }

  function isEventInsideStage(event) {
    if (event.target === stage || event.target === mediaElement || event.target === mediaWrap) {
      return true;
    }

    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    return path.includes(stage) || stage.contains(event.target);
  }

  function canStartDrag(event, options) {
    return !getDragBlockReason(event, options);
  }

  function startDrag(event, pointerId, mode) {
    debugStats.dragStarts = (debugStats.dragStarts || 0) + 1;
    drag = {
      pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      translationX: state.translationX,
      translationY: state.translationY
    };
    stage.classList.add("is-dragging");
    debugLog(`drag started mode=${mode} pointer=${event.pointerType || "mouse"}/${pointerId ?? "-"}`);
    if (mode === "pointer" && stage.setPointerCapture) {
      try {
        stage.setPointerCapture(pointerId);
        debugLog(`pointer capture set id=${pointerId}`);
      } catch (error) {
        debugLog(`pointer capture failed ${error instanceof Error ? error.name : "unknown-error"}`);
      }
    }
    applyState();
  }

  function handleMouseDown(event) {
    recordDebugEvent("mousedown", event);
    const blockReason = getDragBlockReason(event);
    if (blockReason) {
      debugStats.dragRejected = (debugStats.dragRejected || 0) + 1;
      debugLog(`drag rejected reason=${blockReason}`);
      return;
    }

    startDrag(event, null, "mouse");
  }

  function preventNativeDrag(event) {
    event.preventDefault();
  }

  function handlePointerMove(event) {
    const shouldLog = recordDebugEvent("pointermove", event);
    if (!drag
      && event.pointerType === "mouse"
      && (event.buttons & 1)
      && canStartDrag(event, { allowHeldPointerMove: true })) {
      debugStats.dragFallbacks = (debugStats.dragFallbacks || 0) + 1;
      debugLog(`drag started from held-button pointermove state ${getDebugPanState()}`);
      startDrag(event, event.pointerId, "pointer");
    }
    if (!drag || drag.mode !== "pointer" || drag.pointerId !== event.pointerId) {
      return;
    }

    if (event.pointerType === "mouse" && !(event.buttons & 1)) {
      debugLog("drag ended from released-button pointermove");
      cancelDrag();
      return;
    }

    updateDrag(event);
    debugStats.dragUpdates = (debugStats.dragUpdates || 0) + 1;
    if (shouldLog) {
      debugLog(`drag updated translation=${Math.round(state.translationX)},${Math.round(state.translationY)}`);
    }
    event.preventDefault();
  }

  function handlePointerUp(event) {
    recordDebugEvent("pointerup", event);
    if (drag?.mode === "pointer" && drag.pointerId === event.pointerId) {
      cancelDrag();
    }
  }

  function handlePointerCancel(event) {
    recordDebugEvent("pointercancel", event);
    if (drag?.mode === "pointer" && drag.pointerId === event.pointerId) {
      cancelDrag();
    }
  }

  function handleLostPointerCapture() {
    debugLog("lostpointercapture");
    if (drag?.mode === "pointer") {
      cancelDrag();
    }
  }

  function handleMouseMove(event) {
    const shouldLog = recordDebugEvent("mousemove", event);
    if (!drag) {
      return;
    }

    updateDrag(event);
    debugStats.dragUpdates = (debugStats.dragUpdates || 0) + 1;
    if (shouldLog) {
      debugLog(`drag updated translation=${Math.round(state.translationX)},${Math.round(state.translationY)}`);
    }
    event.preventDefault();
  }

  function updateDrag(event) {
    state.translationX = drag.translationX + event.clientX - drag.startX;
    state.translationY = drag.translationY + event.clientY - drag.startY;
    applyState();
  }

  function handleMouseUp(event) {
    recordDebugEvent("mouseup", event);
    if (drag) {
      cancelDrag();
    }
  }

  function cancelDrag() {
    if (!drag) {
      return;
    }

    debugLog(`drag ended mode=${drag.mode}`);
    if (drag.mode === "pointer"
      && drag.pointerId !== null
      && stage.hasPointerCapture?.(drag.pointerId)) {
      stage.releasePointerCapture(drag.pointerId);
    }
    drag = null;
    stage.classList.remove("is-dragging");
    applyState();
  }

  function toggleFitOrActual(event) {
    if (!mediaElement || event.target !== mediaElement || isVideoControlArea(event)) {
      return;
    }

    const rect = stage.getBoundingClientRect();
    const pointer = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
    if (isAtFitScale()) {
      changeScale(1, pointer);
    } else {
      resetZoom();
    }
    event.preventDefault();
  }

  function handleKeyboard(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }

    if (event.key.toLowerCase() === "d") {
      setDebugEnabled(!debugEnabled);
      if (debugEnabled) {
        debugLog("debug enabled; press D to hide");
      }
      event.preventDefault();
      return;
    }

    if (!mediaElement || !state) {
      return;
    }

    if (event.key === "ArrowLeft") {
      if (seekVideoBy(-videoSeekStepSeconds)) {
        event.preventDefault();
      }
      return;
    }

    if (event.key === "ArrowRight") {
      if (seekVideoBy(videoSeekStepSeconds)) {
        event.preventDefault();
      }
      return;
    }

    if (event.key === "+" || event.key === "=") {
      changeScale(state.scale * zoomFactor);
    } else if (event.key === "-" || event.key === "_") {
      changeScale(state.scale / zoomFactor);
    } else if (event.key === "0" || event.key.toLowerCase() === "r") {
      resetZoom();
    } else {
      return;
    }
    event.preventDefault();
  }

  function handleResize() {
    if (!state || !mediaSize) {
      return;
    }

    const wasAtFitScale = isAtFitScale();
    const viewport = getViewport();
    state.fitScale = zoomApi.getFitScale(
      mediaSize.width,
      mediaSize.height,
      viewport.width,
      viewport.height
    );
    if (wasAtFitScale) {
      state.scale = state.fitScale;
      state.translationX = 0;
      state.translationY = 0;
    }
    applyState();
  }

  function readSavedVolume() {
    try {
      const value = Number(localStorage.getItem(volumeStorageKey));
      if (Number.isFinite(value) && value >= 0 && value <= 1) {
        return value;
      }
    } catch {
      // Ignore storage failures and fall back to full volume.
    }
    return 1;
  }

  function writeSavedVolume(volume) {
    try {
      localStorage.setItem(volumeStorageKey, String(volume));
    } catch {
      // Ignore storage failures.
    }
  }

  function syncVolumeControls() {
    if (!mediaElement || mediaElement.tagName !== "VIDEO") {
      volumeControls.hidden = true;
      return;
    }

    volumeControls.hidden = false;
    const sound = audioElement || mediaElement;
    const effective = sound.muted ? 0 : sound.volume;
    volumeSlider.value = String(Math.round(effective * 100));
    volumeMute.setAttribute("aria-pressed", sound.muted || effective === 0 ? "true" : "false");
    volumeMute.setAttribute(
      "aria-label",
      sound.muted || effective === 0 ? "Unmute" : "Mute"
    );
    volumeMute.textContent = sound.muted || effective === 0 ? "Unmute" : "Mute";
  }

  function applyVolumeToMedia() {
    if (!mediaElement || mediaElement.tagName !== "VIDEO") {
      return;
    }

    const muted = volumeMuted || savedVolume === 0;
    const volume = volumeMuted ? 0 : savedVolume;
    if (audioElement) {
      // Companion audio carries the real soundtrack for video-only CDN files.
      mediaElement.muted = true;
      mediaElement.volume = 0;
      audioElement.muted = muted;
      audioElement.volume = volume;
    } else {
      mediaElement.muted = muted;
      mediaElement.volume = volume;
    }
    syncVolumeControls();
  }

  function syncCompanionAudio(force = false) {
    if (!mediaElement || !audioElement) {
      return;
    }
    const drift = Math.abs((audioElement.currentTime || 0) - (mediaElement.currentTime || 0));
    if (force || drift > 0.35) {
      try {
        audioElement.currentTime = mediaElement.currentTime || 0;
      } catch {
        // Ignore seek failures on companion audio.
      }
    }
    if (mediaElement.paused) {
      if (!audioElement.paused) {
        audioElement.pause();
      }
      return;
    }
    if (audioElement.paused) {
      void audioElement.play().catch(() => undefined);
    }
  }

  function bindCompanionAudio(media, audio) {
    audioElement = audio;
    const sync = () => syncCompanionAudio(false);
    media.addEventListener("play", () => {
      syncCompanionAudio(true);
      void audio.play().catch(() => undefined);
    });
    media.addEventListener("pause", () => audio.pause());
    media.addEventListener("seeking", () => syncCompanionAudio(true));
    media.addEventListener("seeked", () => syncCompanionAudio(true));
    media.addEventListener("timeupdate", sync);
    media.addEventListener("ratechange", () => {
      audio.playbackRate = media.playbackRate;
    });
    media.addEventListener("ended", () => {
      audio.pause();
      try {
        audio.currentTime = media.currentTime;
      } catch {
        // Ignore.
      }
    });
  }

  function handleVolumeChange() {
    if (!mediaElement || mediaElement.tagName !== "VIDEO") {
      return;
    }

    const sound = audioElement || mediaElement;
    volumeMuted = sound.muted || sound.volume === 0;
    if (!sound.muted && sound.volume > 0) {
      savedVolume = sound.volume;
      writeSavedVolume(savedVolume);
    }
    syncVolumeControls();
  }

  const resolutionOutput = document.querySelector("#media-resolution");
  let fallbackVariant = false;
  function showResolution(size) {
    if (!resolutionOutput) return;
    resolutionOutput.textContent = `${size.width} × ${size.height} px${fallbackVariant ? " · Fallback variant" : ""}`;
  }

  function showMedia(media, size) {
    showResolution(size);
    mediaElement = media;
    mediaSize = size;
    mediaWrap = document.createElement("div");
    mediaWrap.className = "media-wrap";
    mediaWrap.style.height = `${size.height}px`;
    mediaWrap.style.width = `${size.width}px`;
    media.removeAttribute("style");
    mediaWrap.replaceChildren(media);
    stage.replaceChildren(mediaWrap);
    stage.hidden = false;
    status.hidden = true;
    status.classList.remove("error");
    zoomControls.hidden = false;
    if (media.tagName === "VIDEO") {
      media.removeEventListener("volumechange", handleVolumeChange);
      media.addEventListener("volumechange", handleVolumeChange);
      applyVolumeToMedia();
    } else {
      volumeControls.hidden = true;
    }
    const viewport = getViewport();
    const fitScale = zoomApi.getFitScale(size.width, size.height, viewport.width, viewport.height);
    state = {
      scale: fitScale,
      fitScale,
      translationX: 0,
      translationY: 0
    };
    applyState();
  }

  function updateMediaSize(size) {
    if (!size || !mediaElement || !mediaWrap) {
      return;
    }

    const wasAtFitScale = isAtFitScale();
    showResolution(size);
    mediaSize = size;
    mediaWrap.style.height = `${size.height}px`;
    mediaWrap.style.width = `${size.width}px`;
    if (!state) {
      showMedia(mediaElement, size);
      return;
    }

    const viewport = getViewport();
    state.fitScale = zoomApi.getFitScale(
      size.width,
      size.height,
      viewport.width,
      viewport.height
    );
    if (wasAtFitScale) {
      state.scale = state.fitScale;
      state.translationX = 0;
      state.translationY = 0;
    }
    applyState();
  }

  function flushStreamQueue() {
    if (streamFailed || !sourceBuffer || sourceBuffer.updating || mediaSource?.readyState !== "open") {
      return;
    }

    const bytes = streamQueue.shift();
    if (bytes) {
      streamQueuedBytes -= bytes.byteLength;
      try {
        sourceBuffer.appendBuffer(bytes);
      } catch (error) {
        failStream(error);
      }
      return;
    }

    if (streamEnded && !streamClosed) {
      try {
        mediaSource.endOfStream();
        streamClosed = true;
        void mediaElement?.play?.().catch(() => undefined);
      } catch (error) {
        failStream(error);
      }
    }
  }

  function handleSourceBufferError() {
    failStream(new Error("The browser could not append this video stream."));
  }

  function handleSourceOpen() {
    if (streamFailed || sourceBuffer || !mediaSource) {
      return;
    }

    try {
      sourceBuffer = mediaSource.addSourceBuffer(streamMimeType);
      sourceBuffer.addEventListener("updateend", flushStreamQueue);
      sourceBuffer.addEventListener("error", handleSourceBufferError);
      flushStreamQueue();
      void mediaElement?.play?.().catch(() => undefined);
    } catch (error) {
      failStream(error);
    }
  }

  function handleStreamMetadata() {
    const size = getMediaSize(mediaElement);
    if (size) {
      if (streamSetupTimer) {
        window.clearTimeout(streamSetupTimer);
        streamSetupTimer = 0;
      }
      updateMediaSize(size);
    }
    void mediaElement?.play?.().catch(() => undefined);
  }

  function handleStreamMediaError() {
    failStream(new Error("The browser could not decode this video stream."));
  }

  function appendStreamChunk(bytes) {
    if (streamFailed || bytes.byteLength === 0) {
      return;
    }

    if (streamQueuedBytes + bytes.byteLength > streamBufferLimitBytes) {
      failStream(new Error("The video stream buffer is full."));
      return;
    }

    streamQueue.push(bytes);
    streamQueuedBytes += bytes.byteLength;
    flushStreamQueue();
  }

  function processStreamMessage(message) {
    if (streamFailed) {
      return;
    }

    if (message.type === "blobMediaStreamChunk") {
      const bytes = normalizeBytes(message.bytes);
      if (!bytes) {
        failStream(new Error("The viewer received invalid video data."));
        return;
      }
      appendStreamChunk(bytes);
      return;
    }

    if (message.type === "blobMediaStreamEnd") {
      streamEnded = true;
      flushStreamQueue();
      return;
    }

    if (message.type === "blobMediaStreamError") {
      failStream(new Error(message.error || "The page could not stream this video."));
    }
  }

  function handleStreamMessage(message) {
    if (message?.requestId !== requestId) {
      return;
    }

    if (!streamMode) {
      if (message.type === "blobMediaStreamChunk") {
        const bytes = normalizeBytes(message.bytes);
        if (!bytes || pendingStreamBytes + bytes.byteLength > streamBufferLimitBytes) {
          pendingStreamOverflow = true;
          return;
        }
        pendingStreamBytes += bytes.byteLength;
      }
      pendingStreamMessages.push(message);
      return;
    }

    processStreamMessage(message);
  }

  function loadStreamMedia(payload) {
    const mediaSourceApi = globalThis.MediaSource;
    const mimeType = typeof payload.mimeType === "string" ? payload.mimeType : "";
    if (!mediaSourceApi
      || typeof mediaSourceApi.isTypeSupported !== "function"
      || !mimeType
      || !mediaSourceApi.isTypeSupported(mimeType)) {
      throw new Error("This browser cannot stream this video format.");
    }
    if (pendingStreamOverflow) {
      throw new Error("The video stream buffer is full.");
    }

    streamMimeType = mimeType;
    mediaSource = new mediaSourceApi();
    objectUrl = URL.createObjectURL(mediaSource);
    const media = document.createElement("video");
    media.controls = true;
    media.playsInline = true;
    media.preload = "auto";
    media.autoplay = true;
    media.addEventListener("loadedmetadata", handleStreamMetadata);
    media.addEventListener("error", handleStreamMediaError);
    showMedia(media, { width: 640, height: 360 });
    mediaSource.addEventListener("sourceopen", handleSourceOpen, { once: true });
    streamSetupTimer = window.setTimeout(() => {
      failStream(new Error("The browser did not start the video stream."));
    }, streamSetupTimeoutMs);
    media.src = objectUrl;
    if (mediaSource.readyState === "open") {
      handleSourceOpen();
    }

    const messages = pendingStreamMessages.splice(0);
    pendingStreamBytes = 0;
    messages.forEach(processStreamMessage);
  }

  function bindZoomControls() {
    zoomIn.addEventListener("click", () => changeScale(state.scale * zoomFactor));
    zoomOut.addEventListener("click", () => changeScale(state.scale / zoomFactor));
    zoomReset.addEventListener("click", resetZoom);
    volumeMute.addEventListener("click", () => {
      if (!mediaElement || mediaElement.tagName !== "VIDEO") {
        return;
      }
      if (volumeMuted || mediaElement.volume === 0) {
        volumeMuted = false;
        if (savedVolume <= 0) {
          savedVolume = 1;
        }
      } else {
        volumeMuted = true;
      }
      applyVolumeToMedia();
      writeSavedVolume(savedVolume);
    });
    volumeSlider.addEventListener("input", () => {
      if (!mediaElement || mediaElement.tagName !== "VIDEO") {
        return;
      }
      const next = Math.max(0, Math.min(100, Number(volumeSlider.value) || 0)) / 100;
      savedVolume = next;
      volumeMuted = next === 0;
      applyVolumeToMedia();
      writeSavedVolume(savedVolume);
    });
    stage.addEventListener("wheel", handleWheel, { passive: false });
    stage.addEventListener("dblclick", toggleFitOrActual, false);
    document.addEventListener("pointerdown", handlePointerDown, captureEventOptions);
    stage.addEventListener("lostpointercapture", handleLostPointerCapture, captureEventOptions);
    stage.addEventListener("dragstart", preventNativeDrag);
    document.addEventListener("pointermove", handlePointerMove, captureEventOptions);
    document.addEventListener("pointerup", handlePointerUp, captureEventOptions);
    document.addEventListener("pointercancel", handlePointerCancel, captureEventOptions);
    document.addEventListener("mousedown", handleMouseDown, captureEventOptions);
    document.addEventListener("mousemove", handleMouseMove, captureEventOptions);
    document.addEventListener("mouseup", handleMouseUp, captureEventOptions);
    window.addEventListener("blur", cancelDrag);
    window.addEventListener("keydown", handleKeyboard);
    window.addEventListener("resize", handleResize);
  }

  function bindGallery(gallery) {
    const controls = document.querySelector("#gallery-controls");
    if (!gallery || !controls) return;
    const prev = document.querySelector("#gallery-prev");
    const next = document.querySelector("#gallery-next");
    const position = document.querySelector("#gallery-position");
    const label = `${gallery.index + 1} / ${gallery.count}`;
    function reset(message = label) {
      prev.disabled = gallery.index === 0;
      next.disabled = gallery.index + 1 === gallery.count;
      position.textContent = message;
    }
    async function move(direction) {
      prev.disabled = next.disabled = true;
      position.textContent = "Loading…";
      try {
        const result = await browser.runtime.sendMessage({type:"navigateBlobGallery",id:gallery.id,direction});
        if (!result?.opened) reset(result?.error || "Item unavailable.");
      } catch {
        reset("Item unavailable.");
      }
    }
    controls.hidden = false;
    zoomControls.hidden = false;
    reset();
    prev.addEventListener("click", () => void move(-1));
    next.addEventListener("click", () => void move(1));
  }

  async function loadMedia() {
    if (!requestId) {
      throw new Error("The media request is missing.");
    }

    const payload = await browser.runtime.sendMessage({
      type: "viewerReady",
      requestId
    });
    document.documentElement.dataset.viewerPlatform = payload?.platform ?? "";
    if (payload?.stream === true) {
      streamMode = true;
      try {
        loadStreamMedia(payload);
      } catch (error) {
        notifyStreamError(error);
        throw error;
      }
      return;
    }

    bindGallery(payload?.gallery);
    const bytes = normalizeBytes(payload?.bytes);
    const srcUrl = typeof payload?.srcUrl === "string" ? payload.srcUrl : "";
    if (!bytes && srcUrl) {
      // Plain page images (e.g. Instagram photos) are shown from their CDN
      // URL; no blob bytes are involved. If the largest variant fails to
      // load or decode, fall back to the smaller srcset candidates.
      const candidates = Array.isArray(payload?.srcUrls)
        ? payload.srcUrls.filter((candidate) => typeof candidate === "string" && candidate)
        : [];
      const urls = [srcUrl, ...candidates.filter((candidate) => candidate !== srcUrl)];
      let lastError = null;
      let bestMedia = null;
      let bestSize = null;
      let attempt = 0;

      for (const candidate of urls) {
        attempt += 1;
        if (urls.length > 1) {
          // Without this the status stays on the initial text and a slow
          // variant looks like a frozen viewer.
          status.hidden = false;
          status.classList.remove("error");
          status.textContent = `Loading variant ${attempt} of ${urls.length}…`;
        }
        const media = document.createElement("img");
        media.alt = "Full-size page image";
        media.draggable = false;
        media.referrerPolicy = "no-referrer";
        try {
          media.src = candidate;
          const size = await Promise.race([
            waitForMedia(media, false),
            new Promise((resolve, reject) => {
              window.setTimeout(() => reject(new Error("An image variant did not load in time.")), 8000);
            })
          ]);
          console.info(
            "[Blob Media Viewer] loaded image variant",
            media.naturalWidth,
            media.naturalHeight,
            new URL(candidate).pathname
          );
          if (!bestMedia || (media.naturalWidth * media.naturalHeight) > (bestMedia.naturalWidth * bestMedia.naturalHeight)) {
            bestMedia = media;
            bestSize = size;
          }
          // Candidates are ordered best first, so the first one that decodes
          // is the one to show; waiting on every other variant only delayed
          // the viewer.
          break;
        } catch (error) {
          lastError = error;
        }
      }

      if (!bestMedia) {
        console.info("[Blob Media Viewer] image variants failed:", urls);
        throw new Error(lastError instanceof Error && lastError.message
          ? lastError.message
          : `The image could not be loaded (${urls.length} variant${urls.length === 1 ? "" : "s"} tried).`);
      }

      fallbackVariant = attempt > 1;
      showMedia(bestMedia, bestSize);
      return;
    }
    if (!bytes) {
      throw new Error("The media request expired before it was opened.");
    }

    const mimeType = typeof payload.mimeType === "string" ? payload.mimeType : "";
    const blob = new Blob([bytes], mimeType ? { type: mimeType } : undefined);
    objectUrl = URL.createObjectURL(blob);
    const isVideo = payload.kind === "video" || mimeType.startsWith("video/");
    const media = document.createElement(isVideo ? "video" : "img");
    const audioBytes = normalizeBytes(payload?.audioBytes);
    const audioMimeType = typeof payload.audioMimeType === "string" ? payload.audioMimeType : "audio/mp4";

    if (isVideo) {
      media.controls = true;
      media.playsInline = true;
      media.preload = "auto";
      bindSeekFeedback(media);
      if (audioBytes) {
        const audioBlob = new Blob([audioBytes], { type: audioMimeType || "audio/mp4" });
        audioObjectUrl = URL.createObjectURL(audioBlob);
        const audio = document.createElement("audio");
        audio.preload = "auto";
        audio.src = audioObjectUrl;
        bindCompanionAudio(media, audio);
      }
    } else {
      media.alt = "Full-size blob image";
      media.draggable = false;
    }

    const size = await waitForMedia(media, isVideo);
    showMedia(media, size);
    if (isVideo) {
      await waitForVideoPlayable(media);
      applyVolumeToMedia();
      try {
        await media.play();
        syncCompanionAudio(true);
      } catch {
        // Autoplay may be blocked; native controls remain available.
      }
    }
  }

  function normalizeBytes(value) {
    if (value instanceof ArrayBuffer
      || Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
      return value;
    }

    if (ArrayBuffer.isView(value)) {
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    }

    return null;
  }

  savedVolume = readSavedVolume();
  volumeMuted = savedVolume === 0;
  setDebugEnabled(debugEnabled);
  debugLog(`viewer initialized queryDebug=${debugEnabled}`);
  bindZoomControls();
  browser.runtime.onMessage.addListener(handleStreamMessage);
  window.addEventListener("pagehide", cleanup, { once: true });
  void loadMedia().catch((error) => {
    showError(error instanceof Error ? error.message : "The media could not be opened.");
  });
})();
