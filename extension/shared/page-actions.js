/**
 * Pre-bundled CSP-safe page actions executed via chrome.scripting.executeScript({ world: "MAIN" }).
 * Zero eval() / new Function(), zero chrome.debugger infobar needed for lightweight DOM & fetch probes!
 *
 * IMPORTANT: `runBundledPageAction` MUST remain 100% self-contained (no outer module references).
 */

export async function runBundledPageAction(req) {
  const action = String(req?.action || "").trim();
  const args = req?.args || {};

  const isVisibleEl = (el) => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  // Supports Playwright-like compound selectors including simple `:has-text("...")` clauses
  const querySmart = (rawSelector) => {
    const parts = String(rawSelector || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const found = [];
    const seen = new Set();

    const addEl = (el) => {
      if (el && !seen.has(el)) {
        seen.add(el);
        found.push(el);
      }
    };

    for (const part of parts) {
      const hasTextMatch = part.match(/^(.*?):has-text\((["'])(.*?)\2\)(.*)$/i);
      if (hasTextMatch) {
        const baseSel = (hasTextMatch[1] + hasTextMatch[4]).trim() || "*";
        const needle = hasTextMatch[3].toLowerCase();
        try {
          document.querySelectorAll(baseSel).forEach((el) => {
            const txt = (el.innerText || el.textContent || "").toLowerCase();
            if (txt.includes(needle)) addEl(el);
          });
        } catch (_) {}
      } else {
        try {
          document.querySelectorAll(part).forEach(addEl);
        } catch (_) {}
      }
    }
    return found;
  };

  if (action === "page_info") {
    return {
      url: location.href,
      title: document.title || "",
      readyState: document.readyState,
      origin: location.origin,
    };
  }

  if (action === "query_selectors") {
    const els = querySmart(args.selector || "");
    const idx = Number.isInteger(args.index) ? args.index : 0;
    const target = idx >= 0 && idx < els.length ? els[idx] : null;
    return {
      count: els.length,
      visible: target ? isVisibleEl(target) : false,
      enabled: target ? !target.disabled && target.getAttribute("aria-disabled") !== "true" : false,
      text: target ? String(target.innerText || target.textContent || "").trim().slice(0, 2000) : "",
    };
  }

  if (action === "wait_selector") {
    const sel = String(args.selector || "");
    const state = String(args.state || "attached");
    const timeoutMs = Math.max(250, Number(args.timeout_ms || 10000));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const els = querySmart(sel);
      if (state === "visible") {
        if (els.some(isVisibleEl)) return { found: true, count: els.length };
      } else if (els.length > 0) {
        return { found: true, count: els.length };
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return { found: false, count: 0 };
  }

  if (action === "dom_click" || action === "dom_hover" || action === "dom_fill") {
    const els = querySmart(args.selector || "");
    const idx = Number.isInteger(args.index) ? args.index : 0;
    const el = idx >= 0 && idx < els.length ? els[idx] : null;
    if (!el) {
      return { ok: false, error: `No element matched selector: ${args.selector || ""}` };
    }
    try {
      el.scrollIntoView({ block: "center", inline: "center" });
    } catch (_) {}

    if (action === "dom_hover") {
      el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true, cancelable: true, view: window }));
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
      return { ok: true };
    }

    if (action === "dom_click") {
      try {
        el.focus({ preventScroll: true });
      } catch (_) {}
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      el.click();
      return { ok: true };
    }

    if (action === "dom_fill") {
      const val = String(args.value ?? "");
      try {
        el.focus({ preventScroll: true });
      } catch (_) {}
      if (el.isContentEditable) {
        el.textContent = val;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: val, inputType: "insertText" }));
      } else {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, "value");
        if (desc && typeof desc.set === "function") {
          desc.set.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return { ok: true };
    }
  }

  if (action === "dom_press_key") {
    const key = String(args.key || "Enter");
    const target = document.activeElement || document.body || document.documentElement;
    const init = {
      key,
      code: key === "Enter" ? "Enter" : key,
      keyCode: key === "Enter" ? 13 : 0,
      which: key === "Enter" ? 13 : 0,
      bubbles: true,
      cancelable: true,
    };
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    return { ok: true };
  }

  if (action === "fetch_json") {
    const url = String(args.url || "");
    const method = String(args.method || "GET").toUpperCase();
    const headers = Object.assign({ Accept: "application/json" }, args.headers || {});
    const init = { method, credentials: "include", headers };
    if (args.body !== undefined && args.body !== null && method !== "GET" && method !== "HEAD") {
      init.body = typeof args.body === "string" ? args.body : JSON.stringify(args.body);
    }
    try {
      const resp = await fetch(url, init);
      const text = await resp.text();
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch (_) {}
      return { ok: resp.ok, status: resp.status, body: parsed, text: parsed ? undefined : text.slice(0, 4000) };
    } catch (err) {
      return { ok: false, status: 0, error: String(err?.message || err) };
    }
  }

  if (action === "fetch_blob_b64") {
    const src = String(args.url || "");
    const maxBytes = Number(args.max_bytes || 10 * 1024 * 1024);
    try {
      const resp = await fetch(src, { credentials: "include" });
      if (!resp.ok) return null;
      const ct = String(resp.headers.get("content-type") || "application/octet-stream").split(";")[0].trim();
      const buf = await resp.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > maxBytes) return null;
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return { ct, b64: btoa(bin) };
    } catch (_) {
      return null;
    }
  }

  if (action === "detect_google_chat_email") {
    const nodes = document.querySelectorAll('a[aria-label*="@"], button[aria-label*="@"]');
    for (const btn of nodes) {
      const m = String(btn.getAttribute("aria-label") || "").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if (m) return { email: m[0] };
    }
    return { email: "" };
  }

  if (action === "tyler_probe_session") {
    const apiBase = String(args.api_base || "").replace(/\/+$/, "");
    const getJson = async (p, jwt) => {
      try {
        const hdrs = { Accept: "application/json" };
        if (jwt) hdrs.Authorization = "Bearer " + jwt;
        const r = await fetch(apiBase + p, { credentials: "include", headers: hdrs });
        if (!r.ok) return { _status: r.status, _ok: false };
        const body = await r.json();
        return { _status: r.status, _ok: true, body };
      } catch (_) {
        return { _status: 0, _ok: false };
      }
    };
    const hasUserIdentity = (uRes) => {
      if (!uRes || !uRes._ok || !uRes.body) return false;
      const d = uRes.body && typeof uRes.body.data === "object" && uRes.body.data ? uRes.body.data : uRes.body;
      return Boolean(d && typeof d === "object" && (d.userID || d.userId || d.email || d.Email || d.userName));
    };

    const claimsRes = await getJson("/auth/claims", "");
    const jwt = claimsRes._ok && claimsRes.body && claimsRes.body.jwt ? String(claimsRes.body.jwt).trim() : "";
    let activeJwt = "";
    let userRes = await getJson("/user/current", "");
    if (!hasUserIdentity(userRes) && jwt) {
      const bearerUser = await getJson("/user/current", jwt);
      if (hasUserIdentity(bearerUser)) {
        userRes = bearerUser;
        activeJwt = jwt;
      }
    }
    if (!hasUserIdentity(userRes)) {
      return {
        _authenticated: false,
        _userStatus: userRes._status || 0,
        _claimsStatus: claimsRes._status || 0,
        _hasJwt: Boolean(jwt),
      };
    }
    const [firmRes, readyRes, researchRes, authCfgRes] = await Promise.all([
      getJson("/firmdetails/get", activeJwt),
      getJson("/dashboard/readiness", activeJwt),
      getJson("/siteconfig/researchsite/", activeJwt),
      getJson("/auth/config", activeJwt),
    ]);
    return {
      _authenticated: true,
      _authMode: activeJwt ? "bearer_jwt" : "owin_cookie",
      claims: claimsRes._ok ? claimsRes.body : {},
      user: userRes.body,
      firm: firmRes._ok ? firmRes.body : null,
      readiness: readyRes._ok ? readyRes.body : null,
      research: researchRes._ok ? researchRes.body : null,
      authConfig: authCfgRes._ok ? authCfgRes.body : null,
    };
  }

  if (action === "scrape_gmessages_conversations") {
    const maxItems = Number(args.max_items || 80);
    const out = [];
    const seen = new Set();
    const nodes = document.querySelectorAll(
      'mws-conversation-list-item, mw-conversation-list-item, [data-e2e-conversation], a[href*="/web/conversations/"]'
    );
    for (const el of nodes) {
      const link = el.tagName === "A" ? el : el.querySelector('a[href*="/web/conversations/"]');
      const href = (link && link.getAttribute("href")) || el.getAttribute("href") || "";
      const m = href.match(/\/web\/conversations\/([^/?#]+)/);
      const cid = m ? m[1] : el.getAttribute("data-conversation-id") || "";
      if (!cid || cid === "new" || seen.has(cid)) continue;
      seen.add(cid);

      const nameEl = el.querySelector("[data-e2e-conversation-name], .name, h2, h3");
      const snipEl = el.querySelector("[data-e2e-conversation-snippet], .snippet, mws-conversation-snippet, mws-relative-timestamp");
      const lines = (el.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean);
      const displayName = (nameEl && nameEl.innerText.trim()) || lines[0] || cid;
      let snippet = (snipEl && snipEl.innerText.trim()) || "";
      if (!snippet || snippet === displayName) {
        snippet = lines.slice(1).join(" · ").slice(0, 200);
      }
      const unread = Boolean(
        el.querySelector('.unread, [data-e2e-is-unread="true"]') ||
        el.getAttribute("data-e2e-is-unread") === "true" ||
        (el.className && String(el.className).includes("unread"))
      );
      const isGroup = displayName.includes(",") || Boolean(el.querySelector("[data-e2e-group-avatar]"));
      const avImg = el.querySelector(
        'mws-avatar img[src], mw-avatar img[src], [data-e2e-avatar] img[src], img[src*="googleusercontent.com"], img[src*="messages.google.com"], img[src^="blob:"]'
      );
      const avatarSrc = (avImg && avImg.getAttribute("src")) || "";
      out.push({
        conversation_id: cid,
        display_name: displayName,
        snippet,
        unread_count: unread ? 1 : 0,
        is_group: isGroup,
        avatar_src: avatarSrc,
      });
      if (out.length >= maxItems) break;
    }
    return out;
  }

  if (action === "scrape_gmessages_messages") {
    const maxCount = Number(args.max_count || 100);
    const fetchMedia = Boolean(args.fetch_media);
    const nodes = Array.from(document.querySelectorAll("mws-message-wrapper, mw-message-wrapper, [data-e2e-message-wrapper]"));
    const out = [];
    for (const el of nodes.slice(-maxCount)) {
      const mid = el.getAttribute("msg-id") || el.getAttribute("data-e2e-message-id") || el.id || "";
      const isOutgoing =
        el.getAttribute("is-outgoing") === "true" ||
        Boolean(el.querySelector('[data-e2e-is-outgoing="true"], .outgoing, mws-message-status-row'));
      const textNodes = Array.from(
        el.querySelectorAll("mws-text-message-part, [data-e2e-message-text], .text-msg-content, .text-msg")
      );
      let text = textNodes.map((n) => (n.innerText || "").trim()).filter(Boolean).join("\n");
      if (!text) {
        const msgPart = el.querySelector(".msg-part, .message-content");
        if (msgPart) text = (msgPart.innerText || "").trim();
      }
      const senderEl = el.querySelector("[data-e2e-sender-name], .sender-name, .sender");
      const senderName = (senderEl && senderEl.innerText.trim()) || (isOutgoing ? "Me" : "");
      const senderAvEl = !isOutgoing
        ? el.querySelector('mws-avatar img[src], mw-avatar img[src], img[src*="googleusercontent.com/a/"]')
        : null;
      const senderAvatarSrc = (senderAvEl && senderAvEl.getAttribute("src")) || "";
      const timeEl = el.querySelector("[data-e2e-message-timestamp], .timestamp, time, mws-relative-timestamp");
      const tsStr =
        (timeEl && (timeEl.getAttribute("datetime") || timeEl.getAttribute("aria-label") || timeEl.innerText.trim())) || "";
      const aria = el.getAttribute("aria-label") || "";
      const isRcs = /rcs|encrypted|read|delivered/i.test(aria);

      const reactions = [];
      el.querySelectorAll("[data-e2e-reaction-badge], .reaction-badge").forEach((rx) => {
        const rtxt = (rx.innerText || "").trim();
        if (rtxt) reactions.push({ emoji: rtxt, count: 1 });
      });

      const attachments = [];
      const mediaEls = el.querySelectorAll('img[src^="blob:"], img[src*="messages.google.com"], video[src], audio[src]');
      let aIdx = 0;
      for (const mEl of mediaEls) {
        const src = mEl.getAttribute("src") || "";
        if (!src || src.includes("avatar") || src.includes("googleusercontent.com/a/")) continue;
        const entry = {
          index: aIdx++,
          name: mEl.getAttribute("alt") || "mms_" + aIdx,
          content_type: mEl.tagName === "VIDEO" ? "video/mp4" : mEl.tagName === "AUDIO" ? "audio/mpeg" : "image/jpeg",
          b64: "",
        };
        if (fetchMedia) {
          try {
            const resp = await fetch(src);
            const ct = resp.headers.get("content-type");
            if (ct) entry.content_type = ct.split(";")[0].trim();
            const buf = await resp.arrayBuffer();
            if (buf.byteLength > 0 && buf.byteLength < 15 * 1024 * 1024) {
              const bytes = new Uint8Array(buf);
              let bin = "";
              for (let i = 0; i < bytes.length; i += 8192) {
                bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
              }
              entry.b64 = btoa(bin);
            }
          } catch (_) {}
        }
        attachments.push(entry);
      }

      if (!text && !attachments.length) continue;
      out.push({
        message_id: mid,
        is_outgoing: isOutgoing,
        sender_name: senderName,
        sender_avatar_src: senderAvatarSrc,
        text,
        timestamp_str: tsStr,
        is_rcs: isRcs,
        reactions,
        attachments,
      });
    }
    return out;
  }

  return { ok: false, error: `Unknown bundled page action: ${action}` };
}
