import { ext } from "../shared/compat.js";
import { KNOWN_ROSHI_MCPS } from "../shared/domain-policy.js";

const elStatusPill = document.getElementById("status-pill");
const elStatusText = document.getElementById("status-text");
const elPauseToggle = document.getElementById("pause-toggle");
const elPauseHint = document.getElementById("pause-hint");
const elProfileSelect = document.getElementById("profile-select");
const elBrowserBadge = document.getElementById("browser-badge");
const elSetupCard = document.getElementById("setup-card");
const elSetupMsg = document.getElementById("setup-message");
const elExtIdCode = document.getElementById("ext-id-code");
const elCopyIdBtn = document.getElementById("copy-id-btn");
const elPairBtn = document.getElementById("pair-btn");
const elReconnectBtn = document.getElementById("reconnect-btn");
const elControlledList = document.getElementById("controlled-tabs-list");
const elNoTabsEmpty = document.getElementById("no-tabs-empty");
const elReleaseAllBtn = document.getElementById("release-all-btn");
const elMcpGrid = document.getElementById("mcp-grid");
const elCapabilityChip = document.getElementById("capability-chip");
const elActivityList = document.getElementById("activity-list");
const elNoActivityEmpty = document.getElementById("no-activity-empty");
const elClearActivityBtn = document.getElementById("clear-activity-btn");
const elPreviewBtn = document.getElementById("preview-indicator-btn");
const elOptionsBtn = document.getElementById("open-options-btn");
const elBlocklistCount = document.getElementById("blocklist-count-text");
const elToggleSiteBlockBtn = document.getElementById("toggle-site-block-btn");
const elLiveAnnouncer = document.getElementById("live-announcer");

function announce(text) {
  if (elLiveAnnouncer) elLiveAnnouncer.textContent = text;
}

function formatTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch (_) {
    return "";
  }
}

async function sendUi(type, payload = {}) {
  return await ext.runtime.sendMessage({ type, ...payload });
}

function renderProfiles(state) {
  const profiles = Array.isArray(state.discoveredProfiles) ? state.discoveredProfiles : [];
  while (elProfileSelect.firstChild) {
    elProfileSelect.removeChild(elProfileSelect.firstChild);
  }
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = profiles.length ? "Auto-detect active profile" : "Active browser profile (auto)";
  elProfileSelect.appendChild(autoOpt);

  for (const p of profiles) {
    const opt = document.createElement("option");
    opt.value = p.profile_directory || "";
    const labelParts = [p.display_name || p.profile_directory];
    if (p.email) labelParts.push(`(${p.email})`);
    opt.textContent = labelParts.join(" ");
    opt.dataset.displayName = p.display_name || p.profile_directory || "";
    opt.dataset.email = p.email || "";
    elProfileSelect.appendChild(opt);
  }

  if (state.profileDirectory) {
    const hasExisting = Array.from(elProfileSelect.options).some((o) => o.value === state.profileDirectory);
    if (!hasExisting) {
      const customOpt = document.createElement("option");
      customOpt.value = state.profileDirectory;
      customOpt.textContent = state.profileDisplayName || state.profileDirectory;
      elProfileSelect.appendChild(customOpt);
    }
    elProfileSelect.value = state.profileDirectory;
  } else {
    elProfileSelect.value = "";
  }
}

function renderControlledTabs(tabs) {
  while (elControlledList.firstChild) {
    elControlledList.removeChild(elControlledList.firstChild);
  }
  const list = Array.isArray(tabs) ? tabs : [];
  elNoTabsEmpty.hidden = list.length > 0;
  elReleaseAllBtn.hidden = list.length === 0;

  for (const t of list) {
    const li = document.createElement("li");
    li.className = "tab-item";

    const meta = document.createElement("div");
    meta.className = "tab-meta";

    const titleRow = document.createElement("div");
    titleRow.className = "tab-service";
    titleRow.textContent = `${t.serviceName || "TWiN's Bridge"} · ${t.mode === "watching" ? "Watching" : "Active"}`;

    const urlRow = document.createElement("div");
    urlRow.className = "tab-url";
    urlRow.textContent = t.statusText ? `${t.statusText} — ${t.url || ""}` : t.url || "";

    meta.appendChild(titleRow);
    meta.appendChild(urlRow);

    const releaseBtn = document.createElement("button");
    releaseBtn.type = "button";
    releaseBtn.className = "btn btn-sm";
    releaseBtn.textContent = "Release";
    releaseBtn.addEventListener("click", async () => {
      await sendUi("UI_RELEASE_TAB", { tabId: t.tabId });
      announce(`Released tab ${t.tabId}`);
      await refreshState();
    });

    li.appendChild(meta);
    li.appendChild(releaseBtn);
    elControlledList.appendChild(li);
  }
}

