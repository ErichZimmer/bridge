# TWiN's Bridge

<p align="center">
  <img src="assets/logo.png" alt="TWiN's Bridge emblem" width="128" height="128">
</p>

<p align="center">
  <strong>Universal local Manifest V3 browser bridge for The Wizard Nexus (TWiN) &amp; Roshi ecosystem</strong><br>
  Simple, smooth local browser bridge · Universal web access + Domain Blocklist · Multi-profile &amp; multi-account ready · Cross-browser Chromium &amp; Firefox support<br>
  <a href="https://chromewebstore.google.com/detail/twins-bridge/gmpmdmlkfahikkbffkclhcfnklmmgahe">Chrome Web Store</a> · <a href="https://bridge.thewizardnexus.com/">Website &amp; Docs</a> · <a href="https://bridge.thewizardnexus.com/privacy.html">Privacy Policy</a> · <a href="https://github.com/TheWizardNexus/bridge/issues">Issues</a>
</p>

---

## Why TWiN's Bridge?

Instead of spinning up separate throwaway browsers or re-signing into every account, **TWiN's Bridge** gives your local AI assistants, MCP servers, and desktop tools a simple, smooth connection directly into the real, signed-in browser profiles you already use across the entire web, with full transparency and complete local control:

1. **Universal Web Access + Hard Domain Blocklist**: Works across any website, web app, portal, dashboard, or local server (`*://*/*`) by default for every current and future local TWiN, Roshi, or compatible MCP tool, while letting you block any domain or wildcard (`example.com`, `*.private.local`) with one click from the popup or Control Center to completely prevent cookie reads, tab access, scripting, and automation on blocked sites.
2. **Simple, Smooth Connection Across Reboots**: Pairs once through OS-native **Native Messaging** (`com.twin.roshi_bridge`) + authenticated loopback RPC with [Roshi Server Manager](https://github.com/RIAEvangelist/roshi-server-manager-mcp) (`https://roshi.servers.local/`).
3. **Multi-Profile, Multi-Account & Closed-Browser Wake**: Run personal, work, client, or project browser profiles side by side. Coordinates with `browser_profiles.py` to launch your exact `--profile-directory` on demand and connect cleanly in milliseconds.
4. **Silent Background Sync + Full Live Control**: Refreshes authenticated sessions silently via `chrome.cookies` when no visible window is needed, runs lightweight pre-bundled `chrome.scripting` page actions with zero browser clutter, and seamlessly attaches `chrome.debugger` only when live interaction (file uploads, trusted input, deep inspection) is required, cleanly detaching the moment a task finishes.
5. **Clear Visual Transparency & Instant Pause**: Whenever an assistant works in a live tab, TWiN's Bridge displays a calm **"Under Agent Control"** indicator (luminous perimeter frame, top-right status pill, badged favicon, theme tint, and title tag) and restores your tab cleanly on release, plus global one-click Pause/Resume and a live local audit log.

## Quick Setup

### 1. Register the Native Messaging Host

Ensure Python 3.10+ is available and run the idempotent installer (usually already performed automatically by `roshi-server-manager-mcp`):

```bash
python native_host/install_native_host.py --all-browsers
```

You can also target Chromium or Firefox specifically, or check status without making changes:

```bash
python native_host/install_native_host.py --status
```

### 2. Install the Extension (1-Click Chrome Web Store or Unpacked Developer Mode)

- **Chrome / Edge / Brave / Vivaldi / Opera / Arc (Recommended 1-Click Install)**:
  1. Install **[TWiN's Bridge on the Chrome Web Store](https://chromewebstore.google.com/detail/twins-bridge/gmpmdmlkfahikkbffkclhcfnklmmgahe)** (Extension ID: `gmpmdmlkfahikkbffkclhcfnklmmgahe`).
  2. *Optional Developer Mode (local unpacked source)*: Open `chrome://extensions` (`edge://extensions` / `brave://extensions`), enable **Developer mode**, click **Load unpacked**, select `bridge/extension/`, and click **Pair with Server Manager** in the toolbar popup.
- **Firefox (Developer Preview)**:
  - Build the Firefox AMO zip with `python scripts/package_extension.py` and load via `about:debugging` → **This Firefox** → **Load Temporary Add-on**.

## Project Layout

```text
bridge/
├── extension/                 # Chrome Web Store & Firefox MV3 extension bundle
│   ├── manifest.json          # Chromium / Edge / Brave / Opera / Vivaldi / Arc MV3 manifest
│   ├── manifest.firefox.json  # Firefox MV3 manifest (gecko.id, background.scripts)
│   ├── background/            # Service worker keeping native port & session alive
│   ├── shared/                # Cross-browser compat, domain blocklist, tab indicator, CSP-safe actions
│   ├── popup/                 # Toolbar popup controls & 1-click site blocklist
│   └── options/               # Control Center: profile mapping, Domain Blocklist, active tabs & audit log
├── native_host/               # OS Native Messaging host (com.twin.roshi_bridge) & Python SDK client
├── docs/                      # Multi-page site for https://bridge.thewizardnexus.com/ + Privacy Policy
├── scripts/                   # Icon generator, static & PII checks, store ZIP packager
├── tests/                     # Manifest, Native Messaging framing, UI & Playwright smoke tests
├── CHROMEWEBSTORE.md          # Complete Chrome Web Store submission & disclosure checklist
└── PRIVACY_POLICY.md          # Local-only zero-cloud Privacy Policy
```

## Development Checks & Packaging

```bash
# Run static MV3, PNG pixel-dimension, CSP, zero-PII, and Python syntax checks
python scripts/run_checks.py

# Build clean Chromium (CWS) and Firefox (AMO) archives in dist/
python scripts/package_extension.py

# Generate 1280x800 Chrome Web Store screenshots & promo tiles in store-assets/
python scripts/generate_store_assets.py

# Run pytest suite
pytest tests -v
```

## Security & Privacy Architecture

- **100% Local**: Zero remote analytics, zero third-party SDKs, and zero off-device transmissions.
- **No External Web Access to the Bridge**: Regular web pages have zero API access (`externally_connectable` omitted).
- **Loopback Bearer Auth + Constant-Time Verification**: All local hub communication between `native_host/twin_bridge_host.py`, `roshi-server-manager-mcp`, and MCP clients validates a per-installation secret stored strictly outside repositories in `<TWiN/Roshi-MCP>/shared/twin_bridge_auth.json` (`0600` on POSIX).
- **Zero-PII Repository**: All test fixtures, documentation, and examples use synthetic placeholders (`example.com`, `Jane Doe`).

## License

MIT. See [LICENSE](LICENSE).
