(function exposeBlobMediaZoom(root, factory) {
  "use strict";

  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.BlobMediaZoom = api;
  }
})(globalThis, () => {
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 8;

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function clampZoom(value) {
    const numericValue = Number(value);
    return Number.isFinite(numericValue)
      ? clamp(numericValue, MIN_ZOOM, MAX_ZOOM)
      : 1;
  }

  function getFitScale(mediaWidth, mediaHeight, viewportWidth, viewportHeight) {
    if (![mediaWidth, mediaHeight, viewportWidth, viewportHeight].every(
      (value) => Number.isFinite(value) && value > 0
    )) {
      return 1;
    }

    return Math.min(1, viewportWidth / mediaWidth, viewportHeight / mediaHeight);
  }

  function clampTranslation({
    x,
    y,
    mediaWidth,
    mediaHeight,
    scale,
    viewportWidth,
    viewportHeight
  }) {
    const maxX = Math.max(0, (mediaWidth * scale - viewportWidth) / 2);
    const maxY = Math.max(0, (mediaHeight * scale - viewportHeight) / 2);
    return {
      x: clamp(x, -maxX, maxX),
      y: clamp(y, -maxY, maxY)
    };
  }

  function zoomAroundPoint({
    scale,
    nextScale,
    translationX,
    translationY,
    pointerX,
    pointerY,
    mediaWidth,
    mediaHeight,
    viewportWidth,
    viewportHeight
  }) {
    const safeScale = scale > 0 ? scale : 1;
    const safeNextScale = clampZoom(nextScale);
    const mediaPointX = (pointerX - viewportWidth / 2 - translationX) / safeScale;
    const mediaPointY = (pointerY - viewportHeight / 2 - translationY) / safeScale;
    const translation = clampTranslation({
      x: pointerX - viewportWidth / 2 - mediaPointX * safeNextScale,
      y: pointerY - viewportHeight / 2 - mediaPointY * safeNextScale,
      mediaWidth,
      mediaHeight,
      scale: safeNextScale,
      viewportWidth,
      viewportHeight
    });

    return {
      scale: safeNextScale,
      translationX: translation.x,
      translationY: translation.y
    };
  }

  return {
    MAX_ZOOM,
    MIN_ZOOM,
    clampTranslation,
    clampZoom,
    getFitScale,
    zoomAroundPoint
  };
});
