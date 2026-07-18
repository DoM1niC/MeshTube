// iOS-/iPadOS-Safari erkennen. iPadOS meldet sich seit iPadOS 13 als „Macintosh",
// daher der Touch-Check. Relevant für HLS: dort ist natives HLS (über das
// <video>-Element) zuverlässiger als hls.js über ManagedMediaSource.
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iP(hone|od|ad)/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  );
}
