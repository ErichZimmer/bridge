import {
  browserDisplayName,
  detectBrowserHint,
  ext,
  getExtensionCapabilities,
  hasDebuggerApi,
} from "../shared/compat.js";
import {
  BUILTIN_HOST_ORIGINS,
  filterAndDedupeCookies,
  isDomainBlocked,
  isInspectOrRestrictedUrl,
  isUrlBlocked,
  normalizeBlocklist,
  normalizeBlocklistEntry,
  resolveMcpMeta,
} from "../shared/domain-policy.js";
import { clearAgentIndicator, injectAgentIndicator } from "../shared/indicator.js";
import { runBundledPageAction } from "../shared/page-actions.js";

const NATIVE_HOST_NAME = "com.twin.roshi_bridge";
const KEEPALIVE_ALARM = "twin-bridge-keepalive";
const SERVER_MANAGER_ORIGIN = "https://roshi.servers.local";
const MAX_ACTIVITY_ITEMS = 40;

// Ephemeral connection handle (re-created cleanly whenever SW wakes)
let nativePort = null;
let nativeState = {
  connected: false,
  connecting: false,
  lastError: "",
  lastConnectedAt: 0,
  reconnectAttempts: 0,
  serverManagerUrl: SERVER_MANAGER_ORIGIN,
  detectedBrowser: detectBrowserHint(),
  discoveredProfiles: [],
};
const debuggerAttachLocks = new Map();
let logoDataUriCache = "";

// ---------------------------------------------------------------------------
// Top-level synchronous MV3 event listener registration
// ---------------------------------------------------------------------------

ext.runtime.onInstalled.addListener((details) => {
  void handleLifecycleStartup(`installed:${details?.reason || "unknown"}`);
});

ext.runtime.onStartup.addListener(() => {
  void handleLifecycleStartup("startup");
});

ext.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === KEEPALIVE_ALARM) {
    void ensureNativeConnection("alarm");
  }
});

if (ext.windows?.onCreated) {
  ext.windows.onCreated.addListener(() => {
    if (!nativePort && !nativeState.connecting) {
      void ensureNativeConnection("window_created");
    }
  });
}

if (ext.tabs?.onCreated) {
  ext.tabs.onCreated.addListener(() => {
    if (!nativePort && !nativeState.connecting) {
      void ensureNativeConnection("tab_created");
    }
  });
}

ext.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!nativePort && !nativeState.connecting) {
    void ensureNativeConnection("tab_updated");
  }
  if (changeInfo.status === "complete") {
    void rehydrateControlledTab(tabId, tab);
  }
});

// Immediately reconnect whenever Chrome wakes the MV3 service worker from idle/closed state
void ensureNativeConnection("sw_wake");

ext.tabs.onRemoved.addListener((tabId) => {
  void handleTabRemoved(tabId);
});

