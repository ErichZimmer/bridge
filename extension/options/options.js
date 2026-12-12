import { ext } from "../shared/compat.js";

const elHealthPill = document.getElementById("health-pill");
const elHealthText = document.getElementById("health-text");
const elProfileSelect = document.getElementById("opt-profile-select");
const elBrowserName = document.getElementById("opt-browser-name");
const elExtId = document.getElementById("opt-ext-id");
const elPairBtn = document.getElementById("opt-pair-btn");
const elReconnectBtn = document.getElementById("opt-reconnect-btn");
const elBlocklistForm = document.getElementById("blocklist-form");
const elBlocklistInput = document.getElementById("blocklist-input");
const elBlocklistClearBtn = document.getElementById("blocklist-clear-btn");
const elPermStatus = document.getElementById("perm-status");
const elBlocklistList = document.getElementById("blocklist-list");
const elBlocklistEmpty = document.getElementById("blocklist-empty");
const elOptPauseBtn = document.getElementById("opt-pause-btn");
const elOptReleaseAllBtn = document.getElementById("opt-release-all-btn");
const elOptTabsList = document.getElementById("opt-tabs-list");
const elOptTabsEmpty = document.getElementById("opt-tabs-empty");
const elLogList = document.getElementById("opt-activity-list");
const elLogEmpty = document.getElementById("opt-log-empty");
const elClearLogBtn = document.getElementById("opt-clear-log-btn");

async function sendUi(type, payload = {}) {
  return await ext.runtime.sendMessage({ type, ...payload });
}

async function refreshOptions() {
  const state = await sendUi("UI_GET_STATE");
  if (!state?.ok) return;

  elBrowserName.textContent = state.browserName || "Chromium";
  elExtId.textContent = state.extensionId || "";

  if (state.paused) {
    elHealthPill.dataset.state = "paused";
    elHealthText.textContent = "Paused by user";
  } else if (state.nativeConnected) {
    elHealthPill.dataset.state = "connected";
    elHealthText.textContent = "Native Host Connected";
  } else {
    elHealthPill.dataset.state = "setup";
    elHealthText.textContent = "Needs Native Host Setup";
  }

  while (elProfileSelect.firstChild) {
    elProfileSelect.removeChild(elProfileSelect.firstChild);
  }
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = "Auto-detect active profile";
  elProfileSelect.appendChild(autoOpt);

  for (const p of state.discoveredProfiles || []) {
    const opt = document.createElement("option");
    opt.value = p.profile_directory || "";
    opt.textContent = p.email ? `${p.display_name || p.profile_directory} (${p.email})` : (p.display_name || p.profile_directory);
    opt.dataset.displayName = p.display_name || p.profile_directory || "";
    opt.dataset.email = p.email || "";
    elProfileSelect.appendChild(opt);
  }
  if (state.profileDirectory) {
    elProfileSelect.value = state.profileDirectory;
  }

  const blocked = Array.isArray(state.blockedDomains) ? state.blockedDomains : [];
  elBlocklistClearBtn.hidden = blocked.length === 0;
  elBlocklistEmpty.hidden = blocked.length > 0;

  while (elBlocklistList.firstChild) {
    elBlocklistList.removeChild(elBlocklistList.firstChild);
  }
  for (const dom of blocked) {
    const li = document.createElement("li");
    li.className = "origin-chip blocklist-chip";

    const label = document.createElement("span");
    label.textContent = dom;

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "chip-remove-btn";
    rmBtn.textContent = "×";
    rmBtn.setAttribute("aria-label", `Remove ${dom} from blocklist`);
    rmBtn.addEventListener("click", async () => {
      await sendUi("UI_BLOCKLIST_REMOVE", { domain: dom });
      elPermStatus.textContent = `Unblocked ${dom}.`;
      await refreshOptions();
    });

    li.appendChild(label);
    li.appendChild(rmBtn);
    elBlocklistList.appendChild(li);
  }

  if (elOptPauseBtn) {
    elOptPauseBtn.dataset.paused = state.paused ? "true" : "false";
    elOptPauseBtn.textContent = state.paused ? "Resume Bridge" : "Pause Bridge";
  }

  const tabs = Array.isArray(state.controlledTabs) ? state.controlledTabs : [];
  if (elOptReleaseAllBtn) elOptReleaseAllBtn.hidden = tabs.length === 0;
  if (elOptTabsEmpty) elOptTabsEmpty.hidden = tabs.length > 0;
  if (elOptTabsList) {
    while (elOptTabsList.firstChild) {
      elOptTabsList.removeChild(elOptTabsList.firstChild);
    }
    for (const t of tabs) {
      const li = document.createElement("li");
      li.className = "log-row";

      const left = document.createElement("span");
      const modeLabel = t.mode === "watching" ? "Watching" : "Active";
      left.textContent = `${t.serviceName || "TWiN's Bridge"} · ${modeLabel} — ${t.url || t.title || `Tab ${t.tabId}`}`;

      const relBtn = document.createElement("button");
      relBtn.type = "button";
      relBtn.className = "btn btn-ghost";
      relBtn.textContent = "Release";
      relBtn.addEventListener("click", async () => {
        await sendUi("UI_RELEASE_TAB", { tabId: t.tabId });
        await refreshOptions();
      });

      li.appendChild(left);
      li.appendChild(relBtn);
      elOptTabsList.appendChild(li);
    }
  }

  while (elLogList.firstChild) {
    elLogList.removeChild(elLogList.firstChild);
  }
  const logs = state.activityLog || [];
  elLogEmpty.hidden = logs.length > 0;
  for (const item of logs) {
    const li = document.createElement("li");
    li.className = "log-row";

    const left = document.createElement("span");
    left.textContent = `${item.mcpLabel || item.mcpId} · ${item.action} — ${item.detail || item.summary || ""}`;

    const right = document.createElement("span");
    right.className = "muted";
    const dt = new Date(item.at || item.ts || "");
    right.textContent = Number.isNaN(dt.getTime()) ? "" : dt.toLocaleString();

    li.appendChild(left);
    li.appendChild(right);
    elLogList.appendChild(li);
  }
}

