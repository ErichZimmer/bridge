/**
 * Canonical Roshi & TWiN MCP metadata, domain presets, and Playwright-compatible cookie normalization.
 */

export const KNOWN_ROSHI_MCPS = {
  "roshi-google-chat-mcp": {
    id: "roshi-google-chat-mcp",
    label: "Roshi Google Chat",
    shortLabel: "Google Chat",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#1a2942",
    domains: ["chat.google.com", "mail.google.com", "google.com", "accounts.google.com"],
  },
  "roshi-google-messages-mcp": {
    id: "roshi-google-messages-mcp",
    label: "Roshi Messages",
    shortLabel: "Google Messages",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#1b2840",
    domains: ["messages.google.com", "google.com", "accounts.google.com"],
  },
  "roshi-recorder-mcp": {
    id: "roshi-recorder-mcp",
    label: "Roshi Recorder",
    shortLabel: "Google Recorder",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#1a2942",
    domains: ["recorder.google.com", "pixelrecorder-pa.clients6.google.com", "google.com", "accounts.google.com"],
  },
  "roshi-one-legal-mcp": {
    id: "roshi-one-legal-mcp",
    label: "Roshi One Legal",
    shortLabel: "One Legal",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#1a2942",
    domains: ["platform.onelegal.com", "idp.onelegal.com", "onelegal.com"],
  },
  "roshi-tyler-tech-mcp": {
    id: "roshi-tyler-tech-mcp",
    label: "Roshi Tyler Tech",
    shortLabel: "Tyler Tech",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#1a2942",
    domains: ["tylertech.cloud", "tylerhost.net", "odysseyfileandserve.com"],
  },
  "roshi-truefiling-mcp": {
    id: "roshi-truefiling-mcp",
    label: "Roshi TrueFiling",
    shortLabel: "TrueFiling",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#1a2942",
    domains: ["tf3.truefiling.com", "truefiling.com", "mifile.courts.michigan.gov", "courts.michigan.gov"],
  },
  "roshi-chase-mcp": {
    id: "roshi-chase-mcp",
    label: "Roshi Chase",
    shortLabel: "Chase Bank",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#0b2545",
    domains: ["secure.chase.com", "chase.com"],
  },
  "roshi-linkedin-mcp": {
    id: "roshi-linkedin-mcp",
    label: "Roshi LinkedIn",
    shortLabel: "LinkedIn",
    accent: "#d4a853",
    secondary: "#38bdf8",
    themeColor: "#0b2545",
    domains: ["www.linkedin.com", "linkedin.com", "licdn.com"],
  },
  "roshi-server-manager-mcp": {
    id: "roshi-server-manager-mcp",
    label: "Roshi Server Manager",
    shortLabel: "Server Manager",
    accent: "#d4a853",
    secondary: "#34d399",
    themeColor: "#0f2238",
    domains: ["roshi.servers.local"],
  },
};

export const BUILTIN_HOST_ORIGINS = ["*://*/*"];

export function resolveMcpMeta(mcpId) {
  const key = String(mcpId || "").trim().toLowerCase();
  return (
    KNOWN_ROSHI_MCPS[key] || {
      id: key || "twin-roshi-mcp",
      label: mcpId || "TWiN's Bridge",
      shortLabel: mcpId || "TWiN Agent",
      accent: "#d4a853",
      secondary: "#38bdf8",
      themeColor: "#1a2942",
      domains: [],
    }
  );
}

/**
 * Convert a chrome.cookies.Cookie object to Playwright/httpx compatible cookie JSON.
 */
export function toPlaywrightCookie(c) {
  if (!c || !c.name) return null;
  const sameSiteMap = {
    strict: "Strict",
    lax: "Lax",
    no_restriction: "None",
    unspecified: "Lax",
  };
  const ssKey = String(c.sameSite || "lax").toLowerCase();
  const out = {
    name: String(c.name),
    value: String(c.value ?? ""),
    domain: String(c.domain || ""),
    path: String(c.path || "/"),
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly),
    sameSite: sameSiteMap[ssKey] || "Lax",
  };
  if (typeof c.expirationDate === "number" && Number.isFinite(c.expirationDate) && c.expirationDate > 0) {
    out.expires = c.expirationDate;
  }
  return out;
}