if (hasDebuggerApi) {
  ext.debugger.onDetach.addListener((source, reason) => {
    if (typeof source?.tabId === "number") {
      void handleDebuggerDetached(source.tabId, reason || "detached");
    }
  });
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id && sender.id !== ext.runtime.id) {
    return false;
  }
  (async () => {
    try {
      const result = await handleUiMessage(message || {});
      sendResponse({ ok: true, ...result });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();
  return true;
});

// ---------------------------------------------------------------------------
// Persistent storage helpers (zero reliance on SW globals across sleep cycles)
// ---------------------------------------------------------------------------

async function getLocalConfig() {
  const data = await ext.storage.local.get({
    sessionId: "",
    paused: false,
    profileDirectory: "",
    profileDisplayName: "",
    profileEmail: "",
    blockedDomains: [],
    activityLog: [],
    discoveredProfiles: [],
    detectedBrowser: "",
  });
  data.blockedDomains = normalizeBlocklist(data.blockedDomains);
  if (!data.sessionId) {
    data.sessionId = crypto.randomUUID();
    await ext.storage.local.set({ sessionId: data.sessionId });
  }
  return data;
}

async function getSessionState() {
  const storageArea = ext.storage.session || ext.storage.local;
  const data = await storageArea.get({
    controlledTabs: {},
    debuggerTabs: {},
  });
  return {
    controlledTabs: data.controlledTabs || {},
    debuggerTabs: data.debuggerTabs || {},
  };
}

async function setControlledTab(tabId, info) {
  const storageArea = ext.storage.session || ext.storage.local;
  const { controlledTabs = {} } = await storageArea.get({ controlledTabs: {} });
  if (info === null) {
    delete controlledTabs[String(tabId)];
  } else {
    controlledTabs[String(tabId)] = info;
  }
  await storageArea.set({ controlledTabs });
  await refreshActionBadge();
}

async function setDebuggerTabAttached(tabId, attached) {
  const storageArea = ext.storage.session || ext.storage.local;
  const { debuggerTabs = {} } = await storageArea.get({ debuggerTabs: {} });
  if (attached) {
    debuggerTabs[String(tabId)] = { attachedAt: Date.now() };
  } else {
    delete debuggerTabs[String(tabId)];
  }
  await storageArea.set({ debuggerTabs });
}

async function appendActivity(entry) {
  const { activityLog = [] } = await ext.storage.local.get({ activityLog: [] });
  const cleanEntry = {
    at: new Date().toISOString(),
    mcpId: String(entry.mcpId || "twin-roshi-mcp"),
    mcpLabel: resolveMcpMeta(entry.mcpId).label,
    action: String(entry.action || ""),
    detail: String(entry.detail || ""),
    ok: entry.ok !== false,
  };
  const next = [cleanEntry, ...activityLog].slice(0, MAX_ACTIVITY_ITEMS);
  await ext.storage.local.set({ activityLog: next });
}

async function getLogoDataUri() {
  if (logoDataUriCache) return logoDataUriCache;
  try {
    const url = ext.runtime.getURL("assets/logo.png");
    const resp = await fetch(url);
    if (resp.ok) {
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      logoDataUriCache = `data:image/png;base64,${btoa(bin)}`;
      return logoDataUriCache;
    }
  } catch (_) {}
  return "";
}

async function refreshActionBadge() {
  try {
    const cfg = await getLocalConfig();
    const { controlledTabs } = await getSessionState();
    const activeEntries = Object.values(controlledTabs).filter((t) => t?.mode !== "watching");
    const totalControlled = Object.keys(controlledTabs).length;

    if (cfg.paused) {
      await ext.action.setBadgeText({ text: "OFF" });
      await ext.action.setBadgeBackgroundColor({ color: "#475569" });
      await ext.action.setTitle({ title: "TWiN's Bridge — Paused by user" });
      return;
    }

    if (activeEntries.length > 0) {
      await ext.action.setBadgeText({ text: String(activeEntries.length) });
      await ext.action.setBadgeBackgroundColor({ color: "#d4a853" });
      await ext.action.setTitle({
        title: `TWiN's Bridge — Controlling ${activeEntries.length} tab(s)`,
      });
      return;
    }

    if (totalControlled > 0) {
      await ext.action.setBadgeText({ text: "●" });
      await ext.action.setBadgeBackgroundColor({ color: "#38bdf8" });
      await ext.action.setTitle({
        title: `TWiN's Bridge — Watching ${totalControlled} parked tab(s)`,
      });
      return;
    }

    if (!nativeState.connected && nativeState.lastError) {
      await ext.action.setBadgeText({ text: "!" });
      await ext.action.setBadgeBackgroundColor({ color: "#f59e0b" });
      await ext.action.setTitle({ title: "TWiN's Bridge — Click to connect local host" });
      return;
    }

    await ext.action.setBadgeText({ text: "" });
    const profLabel = cfg.profileDisplayName || cfg.profileDirectory || "Active Profile";
    await ext.action.setTitle({
      title: nativeState.connected
        ? `TWiN's Bridge — Connected (${profLabel})`
        : "TWiN's Bridge — Connecting…",
    });
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Lifecycle & Native Messaging Host connection
// ---------------------------------------------------------------------------

async function handleLifecycleStartup(reason) {
  await getLocalConfig();
  await ext.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  await ensureNativeConnection(reason);
  await refreshActionBadge();
}

function serializeControlledTabsForWire(controlledTabs) {
  return Object.values(controlledTabs || {})
    .filter((t) => t && typeof t === "object")
    .map((t) => ({
      tabId: t.tabId,
      mcpId: t.mcpId || "",
      serviceName: t.serviceName || "",
      statusText: t.statusText || "",
      mode: t.mode || "active",
      url: t.url || "",
      title: t.title || "",
      openedByBridge: Boolean(t.openedByBridge),
      updatedAt: t.updatedAt || 0,
    }));
}

async function buildHelloPayload() {
  const cfg = await getLocalConfig();
  const { controlledTabs } = await getSessionState();
  const manifest = ext.runtime.getManifest();
  return {
    type: "hello",
    session_id: cfg.sessionId,
    extension_id: ext.runtime.id,
    version: manifest.version,
    browser_hint: cfg.detectedBrowser || detectBrowserHint(),
    user_agent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    profile_directory: cfg.profileDirectory || "",
    profile_display_name: cfg.profileDisplayName || "",
    profile_email: cfg.profileEmail || "",
    paused: Boolean(cfg.paused),
    blocked_domains_count: (cfg.blockedDomains || []).length,
    capabilities: getExtensionCapabilities(),
    controlled_tabs: serializeControlledTabsForWire(controlledTabs),
  };
}

function sendNativeMessage(payload) {
  if (!nativePort) return false;
  try {
    nativePort.postMessage(payload);
    return true;
  } catch (_) {
    return false;
  }
}

async function pushStateUpdate() {
  if (!nativePort || !nativeState.connected) return;
  const cfg = await getLocalConfig();
  const { controlledTabs } = await getSessionState();
  sendNativeMessage({
    type: "state_update",
    session_id: cfg.sessionId,
    extension_id: ext.runtime.id,
    browser_hint: cfg.detectedBrowser || detectBrowserHint(),
    profile_directory: cfg.profileDirectory || "",
    profile_display_name: cfg.profileDisplayName || "",
    profile_email: cfg.profileEmail || "",
    paused: Boolean(cfg.paused),
    blocked_domains_count: (cfg.blockedDomains || []).length,
    controlled_tabs: serializeControlledTabsForWire(controlledTabs),
  });
}

async function ensureNativeConnection(reason = "auto") {
  if (nativePort || nativeState.connecting) {
    return nativeState.connected;
  }
  if (!ext.runtime.connectNative) {
    nativeState.lastError = "Native Messaging API unavailable in this browser context.";
    await refreshActionBadge();
    return false;
  }

  nativeState.connecting = true;
  try {
    const port = ext.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;
    nativeState.connected = true;
    nativeState.connecting = false;
    nativeState.lastError = "";
    nativeState.lastConnectedAt = Date.now();
    nativeState.reconnectAttempts = 0;

    port.onMessage.addListener((msg) => {
      void handleNativeInbound(msg);
    });

    port.onDisconnect.addListener(() => {
      const errMsg = ext.runtime.lastError?.message || "Native host disconnected.";
      if (nativePort === port) {
        nativePort = null;
      }
      nativeState.connected = false;
      nativeState.connecting = false;
      nativeState.lastError = errMsg;
      nativeState.reconnectAttempts += 1;
      void refreshActionBadge();
    });

    const hello = await buildHelloPayload();
    hello.reason = reason;
    port.postMessage(hello);
    await refreshActionBadge();
    return true;
  } catch (err) {
    nativePort = null;
    nativeState.connected = false;
    nativeState.connecting = false;
    nativeState.lastError = String(err?.message || err);
    nativeState.reconnectAttempts += 1;
    await refreshActionBadge();
    return false;
  }
}

async function handleNativeInbound(msg) {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "welcome") {
    const updates = {};
    if (msg.browser && typeof msg.browser === "string") {
      nativeState.detectedBrowser = msg.browser;
      updates.detectedBrowser = msg.browser;
    }
    if (Array.isArray(msg.discovered_profiles)) {
      nativeState.discoveredProfiles = msg.discovered_profiles;
      updates.discoveredProfiles = msg.discovered_profiles;
    }
    if (msg.server_manager_url) {
      nativeState.serverManagerUrl = String(msg.server_manager_url);
    }

    const cfg = await getLocalConfig();
    if (!cfg.profileDirectory && msg.recommended_profile?.profile_directory) {
      updates.profileDirectory = String(msg.recommended_profile.profile_directory);
      updates.profileDisplayName = String(msg.recommended_profile.display_name || updates.profileDirectory);
      updates.profileEmail = String(msg.recommended_profile.email || "");
    }
    if (Object.keys(updates).length > 0) {
      await ext.storage.local.set(updates);
    }
    await refreshActionBadge();
    return;
  }

  if (msg.type === "pong") {
    return;
  }

  if (msg.type === "command") {
    const requestId = String(msg.request_id || "");
    const action = String(msg.action || "");
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    try {
      const result = await dispatchBridgeCommand(action, params);
      sendNativeMessage({ type: "reply", request_id: requestId, ok: true, result });
    } catch (err) {
      sendNativeMessage({
        type: "reply",
        request_id: requestId,
        ok: false,
        error: String(err?.message || err),
        error_code: err?.code || "BRIDGE_COMMAND_ERROR",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Command Execution Router
// ---------------------------------------------------------------------------

async function dispatchBridgeCommand(action, params) {
  const cfg = await getLocalConfig();

  if (action === "ping" || action === "status") {
    const { controlledTabs, debuggerTabs } = await getSessionState();
    const perms = await ext.permissions.getAll();
    return {
      session_id: cfg.sessionId,
      extension_id: ext.runtime.id,
      version: ext.runtime.getManifest().version,
      browser: cfg.detectedBrowser || nativeState.detectedBrowser || detectBrowserHint(),
      profile_directory: cfg.profileDirectory || "",
      profile_display_name: cfg.profileDisplayName || "",
      profile_email: cfg.profileEmail || "",
      paused: Boolean(cfg.paused),
      blocked_domains: cfg.blockedDomains || [],
      capabilities: getExtensionCapabilities(),
      controlled_tabs: serializeControlledTabsForWire(controlledTabs),
      debugger_tab_ids: Object.keys(debuggerTabs).map((k) => Number(k)),
      granted_origins: perms?.origins || [],
    };
  }

  if (cfg.paused) {
    const err = new Error("TWiN's Bridge is currently paused by the user. Resume it in the toolbar popup to continue.");
    err.code = "BRIDGE_PAUSED";
    throw err;
  }

  const mcpId = String(params.mcp_id || "twin-roshi-mcp");
  const blockedDomains = cfg.blockedDomains || [];

  if (action === "cookies.getAll") {
    const domains = Array.isArray(params.domains)
      ? params.domains
      : params.domain
        ? [params.domain]
        : [];
    const urls = Array.isArray(params.urls)
      ? params.urls
      : params.url
        ? [params.url]
        : [];
    const names = Array.isArray(params.names) ? params.names : [];

    if (urls.length === 0 && domains.length === 0) {
      throw new Error("cookies.getAll requires explicit 'domains' or 'urls' (blanket cookie dump is disallowed).");
    }

    const allowedUrls = [];
    const allowedDomains = [];
    const blockedHits = [];

    for (const u of urls) {
      const chk = isUrlBlocked(String(u), blockedDomains);
      if (chk.blocked) {
        blockedHits.push(chk.matchedRule || safeHostOf(String(u)));
      } else {
        allowedUrls.push(String(u));
      }
    }
    for (const dom of domains) {
      const cleanDom = String(dom || "").trim().replace(/^\./, "");
      if (!cleanDom) continue;
      const chk = isDomainBlocked(cleanDom, blockedDomains);
      if (chk.blocked) {
        blockedHits.push(chk.matchedRule || cleanDom);
      } else {
        allowedDomains.push(cleanDom);
      }
    }

    if (allowedUrls.length === 0 && allowedDomains.length === 0 && blockedHits.length > 0) {
      await appendActivity({
        mcpId,
        action: "cookies.getAll",
        detail: `Blocked by Domain Blocklist (${blockedHits[0]})`,
        ok: false,
      });
      const err = new Error(`Blocked by TWiN's Bridge Domain Blocklist (${blockedHits[0]}).`);
      err.code = "DOMAIN_BLOCKED";
      throw err;
    }

    const collected = [];
    for (const u of allowedUrls) {
      try {
        const list = await ext.cookies.getAll({ url: u });
        collected.push(...list);
      } catch (_) {}
    }
    for (const cleanDom of allowedDomains) {
      try {
        const list = await ext.cookies.getAll({ domain: cleanDom });
        collected.push(...list);
      } catch (_) {}
    }

    const cookies = filterAndDedupeCookies(collected, allowedDomains, names, blockedDomains);
    const domainSummary = (allowedDomains.length ? allowedDomains : allowedUrls).slice(0, 2).join(", ");
    await appendActivity({
      mcpId,
      action: "cookies.getAll",
      detail: `${cookies.length} cookies (${domainSummary})`,
    });
    return { cookies, count: cookies.length };
  }

  if (action === "tabs.list") {
    const allTabs = await ext.tabs.query({});
    const prefix = String(params.url_prefix || "").toLowerCase();
    const dom = String(params.domain || "").toLowerCase();
    const windowIdFilter =
      params.windowId !== undefined && params.windowId !== null && params.windowId !== ""
        ? Number(params.windowId)
        : null;
    const filtered = allTabs
      .filter((t) => {
        if (windowIdFilter !== null && Number(t.windowId) !== windowIdFilter) return false;
        if (isUrlBlocked(t.url, blockedDomains).blocked) return false;
        const u = String(t.url || "").toLowerCase();
        if (prefix && !u.startsWith(prefix)) return false;
        if (dom && !u.includes(dom)) return false;
        return true;
      })
      .map(serializeTab);
    return { tabs: filtered, count: filtered.length };
  }

  if (action === "windows.list") {
    const includeTabs = params.include_tabs !== false;
    const requestedTypes = Array.isArray(params.window_types) && params.window_types.length
      ? params.window_types.map((wt) => String(wt))
      : ["normal", "popup"];
    const { controlledTabs } = await getSessionState();
    const windows = await getProfileWindows(requestedTypes);
    let totalVisibleTabs = 0;
    let totalRawTabs = 0;
    let totalBlockedTabs = 0;

    const serializedWindows = windows
      .map((win) => {
        const rawTabs = Array.isArray(win?.tabs) ? win.tabs : [];
        let blockedTabCount = 0;
        const visibleTabs = [];
        for (const t of rawTabs) {
          if (isUrlBlocked(t?.url, blockedDomains).blocked) {
            blockedTabCount += 1;
            continue;
          }
          const ctrl = controlledTabs[String(t.id)] || null;
          visibleTabs.push(
            serializeTab(t, {
              controlled: Boolean(ctrl),
              controlledService: ctrl?.serviceName || ctrl?.mcpId || "",
              controlledMode: ctrl?.mode || "",
            })
          );
        }
        totalRawTabs += rawTabs.length;
        totalVisibleTabs += visibleTabs.length;
        totalBlockedTabs += blockedTabCount;
        const isZombieCandidate =
          rawTabs.length === 1 &&
          blockedTabCount === 0 &&
          isZombieWindowTab(rawTabs[0]);
        return {
          id: win.id,
          focused: Boolean(win.focused),
          state: win.state || "normal",
          type: win.type || "normal",
          incognito: Boolean(win.incognito),
          alwaysOnTop: Boolean(win.alwaysOnTop),
          top: typeof win.top === "number" ? win.top : null,
          left: typeof win.left === "number" ? win.left : null,
          width: typeof win.width === "number" ? win.width : null,
          height: typeof win.height === "number" ? win.height : null,
          tabCount: rawTabs.length,
          visibleTabCount: visibleTabs.length,
          blockedTabCount,
          isZombieCandidate,
          tabs: includeTabs ? visibleTabs : undefined,
        };
      })
      .sort((a, b) => {
        if (b.focused !== a.focused) return Number(b.focused) - Number(a.focused);
        return Number(a.id || 0) - Number(b.id || 0);
      });

    return {
      windows: serializedWindows,
      count: serializedWindows.length,
      total_tabs: totalVisibleTabs,
      total_raw_tabs: totalRawTabs,
      blocked_tab_count: totalBlockedTabs,
    };
  }

  if (action === "windows.close") {
    const windowId = requireWindowId(params.windowId ?? params.window_id);
    const dryRun = Boolean(params.dry_run);
    const targetWin = await getWindowById(windowId);
    if (!targetWin) {
      return { closed: false, reason: "already_closed", windowId };
    }
    const winTabs = Array.isArray(targetWin.tabs) ? targetWin.tabs : [];
    for (const t of winTabs) {
      if (t?.url) {
        await assertUrlAllowed(t.url, blockedDomains, mcpId, "windows.close");
      }
    }

    const allProfileWindows = await getProfileWindows(["normal", "popup"]);
    const otherProfileWindows = allProfileWindows.filter((w) => Number(w?.id) !== windowId);
    const otherRealTabs = otherProfileWindows.flatMap((w) =>
      (Array.isArray(w?.tabs) ? w.tabs : []).filter(isRealTab)
    );
    if (otherProfileWindows.length === 0 || (!params.allow_empty_last && otherRealTabs.length === 0 && !winTabs.some(isZombieWindowTab))) {
      return {
        closed: false,
        last_window_protected: true,
        windowId,
        tabCount: winTabs.length,
      };
    }

    if (dryRun) {
      return {
        dry_run: true,
        would_close: true,
        windowId,
        tabCount: winTabs.length,
        tab_ids: winTabs.map((t) => t.id).filter(Boolean),
      };
    }

    const closedTabIds = [];
    for (const t of winTabs) {
      if (!t?.id) continue;
      closedTabIds.push(t.id);
      await disarmBeforeUnloadForClose(t.id);
      await releaseTabControl(t.id);
    }
    await removeWindowSafely(windowId, winTabs);
    await appendActivity({
      mcpId,
      action: "windows.close",
      detail: `Closed window ${windowId} (${closedTabIds.length} tab${closedTabIds.length === 1 ? "" : "s"})`,
    });
    return {
      closed: true,
      windowId,
      closed_tab_ids: closedTabIds,
    };
  }

  if (action === "tabs.deduplicate") {
    const windowIdFilter =
      params.windowId !== undefined && params.windowId !== null && params.windowId !== ""
        ? requireWindowId(params.windowId)
        : null;
    const prefix = String(params.url_prefix || "").toLowerCase();
    const dom = String(params.domain || "").toLowerCase();
    const stripHash = params.strip_hash !== false;
    const stripQuery = Boolean(params.strip_query);
    const preservePinned = params.preserve_pinned !== false;
    const preserveActive = Boolean(params.preserve_active);
    const preserveControlled = params.preserve_controlled !== false;
    const dryRun = Boolean(params.dry_run);

    const { controlledTabs } = await getSessionState();
    const allProfileTabs = await getProfileTabs(["normal", "popup"]);
    let remainingRealCount = allProfileTabs.filter(isRealTab).length;

    const groups = new Map();
    for (const t of allProfileTabs) {
      if (!t?.id) continue;
      if (windowIdFilter !== null && Number(t.windowId) !== windowIdFilter) continue;
      if (isUrlBlocked(t.url, blockedDomains).blocked) continue;
      const rawUrl = String(t.url || "");
      const lowUrl = rawUrl.toLowerCase();
      if (prefix && !lowUrl.startsWith(prefix)) continue;
      if (dom && !lowUrl.includes(dom)) continue;
      const canon = canonicalDedupeUrl(rawUrl, { stripHash, stripQuery });
      if (!canon) continue;
      if (!groups.has(canon)) groups.set(canon, []);
      groups.get(canon).push(t);
    }

    const keptTabIds = [];
    const closedTabIds = [];
    const planned = [];
    let skippedCount = 0;
    let duplicateGroups = 0;

    for (const [canonUrl, list] of groups.entries()) {
      if (list.length < 2) continue;
      duplicateGroups += 1;
      const sorted = [...list].sort((a, b) => {
        const scoreDiff = tabKeepScore(b, controlledTabs) - tabKeepScore(a, controlledTabs);
        if (scoreDiff !== 0) return scoreDiff;
        return Number(b.id || 0) - Number(a.id || 0);
      });
      const keeper = sorted[0];
      keptTabIds.push(keeper.id);

      for (const dup of sorted.slice(1)) {
        if (preservePinned && dup.pinned) {
          skippedCount += 1;
          continue;
        }
        if (preserveActive && dup.active) {
          skippedCount += 1;
          continue;
        }
        if (preserveControlled && controlledTabs[String(dup.id)]) {
          skippedCount += 1;
          continue;
        }
        const dupIsReal = isRealTab(dup);
        if (dupIsReal && remainingRealCount <= 1) {
          skippedCount += 1;
          continue;
        }
        planned.push({
          tabId: dup.id,
          windowId: dup.windowId,
          keptTabId: keeper.id,
          canonicalUrl: canonUrl,
          url: dup.url || "",
          title: dup.title || "",
        });
        if (!dryRun) {
          await disarmBeforeUnloadForClose(dup.id);
          await releaseTabControl(dup.id);
          await ext.tabs.remove(dup.id);
        }
        if (dupIsReal) remainingRealCount -= 1;
        closedTabIds.push(dup.id);
      }
    }

    if (!dryRun && closedTabIds.length > 0) {
      await appendActivity({
        mcpId,
        action: "tabs.deduplicate",
        detail: `Closed ${closedTabIds.length} duplicate tab${closedTabIds.length === 1 ? "" : "s"} across ${duplicateGroups} group(s)`,
      });
    }

    return {
      dry_run: dryRun,
      duplicate_groups: duplicateGroups,
      closed_count: dryRun ? 0 : closedTabIds.length,
      would_close_count: planned.length,
      skipped_count: skippedCount,
      closed_tab_ids: dryRun ? [] : closedTabIds,
      kept_tab_ids: keptTabIds,
      planned,
    };
  }

  if (action === "tabs.ensure") {
    const url = String(params.url || "").trim();
    if (!url || url.toLowerCase() === "about:blank") {
      throw new Error("tabs.ensure requires a real target URL (never about:blank).");
    }
    await assertUrlAllowed(url, blockedDomains, mcpId, "tabs.ensure");
    const matchPrefixes = Array.isArray(params.match_prefixes)
      ? params.match_prefixes.map((p) => String(p).toLowerCase())
      : [url.split("#")[0].split("?")[0].toLowerCase()];
    const activate = Boolean(params.activate);
    const focusWindow = Boolean(params.focus_window);
    const navigateIfDifferent = Boolean(params.navigate_if_different);
    const forceNew = Boolean(params.force_new);
    const excludeSet = new Set(
      (Array.isArray(params.exclude_tab_ids) ? params.exclude_tab_ids : [])
        .map((x) => Number(x))
        .filter((n) => Number.isInteger(n) && n > 0)
    );

    let targetTab = null;
    if (!forceNew) {
      const allTabs = await ext.tabs.query({});
      const candidates = allTabs
        .filter((t) => {
          if (!t?.id || excludeSet.has(Number(t.id))) return false;
          if (isUrlBlocked(t.url, blockedDomains).blocked) return false;
          const tu = String(t.url || "").toLowerCase();
          return matchPrefixes.some((mp) => mp && tu.startsWith(mp));
        })
        .sort((a, b) => {
          const aComp = a.status === "complete" ? 1 : 0;
          const bComp = b.status === "complete" ? 1 : 0;
          if (bComp !== aComp) return bComp - aComp;
          const aAct = a.active ? 1 : 0;
          const bAct = b.active ? 1 : 0;
          if (bAct !== aAct) return bAct - aAct;
          return Number(b.id || 0) - Number(a.id || 0);
        });

      for (const cand of candidates) {
        // Never reuse a tab wedged in "loading" or blocked by a beforeunload/modal dialog.
        if (cand.status !== "complete") continue;
        if (await isTabResponsive(cand.id, 2500)) {
          targetTab = cand;
          break;
        }
      }
    }
    let openedNew = false;

    if (targetTab) {
      if (focusWindow) {
        try {
          await ext.windows.update(targetTab.windowId, { focused: true });
        } catch (_) {}
      }
      if (activate) {
        targetTab = await ext.tabs.update(targetTab.id, { active: true });
      }
      if (navigateIfDifferent && String(targetTab.url || "") !== url) {
        targetTab = await navigateAndWait(targetTab.id, url, Number(params.timeout_ms || 35000));
      } else if (targetTab.status !== "complete") {
        targetTab = await waitForTabComplete(targetTab.id, Number(params.timeout_ms || 25000));
      }
    } else {
      const createOpts = { url, active: activate };
      if (params.new_window) {
        const win = await ext.windows.create({ url, focused: focusWindow });
        targetTab = win?.tabs?.[0];
      } else {
        targetTab = await ext.tabs.create(createOpts);
      }
      openedNew = true;
      if (targetTab?.id) {
        targetTab = await waitForTabComplete(targetTab.id, Number(params.timeout_ms || 35000));
      }
    }

    if (params.indicator && targetTab?.id) {
      await applyTabIndicator(targetTab.id, {
        ...params.indicator,
        mcp_id: mcpId,
        opened_by_bridge: openedNew,
      });
    }
    await appendActivity({
      mcpId,
      action: "tabs.ensure",
      detail: `${openedNew ? "Opened" : "Reused"} ${safeHostOf(url)}`,
    });
    return { tab: serializeTab(targetTab), opened_new: openedNew };
  }

  if (action === "tabs.navigate") {
    const tabId = requireTabId(params.tabId);
    const url = String(params.url || "").trim();
    if (!url || url.toLowerCase() === "about:blank") {
      throw new Error("tabs.navigate requires a real URL.");
    }
    await assertTabAllowed(tabId, blockedDomains, mcpId, "tabs.navigate");
    await assertUrlAllowed(url, blockedDomains, mcpId, "tabs.navigate");
    const tab = await navigateAndWait(tabId, url, Number(params.timeout_ms || 35000));
    await rehydrateControlledTab(tabId, tab);
    return { tab: serializeTab(tab) };
  }

  if (action === "tabs.activate") {
    const tabId = requireTabId(params.tabId);
    const tab = await assertTabAllowed(tabId, blockedDomains, mcpId, "tabs.activate");
    if (Boolean(params.focus_window) && tab?.windowId) {
      try {
        await ext.windows.update(tab.windowId, { focused: true });
      } catch (_) {}
    }
    const updated = await ext.tabs.update(tabId, { active: true });
    return { tab: serializeTab(updated) };
  }

  if (action === "tabs.close") {
    const tabId = requireTabId(params.tabId);
    await assertTabAllowed(tabId, blockedDomains, mcpId, "tabs.close");
    await disarmBeforeUnloadForClose(tabId);
    await releaseTabControl(tabId);
    const tab = await ext.tabs.get(tabId).catch(() => null);
    if (!tab) return { closed: false, reason: "already_closed" };

    // Never close the user's last remaining real tab across the entire browser profile,
    // while allowing single-tab secondary/popup windows to close cleanly without leaving
    // behind zombie roshi.servers.local windows.
    const allProfileTabs = await getProfileTabs(["normal", "popup"]);
    const otherRealTabs = allProfileTabs.filter((t) => t.id !== tabId && isRealTab(t));
    if (otherRealTabs.length > 0) {
      await ext.tabs.remove(tabId);
      return { closed: true, tabId, windowId: tab.windowId };
    }
    await ext.tabs.update(tabId, { url: `${nativeState.serverManagerUrl || SERVER_MANAGER_ORIGIN}/` });
    return { closed: false, navigated_safe: true, tabId, windowId: tab.windowId };
  }

  if (action === "indicator.set") {
    const tabId = requireTabId(params.tabId);
    await assertTabAllowed(tabId, blockedDomains, mcpId, "indicator.set");
    const res = await applyTabIndicator(tabId, { ...params, mcp_id: mcpId });
    return res;
  }

  if (action === "indicator.clear") {
    const tabId = requireTabId(params.tabId);
    const res = await releaseTabControl(tabId, { keepDebugger: Boolean(params.keep_debugger) });
    return res;
  }

  if (action === "scripting.action") {
    const tabId = requireTabId(params.tabId);
    const tab = await assertTabAllowed(tabId, blockedDomains, mcpId, "scripting.action");
    if (isInspectOrRestrictedUrl(tab?.url)) {
      throw new Error(`Cannot inject scripting action on restricted browser page: ${tab?.url || ""}`);
    }
    const req = {
      action: String(params.action || ""),
      args: params.args && typeof params.args === "object" ? params.args : {},
    };
    const results = await ext.scripting.executeScript({
      target: { tabId },
      world: params.world === "ISOLATED" ? "ISOLATED" : "MAIN",
      func: runBundledPageAction,
      args: [req],
    });
    return { result: results?.[0]?.result ?? null };
  }

  if (action === "cdp.attach") {
    const tabId = requireTabId(params.tabId);
    await ensureDebuggerAttached(tabId);
    return { attached: true, tabId };
  }

  if (action === "cdp.detach") {
    const tabId = requireTabId(params.tabId);
    await detachDebugger(tabId);
    return { detached: true, tabId };
  }

  if (action === "cdp.command") {
    const tabId = requireTabId(params.tabId);
    const method = String(params.method || "").trim();
    if (!method) throw new Error("cdp.command requires 'method'.");
    await ensureDebuggerAttached(tabId);
    const res = await ext.debugger.sendCommand({ tabId }, method, params.params || {});
    await appendActivity({
      mcpId,
      action: `cdp:${method}`,
      detail: `tab ${tabId}`,
    });
    return { result: res ?? {} };
  }

  if (action === "cdp.evaluate") {
    const tabId = requireTabId(params.tabId);
    const expression = String(params.expression || "");
    if (!expression) throw new Error("cdp.evaluate requires 'expression'.");
    await ensureDebuggerAttached(tabId);
    const evalRes = await ext.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression,
      awaitPromise: params.awaitPromise !== false,
      returnByValue: true,
    });
    if (evalRes?.exceptionDetails) {
      const desc =
        evalRes.exceptionDetails.exception?.description ||
        evalRes.exceptionDetails.text ||
        "CDP Runtime.evaluate error";
      throw new Error(desc);
    }
    return { value: evalRes?.result?.value ?? null };
  }

  if (action === "cdp.set_file_input_files") {
    const tabId = requireTabId(params.tabId);
    const selector = String(params.selector || 'input[type="file"]');
    const files = Array.isArray(params.files) ? params.files.map(String) : [];
    if (!files.length) throw new Error("cdp.set_file_input_files requires non-empty 'files' array.");
    await ensureDebuggerAttached(tabId);
    const doc = await ext.debugger.sendCommand({ tabId }, "DOM.getDocument", { depth: 1 });
    const q = await ext.debugger.sendCommand({ tabId }, "DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector,
    });
    if (!q?.nodeId) {
      throw new Error(`No file input matched selector: ${selector}`);
    }
    await ext.debugger.sendCommand({ tabId }, "DOM.setFileInputFiles", {
      nodeId: q.nodeId,
      files,
    });
    await appendActivity({
      mcpId,
      action: "cdp.set_file_input_files",
      detail: `${files.length} file(s) on tab ${tabId}`,
    });
    return { ok: true, count: files.length };
  }

  if (action === "cdp.screenshot") {
    const tabId = requireTabId(params.tabId);
    await ensureDebuggerAttached(tabId);
    const shot = await ext.debugger.sendCommand({ tabId }, "Page.captureScreenshot", {
      format: params.format === "jpeg" ? "jpeg" : "png",
    });
    return { data_b64: shot?.data || "", format: params.format === "jpeg" ? "jpeg" : "png" };
  }

  if (action === "permissions.check") {
    const origins = Array.isArray(params.origins) ? params.origins.map(String) : [];
    const granted = origins.length
      ? await ext.permissions.contains({ origins })
      : true;
    const allPerms = await ext.permissions.getAll();
    return { granted, requested_origins: origins, all_origins: allPerms?.origins || [] };
  }

  throw new Error(`Unsupported TWiN's Bridge action: ${action}`);
}

// ---------------------------------------------------------------------------
// Tab / Indicator / Debugger helpers
// ---------------------------------------------------------------------------

async function assertUrlAllowed(url, blockedDomains, mcpId = "twin-roshi-mcp", action = "") {
  const chk = isUrlBlocked(url, blockedDomains);
  if (chk.blocked) {
    await appendActivity({
      mcpId,
      action: action || "domain_block",
      detail: `Blocked by Domain Blocklist (${chk.matchedRule || safeHostOf(url)})`,
      ok: false,
    });
    const err = new Error(
      `Blocked by TWiN's Bridge Domain Blocklist (${chk.matchedRule || safeHostOf(url)}): ${safeHostOf(url)}`
    );
    err.code = "DOMAIN_BLOCKED";
    throw err;
  }
}

async function assertTabAllowed(tabId, blockedDomains, mcpId = "twin-roshi-mcp", action = "") {
  const tab = await ext.tabs.get(tabId);
  if (tab?.url) {
    await assertUrlAllowed(tab.url, blockedDomains, mcpId, action);
  }
  return tab;
}

async function releaseBlockedControlledTabs(blockedDomains) {
  if (!blockedDomains?.length) return 0;
  const { controlledTabs, debuggerTabs } = await getSessionState();
  const tabIds = new Set([
    ...Object.keys(controlledTabs).map(Number),
    ...Object.keys(debuggerTabs).map(Number),
  ]);
  let released = 0;
  for (const tid of tabIds) {
    if (!Number.isInteger(tid) || tid <= 0) continue;
    const tab = await ext.tabs.get(tid).catch(() => null);
    if (tab?.url && isUrlBlocked(tab.url, blockedDomains).blocked) {
      await releaseTabControl(tid, { keepDebugger: false });
      released += 1;
    }
  }
  return released;
}

function requireTabId(val) {
  const id = Number(val);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`Valid numeric tabId required (got ${val}).`);
  }
  return id;
}

function requireWindowId(val) {
  const id = Number(val);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`Valid numeric windowId required (got ${val}).`);
  }
  return id;
}

