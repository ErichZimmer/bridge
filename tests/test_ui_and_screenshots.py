"""Headless Playwright verification of extension popup, options, and Under Agent Control tab indicator."""

from __future__ import annotations

import functools
import http.server
import socketserver
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest

EXT_DIR = Path(__file__).resolve().parent.parent / "extension"

CHROME_STUB_JS = r"""
(() => {
  const state = {
    ok: true,
    extensionId: "abcdefghijklmnopqrstuvwxyzabcdef",
    browserName: "Google Chrome",
    browserId: "chrome",
    nativeConnected: true,
    nativeError: "",
    paused: false,
    profileDirectory: "Default",
    profileDisplayName: "Jane Doe (Work)",
    discoveredProfiles: [
      { profile_directory: "Default", display_name: "Jane Doe (Work)", email: "jane.doe@example.com" },
      { profile_directory: "Profile 1", display_name: "Personal", email: "personal@example.com" }
    ],
    capabilities: { debugger: true },
    controlledTabs: [
      { tabId: 101, serviceName: "Roshi Google Messages", statusText: "Connected · Ready", mode: "watching", title: "[Roshi] Messages", url: "https://messages.google.com/web/conversations" }
    ],
    activityLog: [
      { at: "2026-12-07T12:00:00Z", mcpId: "roshi-google-chat-mcp", mcpLabel: "Google Chat", action: "cookies.getAll", detail: "Refreshed Google Chat cookies silently", status: "ok" },
      { at: "2026-12-07T12:01:00Z", mcpId: "roshi-google-messages-mcp", mcpLabel: "Google Messages", action: "scripting.action", detail: "Synced recent SMS threads", status: "ok" }
    ],
    grantedOrigins: ["*://*/*"],
    blockedDomains: ["payroll.example.com"],
    activeTabHost: "messages.google.com",
    activeTabBlocked: false
  };

  window.chrome = {
    runtime: {
      id: state.extensionId,
      getURL: (p) => p,
      openOptionsPage: async () => ({ opened: true }),
      sendMessage: async (msg) => {
        const t = msg?.type;
        if (t === "UI_GET_STATE") return { ...state, blockedDomains: [...state.blockedDomains] };
        if (t === "UI_SET_PAUSED") { state.paused = Boolean(msg.paused); return { ok: true, paused: state.paused }; }
        if (t === "UI_SET_PROFILE") {
          state.profileDirectory = msg.profileDirectory || "";
          state.profileDisplayName = msg.profileDisplayName || "";
          return { ok: true };
        }
        if (t === "UI_RELEASE_ALL") { state.controlledTabs = []; return { ok: true }; }
        if (t === "UI_CLEAR_ACTIVITY") { state.activityLog = []; return { ok: true }; }
        if (t === "UI_BLOCKLIST_ADD") {
          const items = String(msg.domains || "").split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
          for (const d of items) if (!state.blockedDomains.includes(d)) state.blockedDomains.push(d);
          state.blockedDomains.sort();
          return { ok: true, added: items, blockedDomains: [...state.blockedDomains] };
        }
        if (t === "UI_BLOCKLIST_REMOVE") {
          state.blockedDomains = state.blockedDomains.filter(d => d !== msg.domain);
          return { ok: true, blockedDomains: [...state.blockedDomains] };
        }
        if (t === "UI_BLOCKLIST_CLEAR") {
          state.blockedDomains = [];
          return { ok: true, blockedDomains: [] };
        }
        if (t === "UI_TOGGLE_ACTIVE_SITE_BLOCK") {
          state.activeTabBlocked = !state.activeTabBlocked;
          if (state.activeTabBlocked) {
            if (!state.blockedDomains.includes(state.activeTabHost)) state.blockedDomains.push(state.activeTabHost);
          } else {
            state.blockedDomains = state.blockedDomains.filter(d => d !== state.activeTabHost);
          }
          return { ok: true, host: state.activeTabHost, blocked: state.activeTabBlocked };
        }
        if (t === "UI_TEST_INDICATOR" || t === "UI_RECONNECT" || t === "UI_PAIR_ORIGIN") return { ok: true, connected: true };
        return { ok: true };
      }
    },
    permissions: {
      getAll: async () => ({ origins: state.grantedOrigins }),
      request: async () => true,
      remove: async () => true
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} }
    }
  };
})();
"""


@contextmanager
def _serve_dir(directory: Path) -> Iterator[int]:
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(directory))
    # Suppress HTTP log noise during pytest runs
    class _QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(directory), **kwargs)

        def log_message(self, fmt: str, *args: object) -> None:
            pass

    del handler
    with socketserver.TCPServer(("127.0.0.1", 0), _QuietHandler) as httpd:
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        try:
            yield port
        finally:
            httpd.shutdown()


def _launch_headless_browser(pw) -> object:
    for kw in ({"headless": True}, {"channel": "chrome", "headless": True}, {"channel": "msedge", "headless": True}):
        try:
            return pw.chromium.launch(**kw)
        except Exception:
            continue
    return None


