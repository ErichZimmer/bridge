# Privacy Policy — TWiN's Bridge

**Effective Date:** December 7, 2026  
**Publisher:** TWiN / Roshi Project  
**Contact:** [flashevangelist@gmail.com](mailto:flashevangelist@gmail.com)  
**Homepage:** <https://bridge.thewizardnexus.com/>  

## Summary

**TWiN's Bridge runs 100% locally on your computer.**  
We do not operate cloud servers, analytics endpoints, crash telemetry collectors, or third-party tracking SDKs. Neither the publisher nor any external party receives your cookies, browsing history, messages, legal documents, recordings, or profile data.

## 1. What Data TWiN's Bridge Accesses Locally

Only when **installed on your machine** alongside your local TWiN / Roshi tools and **not paused**, TWiN's Bridge can locally access:

1. **On-Demand Session Cookies (`cookies`)**  
   Site cookies explicitly requested by an authorized local TWiN/Roshi MCP process on non-blocked websites (`*://*/*` excluding every domain on your Domain Blocklist) so local desktop tools can authenticate without opening redundant sign-in windows. Blanket cookie dumps are disallowed and blocked domains are always stripped before returning.
2. **Tab Metadata & Page Actions (`tabs`, `scripting`, `debugger`)**  
   URL, title, and DOM state on open non-blocked tabs — solely to fulfill local user-triggered actions (such as syncing threads, checking e-filing status, uploading user-selected attachments, and displaying the visual **"Under Agent Control"** border and badge). Any domain added to your **Domain Blocklist** is completely off-limits to cookies, tab listing, navigation, scripting, and debugger attachment.
3. **Local Extension Preferences (`storage`)**  
   Your global pause state, Domain Blocklist rules, selected browser profile directory label, and an ephemeral local activity log (last 40 local events, inspectable and clearable at any time in the popup or Settings page).

## 2. How Local Data Is Protected

- **Strictly Local Channels Only:** Communication happens exclusively over Chrome's OS-registered **Native Messaging** host (`com.twin.roshi_bridge`) and loopback HTTP (`127.0.0.1`) inside your own device.
- **No Cloud / No Telemetry:** Zero network requests are made to any publisher server or third-party analytics service.
- **Instant Pause & Detach:** Clicking the pause toggle in the popup (or directly on the on-page `[Roshi]` corner pill) immediately stops all agent requests, detaches any active debugger session, and restores the tab's original appearance.
- **Zero-Trust Web Pages:** Regular web pages cannot talk directly to TWiN's Bridge; `externally_connectable` is intentionally disabled for external websites.

## 3. Data Retention & Deletion

- TWiN's Bridge stores only local settings and recent action timestamps in browser extension storage (`chrome.storage.local` / `chrome.storage.session`).
- Click **Clear** in the Recent Activity panel or uninstall the extension at any time to permanently erase extension storage.
- Local OS bridge state lives strictly in your user application directory (`%LOCALAPPDATA%\TWiN\Roshi-MCP\shared\` on Windows, `~/Library/Application Support/TWiN/Roshi-MCP/shared/` on macOS, `~/.local/share/TWiN/Roshi-MCP/shared/` on Linux).

## 4. Chrome Web Store Limited Use Compliance

TWiN's Bridge complies strictly with the Chrome Web Store User Data Policy, including the Limited Use requirements:
- Data is used solely to provide user-facing local bridge functionality.
- Data is **never** transferred off-device, sold, rented, or shared with third parties, data brokers, advertisers, or AI training pipelines.

## 5. Contact

Questions or privacy inquiries: [flashevangelist@gmail.com](mailto:flashevangelist@gmail.com) or <https://github.com/TheWizardNexus/bridge/issues>.