function isRealTab(tab) {
  return Boolean(tab?.id) && String(tab.url || "") !== "about:blank";
}

function isZombieWindowTab(tab) {
  const u = String(tab?.url || "").trim().toLowerCase();
  if (!u || u === "about:blank") return true;
  if (
    u === "chrome://newtab/" ||
    u === "chrome://new-tab-page/" ||
    u === "edge://newtab/" ||
    u === "about:newtab"
  ) {
    return true;
  }
  try {
    const parsed = new URL(u);
    const host = (parsed.hostname || "").toLowerCase();
    const safeOrigin = String(nativeState.serverManagerUrl || SERVER_MANAGER_ORIGIN || "")
      .trim()
      .toLowerCase();
    let safeHost = "";
    try {
      safeHost = (new URL(safeOrigin).hostname || "").toLowerCase();
    } catch (_) {}
    if (
      host === "roshi.servers.local" ||
      host === "roshi.servers.localhost" ||
      (safeHost && host === safeHost)
    ) {
      const path = parsed.pathname || "/";
      return (path === "/" || path === "") && !parsed.search;
    }
  } catch (_) {}
  return false;
}

function canonicalDedupeUrl(rawUrl, { stripHash = true, stripQuery = false } = {}) {
  const text = String(rawUrl || "").trim();
  if (!text) return "";
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    parsed.hostname = parsed.hostname.toLowerCase();
    if (stripHash) parsed.hash = "";
    if (stripQuery) parsed.search = "";
    if ((parsed.protocol === "https:" && parsed.port === "443") || (parsed.protocol === "http:" && parsed.port === "80")) {
      parsed.port = "";
    }
    return parsed.toString();
  } catch (_) {
    return "";
  }
}

