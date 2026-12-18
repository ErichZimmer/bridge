/**
 * Cross-browser WebExtension compatibility layer for Chromium browsers
 * (Chrome, Edge, Brave, Vivaldi, Opera, Arc, Chromium) and Firefox MV3.
 */

export const ext = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;

export const isFirefox = Boolean(
  globalThis.browser?.runtime?.getBrowserInfo ||
  (typeof navigator !== "undefined" && /\bFirefox\//i.test(navigator.userAgent))
);

export const hasDebuggerApi = Boolean(ext?.debugger && typeof ext.debugger.attach === "function");

/**
 * Best-effort browser brand classification for display and profile correlation.
 * Native Messaging Host enriches this with exact parent binary verification.
 */
export function detectBrowserHint() {
  try {
    const brands = navigator.userAgentData?.brands || [];
    const names = brands.map((b) => String(b.brand || "").toLowerCase());
    if (names.some((n) => n.includes("microsoft edge"))) return "msedge";
    if (names.some((n) => n.includes("brave"))) return "brave";
    if (names.some((n) => n.includes("opera"))) return "opera";
    if (names.some((n) => n.includes("vivaldi"))) return "vivaldi";
    if (names.some((n) => n.includes("arc"))) return "arc";
    if (names.some((n) => n.includes("google chrome"))) return "chrome";

    const ua = String(navigator.userAgent || "").toLowerCase();
    if (ua.includes("edg/")) return "msedge";
    if (ua.includes("opr/") || ua.includes("opera")) return "opera";
    if (ua.includes("vivaldi")) return "vivaldi";
    if (ua.includes("firefox/")) return "firefox";
    if (ua.includes("brave")) return "brave";
    if (ua.includes("chrome/")) return "chrome";
  } catch (_) {
    // Ignore non-browser test runners
  }
  return "chromium";
}

export function browserDisplayName(browserId) {
  const map = {
    chrome: "Google Chrome",
    msedge: "Microsoft Edge",
    brave: "Brave Browser",
    vivaldi: "Vivaldi",
    opera: "Opera",
    arc: "Arc Browser",
    chromium: "Chromium",
    firefox: "Mozilla Firefox",
  };
  return map[String(browserId || "").toLowerCase()] || "Chromium Browser";
}

export function getExtensionCapabilities() {
  return {
    nativeMessaging: Boolean(ext?.runtime?.connectNative),
    cookies: Boolean(ext?.cookies?.getAll),
    tabs: Boolean(ext?.tabs?.query),
    windows: Boolean(ext?.windows?.getAll),
    scripting: Boolean(ext?.scripting?.executeScript),
    debugger: hasDebuggerApi,
    storage: Boolean(ext?.storage?.local),
    alarms: Boolean(ext?.alarms?.create),
  };
}