function renderMcps(activityLog) {
  while (elMcpGrid.firstChild) {
    elMcpGrid.removeChild(elMcpGrid.firstChild);
  }
  const recentIds = new Set((activityLog || []).slice(0, 12).map((a) => String(a.mcpId || "").toLowerCase()));
  const entries = Object.values(KNOWN_ROSHI_MCPS);

  for (const m of entries) {
    const li = document.createElement("li");
    li.className = "mcp-chip";
    li.dataset.recent = recentIds.has(m.id) ? "true" : "false";

    const dot = document.createElement("span");
    dot.className = "mcp-dot";
    dot.setAttribute("aria-hidden", "true");

    const label = document.createElement("span");
    label.textContent = m.shortLabel;

    li.appendChild(dot);
    li.appendChild(label);
    elMcpGrid.appendChild(li);
  }
}

function renderActivity(activityLog) {
  while (elActivityList.firstChild) {
    elActivityList.removeChild(elActivityList.firstChild);
  }
  const items = Array.isArray(activityLog) ? activityLog.slice(0, 6) : [];
  elNoActivityEmpty.hidden = items.length > 0;

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "activity-item";

    const main = document.createElement("div");
    main.className = "activity-main";

    const title = document.createElement("div");
    title.className = "activity-title";
    title.textContent = `${item.mcpLabel || item.mcpId} · ${item.action}`;

    const detail = document.createElement("div");
    detail.className = "activity-detail";
    detail.textContent = item.detail || item.summary || "";

    main.appendChild(title);
    main.appendChild(detail);

    const timeEl = document.createElement("span");
    timeEl.className = "activity-time";
    timeEl.textContent = formatTime(item.at || item.ts);

    li.appendChild(main);
    li.appendChild(timeEl);
    elActivityList.appendChild(li);
  }
}

async function refreshState() {
  const state = await sendUi("UI_GET_STATE");
  if (!state?.ok) return;

  elBrowserBadge.textContent = state.browserName || "Chromium";
  elExtIdCode.textContent = state.extensionId || "";

  const caps = state.capabilities || {};
  elCapabilityChip.textContent = caps.debugger ? "Cookies · Tabs · CDP" : "Cookies · Tabs · Scripting";

  const activeTabs = Array.isArray(state.controlledTabs) ? state.controlledTabs : [];
  const activeCount = activeTabs.filter((t) => t.mode !== "watching").length;

  elPauseToggle.checked = Boolean(state.paused);
  if (state.paused) {
    elStatusPill.dataset.state = "paused";
    elStatusText.textContent = "Paused";
    elPauseHint.textContent = "Paused: local MCP requests are safely declined and all tab indicators are cleared.";
  } else if (!state.nativeConnected) {
    elStatusPill.dataset.state = "setup";
    elStatusText.textContent = "Setup Needed";
    elPauseHint.textContent = "Connect the Roshi Server Manager native host for instant, prompt-free local bridge operation.";
  } else if (activeCount > 0) {
    elStatusPill.dataset.state = "active";
    elStatusText.textContent = `Controlling ${activeCount} tab${activeCount > 1 ? "s" : ""}`;
    elPauseHint.textContent = "Active tools are driving visibly marked tabs inside your signed-in profile.";
  } else {
    elStatusPill.dataset.state = "connected";
    elStatusText.textContent = "Connected · Ready";
    elPauseHint.textContent = "Active tools can read requested session cookies and drive tabs clearly marked under agent control.";
  }

  elSetupCard.hidden = Boolean(state.nativeConnected);
  if (!state.nativeConnected && state.nativeError) {
    elSetupMsg.textContent = `Native Messaging status: ${state.nativeError}`;
  }

  renderProfiles(state);
  renderControlledTabs(activeTabs);
  renderMcps(state.activityLog);
  renderActivity(state.activityLog);

  const blockedCount = Array.isArray(state.blockedDomains) ? state.blockedDomains.length : 0;
  if (elBlocklistCount) {
    elBlocklistCount.textContent = blockedCount === 1 ? "1 blocked" : `${blockedCount} blocked`;
  }
  if (elToggleSiteBlockBtn) {
    const activeHost = String(state.activeTabHost || "");
    if (activeHost) {
      elToggleSiteBlockBtn.hidden = false;
      elToggleSiteBlockBtn.dataset.blocked = state.activeTabBlocked ? "true" : "false";
      elToggleSiteBlockBtn.textContent = state.activeTabBlocked
        ? `Unblock ${activeHost}`
        : `Block ${activeHost}`;
    } else {
      elToggleSiteBlockBtn.hidden = true;
    }
  }
}