function tabKeepScore(tab, controlledTabs = {}) {
  let score = 0;
  if (tab?.pinned) score += 1000;
  if (controlledTabs && controlledTabs[String(tab?.id)]) score += 500;
  if (tab?.active) score += 200;
  if (tab?.status === "complete") score += 50;
  return score;
}

async function getProfileWindows(windowTypes = ["normal", "popup"]) {
  const validTypes = (Array.isArray(windowTypes) ? windowTypes : ["normal", "popup"]).filter(Boolean);
  if (ext.windows?.getAll) {
    try {
      return await ext.windows.getAll({
        populate: true,
        ...(validTypes.length ? { windowTypes: validTypes } : {}),
      });
    } catch (_) {
      const wins = await ext.windows.getAll({ populate: true }).catch(() => []);
      if (!validTypes.length) return wins;
      return wins.filter((w) => !w.type || validTypes.includes(w.type));
    }
  }
  const allTabs = await ext.tabs.query({});
  const byWin = new Map();
  for (const t of allTabs) {
    const wid = t.windowId ?? 1;
    if (!byWin.has(wid)) {
      byWin.set(wid, { id: wid, focused: false, state: "normal", type: "normal", tabs: [] });
    }
    byWin.get(wid).tabs.push(t);
  }
  return Array.from(byWin.values());
}

