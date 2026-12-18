"""Tests for TWiN's Bridge extension window/tab hygiene actions and Python client helpers."""

from __future__ import annotations

import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import pytest

from native_host.twin_bridge_client import TwinBridgeClient


REPO_ROOT = Path(__file__).resolve().parents[1]
SERVICE_WORKER_PATH = REPO_ROOT / "extension" / "background" / "service-worker.js"

_NODE_HARNESS = r"""
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const swPath = process.argv[2];

const localStore = {
  sessionId: "test-session-1",
  paused: false,
  blockedDomains: ["blocked.example.com"],
};
const sessionStore = {
  controlledTabs: {
    "202": {
      tabId: 202,
      mcpId: "roshi-google-chat-mcp",
      serviceName: "Roshi Google Chat",
      mode: "watching",
    },
  },
  debuggerTabs: {},
};

const windowsState = [
  {
    id: 10,
    focused: true,
    state: "normal",
    type: "normal",
    incognito: false,
    alwaysOnTop: false,
    top: 20,
    left: 40,
    width: 1200,
    height: 800,
  },
  {
    id: 20,
    focused: false,
    state: "normal",
    type: "popup",
    incognito: false,
    alwaysOnTop: false,
    top: 80,
    left: 120,
    width: 900,
    height: 700,
  },
  {
    id: 30,
    focused: false,
    state: "normal",
    type: "normal",
    incognito: false,
    alwaysOnTop: false,
    top: 100,
    left: 160,
    width: 1000,
    height: 720,
  },
];

let tabsState = [
  { id: 101, windowId: 10, url: "https://example.com/app#first", title: "Example Pinned", active: false, pinned: true, index: 0, status: "complete" },
  { id: 102, windowId: 10, url: "https://example.com/app#dup", title: "Example Dup", active: true, pinned: false, index: 1, status: "complete" },
  { id: 103, windowId: 10, url: "https://blocked.example.com/vault", title: "Secret Blocked", active: false, pinned: false, index: 2, status: "complete" },
  { id: 201, windowId: 20, url: "https://chat.example.org/u/0/app/chat/abc", title: "Single Popup Tab", active: true, pinned: false, index: 0, status: "complete" },
  { id: 202, windowId: 20, url: "https://example.com/app", title: "Controlled Dup", active: false, pinned: false, index: 1, status: "complete" },
  { id: 203, windowId: 20, url: "https://example.com/app", title: "Idle Dup", active: false, pinned: false, index: 2, status: "complete" },
  { id: 301, windowId: 30, url: "https://roshi.servers.local/", title: "Roshi's Server Manager", active: true, pinned: false, index: 0, status: "complete" },
];

const removedTabIds = [];
const updatedTabs = [];
const removedWindowIds = [];
let nativeMessageListener = null;
const pendingReplies = new Map();

function makeEvent() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    removeListener(fn) {
      const idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    _emit(...args) {
      for (const fn of [...listeners]) fn(...args);
    },
  };
}

const onMessageEvent = makeEvent();
const onDisconnectEvent = makeEvent();

const fakePort = {
  onMessage: onMessageEvent,
  onDisconnect: onDisconnectEvent,
  postMessage(msg) {
    if (msg?.type === "reply" && msg.request_id && pendingReplies.has(msg.request_id)) {
      const { resolve } = pendingReplies.get(msg.request_id);
      pendingReplies.delete(msg.request_id);
      resolve(msg);
    }
  },
};

function windowsWithTabs(windowTypes) {
  return windowsState
    .filter((w) => !windowTypes || windowTypes.includes(w.type))
    .map((w) => ({
      ...w,
      tabs: tabsState.filter((t) => t.windowId === w.id),
    }));
}

globalThis.chrome = {
  runtime: {
    id: "twin-bridge-test-ext",
    lastError: null,
    getManifest: () => ({ version: "1.0.1" }),
    connectNative: () => {
      nativeMessageListener = (payload) => onMessageEvent._emit(payload);
      return fakePort;
    },
    onInstalled: makeEvent(),
    onStartup: makeEvent(),
    onMessage: makeEvent(),
  },
  alarms: {
    create: async () => {},
    onAlarm: makeEvent(),
  },
  action: {
    setBadgeText: async () => {},
    setBadgeBackgroundColor: async () => {},
    setTitle: async () => {},
  },
  permissions: {
    contains: async () => true,
    getAll: async () => ({ origins: ["*://*/*"] }),
  },
  cookies: {
    getAll: async () => [],
  },
  storage: {
    local: {
      get: async (defaults) => ({ ...defaults, ...localStore }),
      set: async (obj) => { Object.assign(localStore, obj); },
    },
    session: {
      get: async (defaults) => ({ ...defaults, ...sessionStore }),
      set: async (obj) => { Object.assign(sessionStore, obj); },
    },
  },
  scripting: {
    executeScript: async () => [{ result: { ok: true } }],
  },
  tabs: {
    onCreated: makeEvent(),
    onUpdated: makeEvent(),
    onRemoved: makeEvent(),
    query: async (q = {}) => {
      return tabsState.filter((t) => {
        if (q.windowId !== undefined && t.windowId !== q.windowId) return false;
        if (q.active !== undefined && Boolean(t.active) !== Boolean(q.active)) return false;
        return true;
      });
    },
    get: async (tabId) => {
      const found = tabsState.find((t) => t.id === tabId);
      if (!found) throw new Error(`Tab ${tabId} not found`);
      return { ...found };
    },
    update: async (tabId, patch) => {
      const idx = tabsState.findIndex((t) => t.id === tabId);
      if (idx < 0) throw new Error(`Tab ${tabId} not found`);
      tabsState[idx] = { ...tabsState[idx], ...patch };
      updatedTabs.push({ tabId, ...patch });
      return { ...tabsState[idx] };
    },
    create: async (opts) => {
      const id = 900 + tabsState.length;
      const tab = { id, windowId: 10, url: opts.url, title: "", active: Boolean(opts.active), pinned: false, index: tabsState.length, status: "complete" };
      tabsState.push(tab);
      return { ...tab };
    },
    remove: async (ids) => {
      const idList = Array.isArray(ids) ? ids : [ids];
      for (const tid of idList) removedTabIds.push(tid);
      tabsState = tabsState.filter((t) => !idList.includes(t.id));
    },
  },
  windows: {
    onCreated: makeEvent(),
    getAll: async (opts = {}) => windowsWithTabs(opts.windowTypes),
    get: async (windowId) => {
      const found = windowsWithTabs().find((w) => w.id === windowId);
      if (!found) throw new Error(`Window ${windowId} not found`);
      return found;
    },
    update: async (windowId, patch) => {
      const w = windowsState.find((item) => item.id === windowId);
      if (w) Object.assign(w, patch);
      return w;
    },
    remove: async (windowId) => {
      removedWindowIds.push(windowId);
      const idx = windowsState.findIndex((w) => w.id === windowId);
      if (idx >= 0) windowsState.splice(idx, 1);
      tabsState = tabsState.filter((t) => t.windowId !== windowId);
    },
  },
};

await import(pathToFileURL(swPath).href);
await new Promise((r) => setTimeout(r, 20));
assert.ok(nativeMessageListener, "Service worker must attach native listener");

let reqCounter = 0;
function callCommand(action, params = {}) {
  reqCounter += 1;
  const request_id = `req-${reqCounter}`;
  return new Promise((resolve) => {
    pendingReplies.set(request_id, { resolve });
    nativeMessageListener({ type: "command", request_id, action, params });
  });
}

// 1. windows.list: blocklist-filtered, counts raw vs visible tabs, detects zombie candidate
const winListReply = await callCommand("windows.list", {});
assert.equal(winListReply.ok, true);
assert.equal(winListReply.result.count, 3);
assert.equal(winListReply.result.blocked_tab_count, 1);
const w10 = winListReply.result.windows.find((w) => w.id === 10);
assert.equal(w10.tabCount, 3);
assert.equal(w10.visibleTabCount, 2);
assert.equal(w10.blockedTabCount, 1);
assert.ok(w10.tabs.every((t) => !t.url.includes("blocked.example.com")));
const w30 = winListReply.result.windows.find((w) => w.id === 30);
assert.equal(w30.isZombieCandidate, true);
const w20 = winListReply.result.windows.find((w) => w.id === 20);
assert.equal(w20.isZombieCandidate, false);

// 2. tabs.deduplicate (dry_run + execute): keeps pinned (101) & controlled (202), closes active/idle dups (102, 203)
const dedupeDry = await callCommand("tabs.deduplicate", { dry_run: true });
assert.equal(dedupeDry.ok, true);
assert.equal(dedupeDry.result.duplicate_groups, 1);
assert.equal(dedupeDry.result.would_close_count, 2);
assert.equal(dedupeDry.result.closed_count, 0);
assert.equal(dedupeDry.result.skipped_count, 1); // tab 202 preserved because controlled!

const dedupeRun = await callCommand("tabs.deduplicate", { dry_run: false });
assert.equal(dedupeRun.ok, true);
assert.equal(dedupeRun.result.closed_count, 2);
assert.deepEqual([...dedupeRun.result.closed_tab_ids].sort((a, b) => a - b), [102, 203]);
assert.ok(tabsState.some((t) => t.id === 101));
assert.ok(tabsState.some((t) => t.id === 202));

// 3. tabs.close on single-tab window when another window has tabs: closes cleanly instead of zombie roshi.servers.local redirect!
// Close 202 first so window 20 only has 201 left:
const close202 = await callCommand("tabs.close", { tabId: 202 });
assert.equal(close202.ok, true);
assert.equal(close202.result.closed, true);
assert.equal(tabsState.filter((t) => t.windowId === 20).length, 1);

const closeSinglePopupTab = await callCommand("tabs.close", { tabId: 201 });
assert.equal(closeSinglePopupTab.ok, true);
assert.equal(closeSinglePopupTab.result.closed, true);
assert.equal(closeSinglePopupTab.result.navigated_safe, undefined);
assert.ok(!tabsState.some((t) => t.id === 201));

// 4. windows.close: blocklist rejection on w10, zombie close on w30, and last-window guard on remaining window!
const closeBlockedWin = await callCommand("windows.close", { windowId: 10 });
assert.equal(closeBlockedWin.ok, false);
assert.equal(closeBlockedWin.error_code, "DOMAIN_BLOCKED");

// Clean up empty popup window 20
const closeEmpty20 = await callCommand("windows.close", { windowId: 20 });
assert.equal(closeEmpty20.ok, true);
assert.equal(closeEmpty20.result.closed, true);

// Close zombie window 30
const closeZombie30 = await callCommand("windows.close", { windowId: 30 });
assert.equal(closeZombie30.ok, true);
assert.equal(closeZombie30.result.closed, true);
assert.deepEqual(removedWindowIds, [20, 30]);

// Remove blocked tab in test fixture so only window 10 tab 101 remains; verify last-window protection & last-tab safe redirect
tabsState = tabsState.filter((t) => t.id !== 103);
const closeLastWin = await callCommand("windows.close", { windowId: 10 });
assert.equal(closeLastWin.ok, true);
assert.equal(closeLastWin.result.closed, false);
assert.equal(closeLastWin.result.last_window_protected, true);

const closeLastRealTab = await callCommand("tabs.close", { tabId: 101 });
assert.equal(closeLastRealTab.ok, true);
assert.equal(closeLastRealTab.result.closed, false);
assert.equal(closeLastRealTab.result.navigated_safe, true);
assert.ok(updatedTabs.some((u) => u.tabId === 101 && u.url === "https://roshi.servers.local/"));

// Regression: controlled_tabs wire payloads (ping/status) must never carry bulky indicatorConfig/logoDataUri
await globalThis.chrome.storage.session.set({
  controlledTabs: {
    "101": {
      tabId: 101,
      mcpId: "roshi-google-chat-mcp",
      serviceName: "Google Chat",
      statusText: "Connected",
      mode: "watching",
      url: "https://chat.google.com/",
      title: "Chat",
      openedByBridge: true,
      updatedAt: 123456,
      indicatorConfig: {
        serviceName: "Google Chat",
        logoDataUri: "data:image/png;base64," + "A".repeat(600000),
      },
    },
  },
});
const pingCompact = await callCommand("ping", {});
assert.equal(pingCompact.ok, true);
assert.equal(pingCompact.result.controlled_tabs.length, 1);
assert.equal("indicatorConfig" in pingCompact.result.controlled_tabs[0], false);
assert.equal("logoDataUri" in pingCompact.result.controlled_tabs[0], false);
assert.ok(JSON.stringify(pingCompact.result).length < 10000);

console.log("ALL_SERVICE_WORKER_HYGIENE_ASSERTIONS_PASSED");
"""


