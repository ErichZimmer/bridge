"""Generate Chrome Web Store screenshots (1280x800) and promo tiles (440x280, 1400x560)."""

from __future__ import annotations

import base64
import functools
import http.server
import socketserver
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EXT_DIR = ROOT / "extension"
OUT_DIR = ROOT / "store-assets"


CHROME_SHOWCASE_STUB = """
(() => {
  const state = {
    ok: true,
    extensionId: "twinbridgecwsdemoextensionid0001",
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
      { at: "2026-12-07T14:22:00Z", mcpId: "roshi-google-chat-mcp", mcpLabel: "Google Chat", action: "cookies.getAll", detail: "Refreshed Google Chat cookies silently (0 tabs opened)", status: "ok" },
      { at: "2026-12-07T14:23:00Z", mcpId: "roshi-recorder-mcp", mcpLabel: "Google Recorder", action: "cookies.getAll", detail: "Synced Recorder session cookies cleanly", status: "ok" },
      { at: "2026-12-07T14:24:00Z", mcpId: "roshi-google-messages-mcp", mcpLabel: "Google Messages", action: "scripting.action", detail: "Read recent SMS threads with zero debugger bar", status: "ok" },
      { at: "2026-12-07T14:25:00Z", mcpId: "roshi-tyler-tech-mcp", mcpLabel: "Tyler Tech", action: "cookies.getAll", detail: "Validated Odyssey OWIN portal session silently", status: "ok" }
    ],
    grantedOrigins: ["*://*/*"],
    blockedDomains: ["payroll.example.com", "private-vault.example.org"],
    activeTabHost: "messages.google.com",
    activeTabBlocked: false
  };
  window.chrome = {
    runtime: {
      id: state.extensionId,
      getURL: (p) => p,
      openOptionsPage: async () => ({ opened: true }),
      sendMessage: async (msg) => (msg?.type === "UI_GET_STATE" ? { ...state } : { ok: true })
    },
    permissions: { getAll: async () => ({ origins: state.grantedOrigins }), request: async () => true, remove: async () => true },
    storage: { local: { get: async () => ({}), set: async () => {} } }
  };
})();
"""


@contextmanager
def _serve(directory: Path) -> Iterator[int]:
    class _QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(directory), **kwargs)

        def log_message(self, fmt: str, *args: object) -> None:
            pass

    with socketserver.TCPServer(("127.0.0.1", 0), _QuietHandler) as httpd:
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        try:
            yield httpd.server_address[1]
        finally:
            httpd.shutdown()


def _launch_headless_browser(pw):
    for kw in ({"headless": True}, {"channel": "chrome", "headless": True}, {"channel": "msedge", "headless": True}):
        try:
            return pw.chromium.launch(**kw)
        except Exception:
            continue
    return pw.chromium.launch(headless=True)