async function getProfileTabs(windowTypes = ["normal", "popup"]) {
  const windows = await getProfileWindows(windowTypes);
  const out = [];
  for (const w of windows) {
    for (const t of Array.isArray(w?.tabs) ? w.tabs : []) {
      out.push(t);
    }
  }
  return out;
}

async function getWindowById(windowId) {
  if (ext.windows?.get) {
    const win = await ext.windows.get(windowId, { populate: true }).catch(() => null);
    if (win) return win;
  }
  const wins = await getProfileWindows(["normal", "popup", "app", "panel", "devtools"]);
  return wins.find((w) => Number(w?.id) === Number(windowId)) || null;
}

async function removeWindowSafely(windowId, fallbackTabs = []) {
  if (ext.windows?.remove) {
    await ext.windows.remove(windowId);
    return;
  }
  const ids = (Array.isArray(fallbackTabs) ? fallbackTabs : []).map((t) => t?.id).filter(Boolean);
  if (ids.length) {
    await ext.tabs.remove(ids);
  }
}

function serializeTab(tab, extra = null) {
  if (!tab) return null;
  return {
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url || "",
    title: tab.title || "",
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned),
    index: Number.isInteger(tab.index) ? tab.index : 0,
    incognito: Boolean(tab.incognito),
    status: tab.status || "",
    ...(extra && typeof extra === "object" ? extra : {}),
  };
}