def test_service_worker_window_and_tab_hygiene_via_node() -> None:
    proc = subprocess.run(
        ["node", "--input-type=module", "-", str(SERVICE_WORKER_PATH)],
        input=_NODE_HARNESS,
        text=True,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 0, f"Node harness failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    assert "ALL_SERVICE_WORKER_HYGIENE_ASSERTIONS_PASSED" in proc.stdout


def test_twin_bridge_client_window_and_dedupe_dispatch(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    client = TwinBridgeClient(mcp_id="roshi-server-manager-mcp")

    def fake_dispatch(action: str, params: dict[str, Any] | None = None, **kwargs: Any) -> dict[str, Any]:
        calls.append((action, dict(params or {})))
        if action == "windows.list":
            return {"windows": [{"id": 1, "tabs": []}], "count": 1}
        if action == "windows.close":
            return {"closed": True, "windowId": params["windowId"]}
        if action == "tabs.deduplicate":
            return {"dry_run": params["dry_run"], "closed_count": 0 if params["dry_run"] else 2}
        if action == "tabs.ensure":
            return {"tab": {"id": 42, "url": params["url"]}, "opened_new": True}
        return {}

    monkeypatch.setattr(client, "dispatch", fake_dispatch)

    wins = client.list_windows(include_tabs=True)
    assert wins["count"] == 1
    assert calls[-1] == ("windows.list", {"include_tabs": True})

    closed = client.close_window(77, dry_run=True)
    assert closed["closed"] is True
    assert calls[-1] == ("windows.close", {"windowId": 77, "dry_run": True})

    deduped = client.deduplicate_tabs(domain="example.com", dry_run=True)
    assert deduped["dry_run"] is True
    assert calls[-1][0] == "tabs.deduplicate"
    assert calls[-1][1]["domain"] == "example.com"
    assert calls[-1][1]["preserve_pinned"] is True

    tab, opened = client.ensure_tab("https://example.org/app", activate=False, focus_window=False)
    assert tab["id"] == 42
    assert opened is True
    assert calls[-1][0] == "tabs.ensure"
    assert calls[-1][1]["activate"] is False
    assert calls[-1][1]["focus_window"] is False