def test_popup_options_and_indicator_render_cleanly() -> None:
    pw_sync = pytest.importorskip("playwright.sync_api")

    with _serve_dir(EXT_DIR) as port, pw_sync.sync_playwright() as pw:
        browser = _launch_headless_browser(pw)
        if browser is None:
            pytest.skip("No Chromium binary available for Playwright UI check")
        try:
            ctx = browser.new_context(viewport={"width": 440, "height": 680})
            ctx.add_init_script(CHROME_STUB_JS)
            errors: list[str] = []

            page = ctx.new_page()
            page.on("pageerror", lambda err: errors.append(f"popup pageerror: {err}"))
            page.on("console", lambda msg: errors.append(f"popup console error: {msg.text}") if msg.type == "error" else None)

            page.goto(f"http://127.0.0.1:{port}/popup/popup.html", wait_until="networkidle")
            page.wait_for_timeout(200)
            assert "Connected" in page.locator("#status-text").inner_text()
            assert not page.locator("#setup-card").is_visible()
            assert page.locator("#controlled-tabs-list li").count() == 1
            assert page.locator("#release-all-btn").is_visible()
            assert page.locator("#mcp-grid li").count() >= 7
            assert "1 blocked" in page.locator("#blocklist-count-text").inner_text()
            assert "Block messages.google.com" in page.locator("#toggle-site-block-btn").inner_text()

            # Toggle active-site quick block button in popup
            page.locator("#toggle-site-block-btn").click()
            page.wait_for_timeout(150)
            assert "Unblock messages.google.com" in page.locator("#toggle-site-block-btn").inner_text()
            assert "2 blocked" in page.locator("#blocklist-count-text").inner_text()

            # Toggle pause switch smoothly
            page.locator("#pause-toggle").click(force=True)
            page.wait_for_timeout(150)
            assert "Paused" in page.locator("#status-text").inner_text()

            # Options page renders Domain Blocklist cleanly and supports add/remove
            opt_page = ctx.new_page()
            opt_page.set_viewport_size({"width": 1100, "height": 820})
            opt_page.on("pageerror", lambda err: errors.append(f"options pageerror: {err}"))
            opt_page.on("console", lambda msg: errors.append(f"options console error: {msg.text}") if msg.type == "error" else None)
            opt_page.goto(f"http://127.0.0.1:{port}/options/options.html", wait_until="networkidle")
            opt_page.wait_for_timeout(200)
            assert "Google Chrome" in opt_page.locator("#opt-browser-name").inner_text()
            assert opt_page.locator("#blocklist-list li").count() == 1

            opt_page.locator("#blocklist-input").fill("secret.example.org")
            opt_page.locator("#blocklist-add-btn").click()
            opt_page.wait_for_timeout(150)
            assert opt_page.locator("#blocklist-list li").count() == 2

            opt_page.locator("#blocklist-list li button").first.click()
            opt_page.wait_for_timeout(150)
            assert opt_page.locator("#blocklist-list li").count() == 1

            # Verify domain-policy.js blocklist engine (exact, subdomain, wildcard, cookie stripping)
            policy_check = opt_page.evaluate(
                """async () => {
                    const mod = await import("/shared/domain-policy.js");
                    const rules = mod.normalizeBlocklist(["https://Paypal.com/signin", "*.private.local", "*wallet*"]);
                    const exactHit = mod.isUrlBlocked("https://paypal.com/dashboard", rules);
                    const subHit = mod.isUrlBlocked("https://secure.paypal.com/api", rules);
                    const wildHit = mod.isDomainBlocked("mywallet.example.org", rules);
                    const allowedHit = mod.isUrlBlocked("https://messages.google.com/web", rules);
                    const cookies = mod.filterAndDedupeCookies(
                        [
                            { name: "SID", value: "1", domain: ".google.com", path: "/" },
                            { name: "PP", value: "2", domain: ".paypal.com", path: "/" }
                        ],
                        [],
                        [],
                        rules
                    );
                    return { rules, exactHit, subHit, wildHit, allowedHit, cookieNames: cookies.map(c => c.name) };
                }"""
            )
            assert policy_check["exactHit"]["blocked"] is True
            assert policy_check["subHit"]["blocked"] is True
            assert policy_check["wildHit"]["blocked"] is True
            assert policy_check["allowedHit"]["blocked"] is False
            assert policy_check["cookieNames"] == ["SID"]

            # Verify live DOM indicator injection + clean restoration on same-origin page
            ind_page = ctx.new_page()
            ind_page.route(
                f"http://127.0.0.1:{port}/portal-test.html",
                lambda r: r.fulfill(
                    status=200,
                    content_type="text/html; charset=utf-8",
                    body="<!DOCTYPE html><html><head><title>Portal Inbox</title></head><body><h1>Portal</h1></body></html>",
                ),
            )
            ind_page.goto(f"http://127.0.0.1:{port}/portal-test.html", wait_until="domcontentloaded")
            res = ind_page.evaluate(
                """async () => {
                    const mod = await import("/shared/indicator.js");
                    const applied = mod.injectAgentIndicator({
                        serviceName: "Roshi Google Messages",
                        statusText: "Syncing SMS…",
                        mode: "active",
                        logoDataUri: "/icons/icon-48.png"
                    });
                    const hostExists = Boolean(document.getElementById("roshi-agent-control-host")?.shadowRoot);
                    const titled = document.title;
                    const cleared = mod.clearAgentIndicator();
                    const hostRemoved = !document.getElementById("roshi-agent-control-host");
                    const restoredTitle = document.title;
                    return { applied, hostExists, titled, cleared, hostRemoved, restoredTitle };
                }"""
            )
            assert res["applied"]["ok"] is True
            assert res["hostExists"] is True
            assert res["titled"] == "[Roshi] Portal Inbox"
            assert res["cleared"]["ok"] is True
            assert res["hostRemoved"] is True
            assert res["restoredTitle"] == "Portal Inbox"
            assert errors == [], f"Console/Page errors: {errors}"
        finally:
            browser.close()