function safeHostOf(url) {
  try {
    return new URL(url).hostname || url;
  } catch (_) {
    return String(url || "").slice(0, 60);
  }
}

async function isTabResponsive(tabId, timeoutMs = 2500) {
  try {
    const tab = await ext.tabs.get(tabId).catch(() => null);
    if (!tab || isInspectOrRestrictedUrl(tab.url)) return false;
    const probe = ext.scripting
      .executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: () => ({ ok: true, href: location.href, readyState: document.readyState }),
      })
      .then((res) => Boolean(res?.[0]?.result?.ok))
      .catch(() => false);
    const timer = new Promise((resolve) => setTimeout(() => resolve(false), Math.max(500, timeoutMs)));
    return await Promise.race([probe, timer]);
  } catch (_) {
    return false;
  }
}

async function waitForTabComplete(tabId, timeoutMs = 30000) {
  const current = await ext.tabs.get(tabId);
  if (current?.status === "complete") return current;
  return await new Promise((resolve) => {
    let settled = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      ext.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      const latest = await ext.tabs.get(tabId).catch(() => current);
      resolve(latest || current);
    };
    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === "complete") {
        void finish();
      }
    };
    ext.tabs.onUpdated.addListener(onUpdated);
    const timer = setTimeout(() => {
      void finish();
    }, Math.max(1000, timeoutMs));
  });
}

async function navigateAndWait(tabId, url, timeoutMs = 35000) {
  await ext.tabs.update(tabId, { url });
  return await waitForTabComplete(tabId, timeoutMs);
}