elProfileSelect.addEventListener("change", async () => {
  const opt = elProfileSelect.selectedOptions?.[0];
  await sendUi("UI_SET_PROFILE", {
    profileDirectory: elProfileSelect.value,
    profileDisplayName: opt?.dataset?.displayName || elProfileSelect.value,
    profileEmail: opt?.dataset?.email || "",
  });
  await refreshOptions();
});

elPairBtn.addEventListener("click", async () => {
  const res = await sendUi("UI_PAIR_ORIGIN");
  elPermStatus.textContent = res?.ok
    ? "Paired with Roshi Server Manager."
    : res?.error || "Pairing failed — ensure Roshi Server Manager is running.";
  await refreshOptions();
});

elReconnectBtn.addEventListener("click", async () => {
  const res = await sendUi("UI_RECONNECT");
  elPermStatus.textContent = res?.connected ? "Connected to native messaging host." : (res?.nativeError || "Not connected.");
  await refreshOptions();
});

elBlocklistForm.addEventListener("submit", async (evt) => {
  evt.preventDefault();
  const raw = String(elBlocklistInput.value || "").trim();
  if (!raw) {
    elPermStatus.textContent = "Enter one or more domains to block (e.g. example.com).";
    return;
  }
  const res = await sendUi("UI_BLOCKLIST_ADD", { domains: raw });
  if (!res?.ok) {
    elPermStatus.textContent = res?.error || "Could not add domain to blocklist.";
    return;
  }
  elBlocklistInput.value = "";
  const addedList = Array.isArray(res.added) ? res.added.join(", ") : raw;
  elPermStatus.textContent = `Added to blocklist: ${addedList}.`;
  await refreshOptions();
});

elBlocklistClearBtn.addEventListener("click", async () => {
  await sendUi("UI_BLOCKLIST_CLEAR");
  elPermStatus.textContent = "Cleared all blocked domains.";
  await refreshOptions();
});

if (elOptPauseBtn) {
  elOptPauseBtn.addEventListener("click", async () => {
    const isPaused = elOptPauseBtn.dataset.paused === "true";
    await sendUi("UI_SET_PAUSED", { paused: !isPaused });
    await refreshOptions();
  });
}

if (elOptReleaseAllBtn) {
  elOptReleaseAllBtn.addEventListener("click", async () => {
    await sendUi("UI_RELEASE_ALL");
    await refreshOptions();
  });
}

elClearLogBtn.addEventListener("click", async () => {
  await sendUi("UI_CLEAR_ACTIVITY");
  await refreshOptions();
});

document.addEventListener("DOMContentLoaded", () => {
  void refreshOptions();
});
