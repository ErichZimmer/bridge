/**
 * Global Roshi "Under Agent Control" Tab Indicator injectors.
 *
 * IMPORTANT: Each exported function MUST be 100% self-contained (zero outer closures)
 * because chrome.scripting.executeScript serializes `func.toString()` into the target tab.
 *
 * Uses pure DOM construction (createElement / textContent) — NEVER innerHTML — so it
 * passes strict Trusted Types CSPs on Google Messages, Google Chat, and Google Recorder.
 */

export function injectAgentIndicator(cfg) {
  const HOST_ID = "roshi-agent-control-host";
  const FAVICON_ID = "roshi-agent-favicon";
  const THEME_ID = "roshi-agent-theme-color";
  const STATE_KEY = "__twinBridgeIndicatorState";

  const mode = cfg?.mode === "watching" ? "watching" : "active";
  const accent = String(cfg?.accent || "#d4a853");
  const secondary = String(cfg?.secondary || "#38bdf8");
  const themeActive = String(cfg?.themeColor || "#1a2942");
  const themeWatching = String(cfg?.themeWatching || "#0c1b2e");
  const ringColor = mode === "watching" ? secondary : accent;
  const serviceName = String(cfg?.serviceName || "TWiN's Bridge");
  const statusText = String(cfg?.statusText || (mode === "watching" ? "Connected · Ready" : "Agent Active"));
  const titlePrefix = String(cfg?.titlePrefix || "[Roshi] ");
  const logoDataUri = String(cfg?.logoDataUri || "");

  const state = globalThis[STATE_KEY] || (globalThis[STATE_KEY] = {});

  // 1. Save & update document.title
  if (typeof state.origTitle !== "string") {
    const curTitle = String(document.title || "");
    state.origTitle = curTitle.startsWith(titlePrefix) ? curTitle.slice(titlePrefix.length) : curTitle;
  }
  if (mode === "active" && titlePrefix) {
    if (!document.title.startsWith(titlePrefix)) {
      document.title = titlePrefix + state.origTitle;
    }
  } else if (typeof state.origTitle === "string") {
    document.title = state.origTitle;
  }

  // 2. Save & swap favicon (<link rel="icon">) with luminous Roshi/TWiN status badge
  if (!Array.isArray(state.origFavicons)) {
    state.origFavicons = Array.from(
      document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"]')
    ).map((el) => ({
      el,
      href: el.getAttribute("href") || "",
      rel: el.getAttribute("rel") || "icon",
    }));
  }

  const svgStr =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<circle cx="32" cy="32" r="30" fill="#08101c" stroke="${ringColor}" stroke-width="5"/>` +
    `<circle cx="32" cy="32" r="16" fill="none" stroke="${accent}" stroke-width="5" stroke-dasharray="84 18" stroke-linecap="round"/>` +
    `<circle cx="50" cy="14" r="9.5" fill="${ringColor}" stroke="#08101c" stroke-width="3"/>` +
    `</svg>`;
  const svgIconUrl = "data:image/svg+xml," + encodeURIComponent(svgStr);

  let iconEl = document.getElementById(FAVICON_ID);
  if (!iconEl) {
    for (const f of state.origFavicons) {
      try {
        f.el.remove();
      } catch (_) {}
    }
    iconEl = document.createElement("link");
    iconEl.id = FAVICON_ID;
    iconEl.rel = "icon";
    iconEl.type = "image/svg+xml";
    (document.head || document.documentElement).appendChild(iconEl);
  }
  iconEl.href = svgIconUrl;

  // 3. Save & tint <meta name="theme-color">
  let themeEl = document.querySelector('meta[name="theme-color"]');
  if (typeof state.origThemeColor === "undefined") {
    state.origThemeColor = themeEl ? themeEl.getAttribute("content") || "" : null;
  }
  if (!themeEl) {
    themeEl = document.createElement("meta");
    themeEl.name = "theme-color";
    themeEl.id = THEME_ID;
    (document.head || document.documentElement).appendChild(themeEl);
  }
  themeEl.setAttribute("content", mode === "watching" ? themeWatching : themeActive);

  // 4. Non-blocking Shadow DOM luminous perimeter frame + compact corner pill (zero innerHTML)
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    (document.documentElement || document.body).appendChild(host);
  }
  const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
  while (shadow.firstChild) {
    shadow.removeChild(shadow.firstChild);
  }

  const borderOpacity = mode === "watching" ? "0.38" : "0.90";
  const styleEl = document.createElement("style");
  styleEl.textContent = `
    .frame {
      position: fixed;
      inset: 0;
      pointer-events: none;
      box-shadow: inset 0 0 0 3px ${ringColor}, inset 0 0 18px ${ringColor};
      opacity: ${borderOpacity};
      transition: opacity 0.25s ease;
    }
    .pill {
      position: fixed;
      top: 10px;
      right: 14px;
      pointer-events: none;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 12px;
      border-radius: 999px;
      font: 600 12px/1.2 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      color: #e8eef7;
      background: rgba(8, 16, 28, 0.92);
      border: 1px solid ${ringColor};
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(8px);
    }
    .logo {
      width: 16px;
      height: 16px;
      object-fit: contain;
      border-radius: 4px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: ${ringColor};
      box-shadow: 0 0 10px ${ringColor};
      animation: twin-bridge-pulse 1.5s ease-in-out infinite;
    }
    @keyframes twin-bridge-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.82); }
    }
    .sub {
      color: #93a4bd;
      font-weight: 500;
    }
    @media (prefers-reduced-motion: reduce) {
      .dot { animation: none; }
    }
  `;

  const frameEl = document.createElement("div");
  frameEl.className = "frame";

  const pillEl = document.createElement("div");
  pillEl.className = "pill";
  pillEl.setAttribute("role", "status");
  pillEl.setAttribute("aria-live", "polite");

  const dotEl = document.createElement("span");
  dotEl.className = "dot";
  pillEl.appendChild(dotEl);

  if (logoDataUri) {
    const imgEl = document.createElement("img");
    imgEl.className = "logo";
    imgEl.src = logoDataUri;
    imgEl.alt = "";
    pillEl.appendChild(imgEl);
  }

  const nameSpan = document.createElement("span");
  nameSpan.textContent = serviceName;
  pillEl.appendChild(nameSpan);

  const subSpan = document.createElement("span");
  subSpan.className = "sub";
  subSpan.textContent = "· " + statusText;
  pillEl.appendChild(subSpan);

  shadow.appendChild(styleEl);
  shadow.appendChild(frameEl);
  shadow.appendChild(pillEl);

  if (document.documentElement) {
    document.documentElement.dataset.twinBridgeControl = mode;
  }

  return { ok: true, mode, title: document.title };
}

export function clearAgentIndicator() {
  const HOST_ID = "roshi-agent-control-host";
  const FAVICON_ID = "roshi-agent-favicon";
  const THEME_ID = "roshi-agent-theme-color";
  const STATE_KEY = "__twinBridgeIndicatorState";

  const host = document.getElementById(HOST_ID);
  if (host) host.remove();

  const iconEl = document.getElementById(FAVICON_ID);
  if (iconEl) iconEl.remove();

  const state = globalThis[STATE_KEY] || {};
  if (Array.isArray(state.origFavicons)) {
    for (const f of state.origFavicons) {
      try {
        f.el.setAttribute("href", f.href);
        (document.head || document.documentElement).appendChild(f.el);
      } catch (_) {}
    }
  }

  const themeEl = document.querySelector('meta[name="theme-color"]');
  if (typeof state.origThemeColor !== "undefined") {
    if (state.origThemeColor === null) {
      if (themeEl && themeEl.id === THEME_ID) themeEl.remove();
    } else if (themeEl) {
      themeEl.setAttribute("content", state.origThemeColor);
    }
  }

  if (typeof state.origTitle === "string") {
    document.title = state.origTitle;
  }

  if (document.documentElement) {
    delete document.documentElement.dataset.twinBridgeControl;
  }
  try {
    delete globalThis[STATE_KEY];
  } catch (_) {}

  return { ok: true, restored: true };
}