async function applyTabIndicator(tabId, cfg) {
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (!tab) return { ok: false, error: "Tab does not exist." };
  if (isInspectOrRestrictedUrl(tab.url)) {
    return { ok: false, restricted: true };
  }

  const meta = resolveMcpMeta(cfg.mcp_id || cfg.service_id);
  const logoDataUri = cfg.faviconDataUri || (await getLogoDataUri());
  const mode = cfg.mode === "watching" ? "watching" : "active";
  const indicatorPayload = {
    serviceName: String(cfg.serviceName || meta.label),
    statusText: String(cfg.statusText || (mode === "watching" ? "Connected · Ready" : "Agent Active")),
    mode,
    accent: String(cfg.accent || meta.accent),
    secondary: String(cfg.secondary || meta.secondary),
    themeColor: String(cfg.themeColor || meta.themeColor),
    themeWatching: String(cfg.themeWatching || "#0c1b2e"),
    titlePrefix: String(cfg.titlePrefix ?? "[Roshi] "),
    logoDataUri,
  };

  try {
    await ext.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: injectAgentIndicator,
      args: [indicatorPayload],
    });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }

  const storedIndicatorConfig = {
    ...indicatorPayload,
    logoDataUri: cfg.faviconDataUri ? logoDataUri : "",
  };

  await setControlledTab(tabId, {
    tabId,
    url: tab.url || "",
    title: tab.title || "",
    mcpId: meta.id,
    serviceName: indicatorPayload.serviceName,
    statusText: indicatorPayload.statusText,
    mode,
    openedByBridge: Boolean(cfg.opened_by_bridge),
    updatedAt: Date.now(),
    indicatorConfig: storedIndicatorConfig,
  });
  void pushStateUpdate();
  return { ok: true, tabId, mode };
}

async function rehydrateControlledTab(tabId, tab) {
  const { controlledTabs } = await getSessionState();
  const entry = controlledTabs[String(tabId)];
  if (!entry || !entry.indicatorConfig) return;
  const cfg = await getLocalConfig();
  if (cfg.paused) return;
  if (isInspectOrRestrictedUrl(tab?.url)) return;
  if (isUrlBlocked(tab?.url, cfg.blockedDomains).blocked) {
    await releaseTabControl(tabId, { keepDebugger: false });
    return;
  }

  try {
    const hydratedIndicator = {
      ...entry.indicatorConfig,
      logoDataUri: entry.indicatorConfig.logoDataUri || (await getLogoDataUri()),
    };
    await ext.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: injectAgentIndicator,
      args: [hydratedIndicator],
    });
    entry.url = tab?.url || entry.url;
    entry.title = tab?.title || entry.title;
    entry.updatedAt = Date.now();
    await setControlledTab(tabId, entry);
  } catch (_) {}
}

async function disarmBeforeUnloadForClose(tabId, timeoutMs = 1200) {
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (!tab || isInspectOrRestrictedUrl(tab.url)) return;
  const raceTimeout = (promise) =>
    Promise.race([
      Promise.resolve(promise).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, Math.max(200, timeoutMs))),
    ]);

  await raceTimeout(
    ext.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        try {
          window.onbeforeunload = null;
          Object.defineProperty(window, "onbeforeunload", {
            configurable: true,
            get() {
              return null;
            },
            set() {},
          });
        } catch (_) {}
      },
    })
  );

  if (!hasDebuggerApi) return;
  const { debuggerTabs } = await getSessionState();
  if (!debuggerTabs[String(tabId)]) return;
  await raceTimeout(
    ext.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression: `(() => {
        try {
          if (typeof getEventListeners === 'function') {
            for (const target of [window, document]) {
              const map = getEventListeners(target) || {};
              for (const l of (map.beforeunload || [])) {
                try { target.removeEventListener('beforeunload', l.listener, l.useCapture); } catch (_) {}
              }
            }
          }
        } catch (_) {}
        return true;
      })()`,
      includeCommandLineAPI: true,
      returnByValue: true,
    })
  );
}

async function releaseTabControl(tabId, { keepDebugger = false } = {}) {
  const tab = await ext.tabs.get(tabId).catch(() => null);
  if (tab && !isInspectOrRestrictedUrl(tab.url)) {
    try {
      await ext.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: clearAgentIndicator,
      });
    } catch (_) {}
  }
  await setControlledTab(tabId, null);
  if (!keepDebugger) {
    await detachDebugger(tabId);
  }
  void pushStateUpdate();
  return { ok: true, released: true, tabId };
}

async function ensureDebuggerAttached(tabId) {
  if (!hasDebuggerApi) {
    throw new Error("chrome.debugger API is unavailable in this browser.");
  }
  const cfg = await getLocalConfig();
  await assertTabAllowed(tabId, cfg.blockedDomains, "twin-roshi-mcp", "cdp.attach");
  const { debuggerTabs } = await getSessionState();
  if (debuggerTabs[String(tabId)]) return;

  if (debuggerAttachLocks.has(tabId)) {
    return await debuggerAttachLocks.get(tabId);
  }

  const p = (async () => {
    const tab = await ext.tabs.get(tabId);
    if (isInspectOrRestrictedUrl(tab?.url)) {
      throw new Error(`Refusing to attach debugger to restricted browser URL: ${tab?.url || ""}`);
    }
    try {
      await ext.debugger.attach({ tabId }, "1.3");
    } catch (err) {
      const msg = String(err?.message || err);
      if (!msg.toLowerCase().includes("already attached")) {
        throw err;
      }
    }
    await setDebuggerTabAttached(tabId, true);
  })();

  debuggerAttachLocks.set(tabId, p);
  try {
    await p;
  } finally {
    debuggerAttachLocks.delete(tabId);
  }
}

async function detachDebugger(tabId) {
  if (!hasDebuggerApi) return;
  const { debuggerTabs } = await getSessionState();
  if (!debuggerTabs[String(tabId)]) return;
  try {
    await ext.debugger.detach({ tabId });
  } catch (_) {}
  await setDebuggerTabAttached(tabId, false);
}

async function handleTabRemoved(tabId) {
  await setControlledTab(tabId, null);
  await setDebuggerTabAttached(tabId, false);
  void pushStateUpdate();
}

async function handleDebuggerDetached(tabId, reason) {
  await setDebuggerTabAttached(tabId, false);
  if (reason === "canceled_by_user") {
    await releaseTabControl(tabId, { keepDebugger: true });
    await appendActivity({
      mcpId: "twin-roshi-mcp",
      action: "user_detached_debugger",
      detail: `Tab ${tabId} released by user`,
    });
  }
}

async function releaseAllTabsAndDebuggers() {
  const { controlledTabs, debuggerTabs } = await getSessionState();
  const tabIds = new Set([
    ...Object.keys(controlledTabs).map(Number),
    ...Object.keys(debuggerTabs).map(Number),
  ]);
  for (const tid of tabIds) {
    if (Number.isInteger(tid) && tid > 0) {
      await releaseTabControl(tid, { keepDebugger: false });
    }
  }
}

// ---------------------------------------------------------------------------
// Popup / Options UI message handler
// ---------------------------------------------------------------------------