elPauseToggle.addEventListener("change", async () => {
  await sendUi("UI_SET_PAUSED", { paused: elPauseToggle.checked });
  announce(elPauseToggle.checked ? "TWiN's Bridge paused" : "TWiN's Bridge resumed");
  await refreshState();
});

elProfileSelect.addEventListener("change", async () => {
  const opt = elProfileSelect.selectedOptions?.[0];
  await sendUi("UI_SET_PROFILE", {
    profileDirectory: elProfileSelect.value,
    profileDisplayName: opt?.dataset?.displayName || elProfileSelect.value,
    profileEmail: opt?.dataset?.email || "",
  });
  announce("Updated browser profile identity");
  await refreshState();
});

elCopyIdBtn.addEventListener("click", async () => {
  const idText = elExtIdCode.textContent || "";
  if (idText && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(idText);
    elCopyIdBtn.textContent = "Copied";
    setTimeout(() => {
      elCopyIdBtn.textContent = "Copy";
    }, 1500);
  }
});

elPairBtn.addEventListener("click", async () => {
  elPairBtn.disabled = true;
  elPairBtn.textContent = "Pairing…";
  try {
    const res = await sendUi("UI_PAIR_ORIGIN");
    if (!res?.ok) {
      elSetupMsg.textContent = res?.error || "Could not reach https://roshi.servers.local/. Ensure Roshi Server Manager is running.";
    } else if (!res.connected) {
      elSetupMsg.textContent = "Extension ID paired! Click Retry Host or install native host in Roshi Server Manager.";
    }
    await refreshState();
  } finally {
    elPairBtn.disabled = false;
    elPairBtn.textContent = "Pair with Server Manager";
  }
});

elReconnectBtn.addEventListener("click", async () => {
  await sendUi("UI_RECONNECT");
  await refreshState();
});

elReleaseAllBtn.addEventListener("click", async () => {
  await sendUi("UI_RELEASE_ALL");
  announce("Released all controlled tabs");
  await refreshState();
});

elClearActivityBtn.addEventListener("click", async () => {
  await sendUi("UI_CLEAR_ACTIVITY");
  await refreshState();
});

elPreviewBtn.addEventListener("click", async () => {
  const res = await sendUi("UI_TEST_INDICATOR");
  if (!res?.ok) {
    announce(res?.error || "Unable to preview indicator on this tab");
    elPauseHint.textContent = res?.error || "Open a standard https:// webpage to preview the tab indicator.";
  } else {
    await refreshState();
  }
});

elOptionsBtn.addEventListener("click", async () => {
  await ext.runtime.openOptionsPage();
});

if (elToggleSiteBlockBtn) {
  elToggleSiteBlockBtn.addEventListener("click", async () => {
    const res = await sendUi("UI_TOGGLE_ACTIVE_SITE_BLOCK");
    if (res?.ok) {
      announce(res.blocked ? `Blocked ${res.host}` : `Unblocked ${res.host}`);
    }
    await refreshState();
  });
}

document.addEventListener("DOMContentLoaded", () => {
  void refreshState();
});