/**
 * Normalize a single user-supplied domain or wildcard rule for the Domain Blocklist.
 * Examples:
 *   "https://secure.example.com/login" -> "secure.example.com"
 *   "*.example.com" -> "example.com"
 *   "*wallet*" -> "*wallet*"
 */
export function normalizeBlocklistEntry(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  s = s.split(/[/?#]/)[0] || "";
  s = s.split(":")[0] || "";
  if (s.startsWith("*.")) s = s.slice(2);
  s = s.replace(/^\.+|\.+$/g, "");
  if (!s || s === "*" || !/^[a-z0-9._*-]+$/.test(s)) return "";
  return s;
}

export function normalizeBlocklist(entries) {
  const seen = new Set();
  const out = [];
  for (const raw of entries || []) {
    const clean = normalizeBlocklistEntry(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.sort();
}

export function hostMatchesBlockEntry(hostname, entry) {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  const rule = normalizeBlocklistEntry(entry);
  if (!host || !rule) return false;
  if (rule.includes("*")) {
    const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    try {
      return new RegExp(`^${escaped}$`, "i").test(host);
    } catch (_) {
      return false;
    }
  }
  return host === rule || host.endsWith("." + rule);
}

export function isDomainBlocked(domainOrHost, blockedDomains = []) {
  const host = normalizeBlocklistEntry(domainOrHost);
  if (!host) return { blocked: false, matchedRule: "" };
  for (const rule of blockedDomains || []) {
    if (hostMatchesBlockEntry(host, rule)) {
      return { blocked: true, matchedRule: normalizeBlocklistEntry(rule) };
    }
  }
  return { blocked: false, matchedRule: "" };
}

export function isUrlBlocked(url, blockedDomains = []) {
  const raw = String(url || "").trim();
  if (!raw || !blockedDomains?.length) return { blocked: false, matchedRule: "" };
  try {
    const parsed = new URL(raw);
    return isDomainBlocked(parsed.hostname, blockedDomains);
  } catch (_) {
    return isDomainBlocked(raw, blockedDomains);
  }
}

/**
 * Filter a list of cookies cleanly by domain suffix/exact match, strip blocked domains, and deduplicate.
 */
export function filterAndDedupeCookies(cookies, domains = [], names = [], blockedDomains = []) {
  const normDomains = (domains || []).map((d) => String(d || "").trim().toLowerCase().replace(/^\./, "")).filter(Boolean);
  const normNames = new Set((names || []).map((n) => String(n || "").trim()).filter(Boolean));
  const seen = new Set();
  const out = [];

  for (const raw of cookies || []) {
    if (!raw || !raw.name) continue;
    if (normNames.size > 0 && !normNames.has(raw.name)) continue;

    const cDom = String(raw.domain || "").trim().toLowerCase().replace(/^\./, "");
    if (blockedDomains?.length && isDomainBlocked(cDom, blockedDomains).blocked) {
      continue;
    }
    if (normDomains.length > 0) {
      const matched = normDomains.some((d) => cDom === d || cDom.endsWith("." + d));
      if (!matched) continue;
    }

    const key = `${raw.name}\u0000${raw.domain || ""}\u0000${raw.path || "/"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const converted = toPlaywrightCookie(raw);
    if (converted) out.push(converted);
  }
  return out;
}

export function isInspectOrRestrictedUrl(url) {
  const low = String(url || "").trim().toLowerCase();
  if (!low) return true;
  return (
    low.startsWith("chrome://") ||
    low.startsWith("edge://") ||
    low.startsWith("brave://") ||
    low.startsWith("vivaldi://") ||
    low.startsWith("opera://") ||
    low.startsWith("about:") ||
    low.startsWith("chrome-extension://") ||
    low.startsWith("moz-extension://") ||
    low.startsWith("devtools://") ||
    low.startsWith("view-source:")
  );
}