def generate_all() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    logo_b64 = base64.b64encode((EXT_DIR / "assets" / "logo.png").read_bytes()).decode("ascii")
    logo_uri = f"data:image/png;base64,{logo_b64}"

    with _serve(EXT_DIR) as port, sync_playwright() as pw:
        browser = _launch_headless_browser(pw)
        try:
            # 1. Render actual popup into memory (Midnight Sanctuary dark mode matches hero theme cleanly)
            pop_ctx = browser.new_context(viewport={"width": 410, "height": 640}, device_scale_factor=2, color_scheme="dark")
            pop_ctx.add_init_script(CHROME_SHOWCASE_STUB)
            pop_pg = pop_ctx.new_page()
            pop_pg.goto(f"http://127.0.0.1:{port}/popup/popup.html", wait_until="networkidle")
            pop_pg.wait_for_timeout(200)
            pop_b64 = base64.b64encode(pop_pg.screenshot()).decode("ascii")
            pop_ctx.close()

            # 2. Screenshot 1 (1280x800): Sanctuary Popup & Native Host Bridge
            shot_ctx = browser.new_context(viewport={"width": 1280, "height": 800})
            pg = shot_ctx.new_page()
            pg.set_content(f"""
<!DOCTYPE html><html><body style="margin:0;height:800px;background:radial-gradient(circle at 78% 12%,rgba(40,60,115,.22),transparent 45%),radial-gradient(circle at 12% 35%,rgba(223,195,124,.12),transparent 45%),#03070f;color:#eef4fc;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;display:grid;grid-template-columns:1.1fr 0.9fr;align-items:center;padding:56px 72px;gap:48px;">
  <div>
    <div style="display:flex;align-items:center;gap:14px;margin-bottom:24px;">
      <img src="{logo_uri}" width="56" height="56" alt="">
      <div>
        <div style="font-size:12px;font-family:Consolas,monospace;letter-spacing:.12em;text-transform:uppercase;color:#dfc37c;font-weight:700;">THE WIZARD NEXUS · BRIDGE</div>
        <div style="font-size:26px;font-family:Georgia,'Times New Roman',serif;color:#dfc37c;letter-spacing:.03em;">TWiN's Bridge</div>
      </div>
    </div>
    <h1 style="font-size:44px;line-height:1.12;margin:0 0 18px;letter-spacing:-.025em;">Simple, smooth.<br><span style="color:#dfc37c;font-family:Georgia,serif;font-style:italic;font-weight:400;">One local nexus.</span></h1>
    <p style="font-size:18px;line-height:1.6;color:#dce5ef;margin:0 0 28px;">Connect local Wizard Nexus &amp; Roshi desktop tools directly into your existing signed-in profiles. Refresh cookies silently, block any domain, and pause everything in one click.</p>
    <div style="display:grid;gap:12px;font-size:15px;color:#dce5ef;">
      <div style="padding:12px 16px;border-radius:12px;background:rgba(8,15,27,.9);border:1px solid rgba(52,211,153,.35);">● Persistent Native Messaging · Survives restarts cleanly</div>
      <div style="padding:12px 16px;border-radius:12px;background:rgba(8,15,27,.9);border:1px solid rgba(223,195,124,.32);">● All Websites + Domain Blocklist · Complete local control</div>
      <div style="padding:12px 16px;border-radius:12px;background:rgba(8,15,27,.9);border:1px solid rgba(117,169,242,.32);">● Instant Pause Toggle · Clear on-tab visual indicator</div>
    </div>
  </div>
  <div style="display:flex;justify-content:center;">
    <img src="data:image/png;base64,{pop_b64}" width="410" style="border-radius:18px;box-shadow:0 28px 80px rgba(0,0,0,.65),0 0 0 1px rgba(117,169,242,.32);" alt="TWiN's Bridge Popup">
  </div>
</body></html>""")
            pg.wait_for_timeout(150)
            pg.screenshot(path=str(OUT_DIR / "screenshot-1-popup.png"))

            # 3. Screenshot 2 (1280x800): Live Under Agent Control Tab Indicator demo
            pg2 = shot_ctx.new_page()
            demo_html = """
<!DOCTYPE html><html><head><title>Google Messages for Web — Inbox</title></head>
<body style="margin:0;height:800px;background:#0b1426;color:#e2e8f0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;display:flex;flex-direction:column;">
  <div style="height:44px;background:#111c33;border-bottom:1px solid rgba(148,163,184,.2);display:flex;align-items:center;padding:0 18px;gap:14px;">
    <div style="display:flex;gap:7px;"><span style="width:11px;height:11px;border-radius:50%;background:#ef4444;"></span><span style="width:11px;height:11px;border-radius:50%;background:#eab308;"></span><span style="width:11px;height:11px;border-radius:50%;background:#22c55e;"></span></div>
    <div style="padding:5px 14px;border-radius:10px 10px 0 0;background:#1b2a4a;font-size:13px;font-weight:600;color:#f8fafc;">[Roshi] Google Messages — Jane Doe</div>
    <div style="flex:1;background:#091120;border-radius:999px;padding:4px 14px;font-size:12px;color:#94a3b8;">https://messages.google.com/web/conversations</div>
  </div>
  <div style="flex:1;display:grid;grid-template-columns:320px 1fr;">
    <aside style="border-right:1px solid rgba(148,163,184,.16);padding:20px;background:#0e182d;">
      <div style="font-weight:700;margin-bottom:16px;font-size:16px;">Recent Conversations</div>
      <div style="padding:12px;border-radius:12px;background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.3);margin-bottom:10px;"><div style="font-weight:600;">Alex Rivera</div><div style="font-size:13px;color:#9eb0cb;">Confirmed tomorrow at 10 AM.</div></div>
      <div style="padding:12px;border-radius:12px;background:rgba(15,25,46,.6);margin-bottom:10px;"><div style="font-weight:600;">Dr. Morgan Patel</div><div style="font-size:13px;color:#9eb0cb;">Form received, thank you!</div></div>
      <div style="padding:12px;border-radius:12px;background:rgba(15,25,46,.6);"><div style="font-weight:600;">Sam Chen</div><div style="font-size:13px;color:#9eb0cb;">Shared document link attached.</div></div>
    </aside>
    <section style="padding:36px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;">
      <div style="max-width:560px;padding:28px;border-radius:18px;background:rgba(15,25,46,.78);border:1px solid rgba(212,168,83,.28);">
        <div style="font-size:13px;color:#d4a853;font-weight:700;letter-spacing:.08em;text-transform:uppercase;margin-bottom:8px;">Global Tab Transparency</div>
        <h2 style="margin:0 0 12px;font-size:28px;">Every controlled tab shows a calm visual indicator.</h2>
        <p style="margin:0;color:#9eb0cb;line-height:1.6;">Luminous perimeter glow, branded corner pill with one-click pause, favicon badge, and title tag — automatically cleaned up when detached.</p>
      </div>
    </section>
  </div>
</body></html>"""
            pg2.route(
                f"http://127.0.0.1:{port}/demo-tab.html",
                lambda r: r.fulfill(status=200, content_type="text/html; charset=utf-8", body=demo_html),
            )
            pg2.goto(f"http://127.0.0.1:{port}/demo-tab.html", wait_until="domcontentloaded")
            pg2.evaluate(
                f"""async () => {{
                    const mod = await import("/shared/indicator.js");
                    mod.injectAgentIndicator({{
                        serviceName: "Roshi Google Messages",
                        statusText: "Syncing conversations cleanly…",
                        mode: "active",
                        logoDataUri: "{logo_uri}"
                    }});
                }}"""
            )
            pg2.wait_for_timeout(150)
            pg2.screenshot(path=str(OUT_DIR / "screenshot-2-indicator.png"))

            # 4. Screenshot 3 (1280x800): Live Settings & Profile Identity view (TWiN cosmic dark theme)
            shot_ctx.add_init_script(CHROME_SHOWCASE_STUB)
            pg3 = shot_ctx.new_page()
            pg3.emulate_media(color_scheme="dark")
            pg3.goto(f"http://127.0.0.1:{port}/options/options.html", wait_until="networkidle")
            pg3.wait_for_timeout(200)
            pg3.screenshot(path=str(OUT_DIR / "screenshot-3-options.png"))
            shot_ctx.close()

            # 5. Small Promo Tile (440x280) & Marquee Promo Tile (1400x560)
            promo_ctx = browser.new_context(viewport={"width": 440, "height": 280})
            pg_small = promo_ctx.new_page()
            pg_small.set_content(f"""
<!DOCTYPE html><html><body style="box-sizing:border-box;margin:0;width:440px;height:280px;background:radial-gradient(circle at 75% 15%,rgba(23,60,140,.35),transparent 55%),linear-gradient(145deg,#03070f,#0c1625);color:#eef4fc;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:24px;">
  <img src="{logo_uri}" width="84" height="84" alt="" style="margin-bottom:12px;">
  <div style="font-size:28px;font-family:Georgia,'Times New Roman',serif;color:#dfc37c;letter-spacing:.03em;margin-bottom:5px;">TWiN's Bridge</div>
  <div style="font-size:12px;font-family:Consolas,monospace;letter-spacing:.12em;text-transform:uppercase;color:#75a9f2;font-weight:700;margin-bottom:8px;">THE WIZARD NEXUS</div>
  <div style="font-size:12.5px;color:#dce5ef;">Simple, smooth · Local-first browser bridge</div>
</body></html>""")
            pg_small.screenshot(path=str(OUT_DIR / "promo-small-440x280.png"))
            promo_ctx.close()

            marq_ctx = browser.new_context(viewport={"width": 1400, "height": 560})
            pg_marq = marq_ctx.new_page()
            pg_marq.set_content(f"""
<!DOCTYPE html><html><body style="box-sizing:border-box;margin:0;width:1400px;height:560px;background:radial-gradient(circle at 78% 15%,rgba(23,60,140,.32),transparent 48%),radial-gradient(circle at 12% 80%,rgba(223,195,124,.15),transparent 45%),#03070f;color:#eef4fc;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif;display:grid;grid-template-columns:1fr auto;align-items:center;padding:36px 76px;gap:48px;overflow:hidden;">
  <div>
    <div style="display:flex;align-items:center;gap:18px;margin-bottom:18px;">
      <img src="{logo_uri}" width="72" height="72" alt="">
      <span style="font-size:13px;font-family:Consolas,monospace;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#dfc37c;">THE WIZARD NEXUS · CHROME · EDGE · BRAVE · FIREFOX</span>
    </div>
    <h1 style="font-size:52px;line-height:1.1;margin:0 0 16px;letter-spacing:-.025em;">TWiN's Bridge for <span style="color:#dfc37c;font-family:Georgia,serif;font-style:italic;font-weight:400;">The Wizard Nexus</span></h1>
    <p style="font-size:20px;line-height:1.55;color:#dce5ef;margin:0;max-width:680px;">Seamless local authentication, universal web access with a hard Domain Blocklist, silent cookie refreshes, and transparent on-tab control indicators.</p>
  </div>
  <img src="data:image/png;base64,{pop_b64}" style="height:470px;width:auto;border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.65),0 0 0 1px rgba(117,169,242,.35);" alt="">
</body></html>""")
            pg_marq.screenshot(path=str(OUT_DIR / "promo-marquee-1400x560.png"))
            marq_ctx.close()
        finally:
            browser.close()
    print(f"Generated CWS store assets in {OUT_DIR}")


if __name__ == "__main__":
    generate_all()