async function handleUiMessage(message) {
  const type = String(message.type || "");

  if (type === "UI_GET_STATE") {
    await ensureNativeConnection("popup");
    const cfg = await getLocalConfig();
    const { controlledTabs, debuggerTabs } = await getSessionState();
    const perms = await ext.permissions.getAll();
    const [activeTab] = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    const activeTabHost =
      activeTab?.url && !isInspectOrRestrictedUrl(activeTab.url) ? normalizeBlocklistEntry(safeHostOf(activeTab.url)) : "";
    const activeTabBlockInfo = activeTabHost
      ? isDomainBlocked(activeTabHost, cfg.blockedDomains)
      : { blocked: false, matchedRule: "" };
    return {
      extensionId: ext.runtime.id,
      version: ext.runtime.getManifest().version,
      browser: cfg.detectedBrowser || nativeState.detectedBrowser || detectBrowserHint(),
      browserName: browserDisplayName(cfg.detectedBrowser || nativeState.detectedBrowser || detectBrowserHint()),
      nativeConnected: nativeState.connected,
      nativeError: nativeState.lastError,
      lastConnectedAt: nativeState.lastConnectedAt,
      serverManagerUrl: nativeState.serverManagerUrl,
      capabilities: getExtensionCapabilities(),
      paused: Boolean(cfg.paused),
      profileDirectory: cfg.profileDirectory || "",
      profileDisplayName: cfg.profileDisplayName || "",
      profileEmail: cfg.profileEmail || "",
      discoveredProfiles: nativeState.discoveredProfiles.length
        ? nativeState.discoveredProfiles
        : cfg.discoveredProfiles || [],
      controlledTabs: Object.values(controlledTabs),
      debuggerTabCount: Object.keys(debuggerTabs).length,
      activityLog: cfg.activityLog || [],
      grantedOrigins: perms?.origins || [],
      builtinOrigins: BUILTIN_HOST_ORIGINS,
      blockedDomains: cfg.blockedDomains || [],
      activeTabHost,
      activeTabBlocked: Boolean(activeTabBlockInfo.blocked),
      activeTabBlockRule: activeTabBlockInfo.matchedRule || "",
    };
  }

  if (type === "UI_BLOCKLIST_ADD") {
    const cfg = await getLocalConfig();
    const rawItems = Array.isArray(message.domains)
      ? message.domains
      : String(message.domains || message.domain || "").split(/[\s,;]+/);
    const additions = normalizeBlocklist(rawItems);
    if (!additions.length) {
      throw new Error("Enter at least one valid domain or wildcard pattern (for example: example.com or *.bank.com).");
    }
    const next = normalizeBlocklist([...(cfg.blockedDomains || []), ...additions]);
    await ext.storage.local.set({ blockedDomains: next });
    const released = await releaseBlockedControlledTabs(next);
    await appendActivity({
      mcpId: "twin-roshi-mcp",
      action: "blocklist.add",
      detail: `Blocked ${additions.join(", ")}${released ? ` (released ${released} tab)` : ""}`,
    });
    await pushStateUpdate();
    return { blockedDomains: next, added: additions, released };
  }

  if (type === "UI_BLOCKLIST_REMOVE") {
    const cfg = await getLocalConfig();
    const target = normalizeBlocklistEntry(message.domain || "");
    const next = (cfg.blockedDomains || []).filter((d) => d !== target);
    await ext.storage.local.set({ blockedDomains: next });
    await appendActivity({
      mcpId: "twin-roshi-mcp",
      action: "blocklist.remove",
      detail: `Unblocked ${target}`,
    });
    await pushStateUpdate();
    return { blockedDomains: next, removed: target };
  }

  if (type === "UI_BLOCKLIST_CLEAR") {
    await ext.storage.local.set({ blockedDomains: [] });
    await appendActivity({
      mcpId: "twin-roshi-mcp",
      action: "blocklist.clear",
      detail: "Cleared Domain Blocklist",
    });
    await pushStateUpdate();
    return { blockedDomains: [] };
  }

  if (type === "UI_TOGGLE_ACTIVE_SITE_BLOCK") {
    const cfg = await getLocalConfig();
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (!tab?.url || isInspectOrRestrictedUrl(tab.url)) {
      throw new Error("Open a standard webpage tab to block or unblock its domain.");
    }
    const host = normalizeBlocklistEntry(safeHostOf(tab.url));
    if (!host) {
      throw new Error("Could not determine the active tab's hostname.");
    }
    const cur = isDomainBlocked(host, cfg.blockedDomains);
    let next;
    let blocked;
    if (cur.blocked) {
      next = (cfg.blockedDomains || []).filter((d) => d !== cur.matchedRule && d !== host);
      blocked = false;
    } else {
      next = normalizeBlocklist([...(cfg.blockedDomains || []), host]);
      blocked = true;
    }
    await ext.storage.local.set({ blockedDomains: next });
    if (blocked) {
      await releaseBlockedControlledTabs(next);
    }
    await appendActivity({
      mcpId: "twin-roshi-mcp",
      action: blocked ? "blocklist.add" : "blocklist.remove",
      detail: `${blocked ? "Blocked" : "Unblocked"} ${host}`,
    });
    await pushStateUpdate();
    return { host, blocked, blockedDomains: next };
  }

  if (type === "UI_SET_PAUSED") {
    const paused = Boolean(message.paused);
    await ext.storage.local.set({ paused });
    if (paused) {
      await releaseAllTabsAndDebuggers();
    }
    await appendActivity({
      mcpId: "twin-roshi-mcp",
      action: paused ? "bridge_paused" : "bridge_resumed",
      detail: paused ? "User paused all agent tab control" : "User resumed agent control",
    });
    await refreshActionBadge();
    await pushStateUpdate();
    return { paused };
  }

  if (type === "UI_SET_PROFILE") {
    const profileDirectory = String(message.profileDirectory || "").trim();
    const profileDisplayName = String(message.profileDisplayName || profileDirectory).trim();
    const profileEmail = String(message.profileEmail || "").trim();
    await ext.storage.local.set({
      profileDirectory,
      profileDisplayName,
      profileEmail,
    });
    await refreshActionBadge();
    await pushStateUpdate();
    return { profileDirectory, profileDisplayName, profileEmail };
  }

  if (type === "UI_RELEASE_TAB") {
    const tabId = requireTabId(message.tabId);
    return await releaseTabControl(tabId);
  }

  if (type === "UI_RELEASE_ALL") {
    await releaseAllTabsAndDebuggers();
    return { released: true };
  }

  if (type === "UI_RECONNECT") {
    if (nativePort) {
      try {
        nativePort.disconnect();
      } catch (_) {}
      nativePort = null;
      nativeState.connected = false;
    }
    const ok = await ensureNativeConnection("manual_reconnect");
    return { connected: ok, nativeError: nativeState.lastError };
  }

  if (type === "UI_PAIR_ORIGIN") {
    // Attempt safe loopback origin registration with Roshi Server Manager
    const cfg = await getLocalConfig();
    const res = await fetch(`${SERVER_MANAGER_ORIGIN}/api/v1/twin-bridge/register-origin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        extension_id: ext.runtime.id,
        browser: cfg.detectedBrowser || detectBrowserHint(),
        version: ext.runtime.getManifest().version,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.error || `Server Manager returned HTTP ${res.status}`);
    }
    if (nativePort) {
      try {
        nativePort.disconnect();
      } catch (_) {}
      nativePort = null;
    }
    const connected = await ensureNativeConnection("paired");
    return { paired: true, connected, registration: body };
  }

  if (type === "UI_CLEAR_ACTIVITY") {
    await ext.storage.local.set({ activityLog: [] });
    return { cleared: true };
  }

  if (type === "UI_TEST_INDICATOR") {
    const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || isInspectOrRestrictedUrl(tab.url)) {
      throw new Error("Switch to a standard https:// webpage tab first to preview the tab indicator.");
    }
    const { controlledTabs } = await getSessionState();
    if (controlledTabs[String(tab.id)]) {
      await releaseTabControl(tab.id);
      return { active: false };
    }
    await applyTabIndicator(tab.id, {
      mcp_id: "twin-roshi-mcp",
      serviceName: "TWiN's Bridge",
      statusText: "Visual Indicator Preview",
      mode: "active",
    });
    return { active: true, tabId: tab.id };
  }

  throw new Error(`Unknown UI message type: ${type}`);
}
