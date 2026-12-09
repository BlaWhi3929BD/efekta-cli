// Efekta Bridge - Content Module: Core utilities, shared state & Voice Engine bridge
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = (window.__efekta = window.__efekta || {});
  E.state = {
    elementRegistry: new Map(),
    idToTextMap: new Map(),
    batchElementSnapshot: new Map(),
    batchTextSnapshot: new Map(),
    inBatchExecution: false,
    lastKnownTabUrl: "",
    lastOpenedGapEl: null
  };

  const EVT_IN = "efekta:in";
  const EVT_OUT = "efekta:out";

  function sanitizeUrl(rawUrl) {
    if (!rawUrl) return "";
    try {
      const u = new URL(String(rawUrl));
      for (const key of Array.from(u.searchParams.keys())) {
        if (/^(token|access_token|id_token|jwt|code|auth|session|sig|signature)$/i.test(key)) {
          u.searchParams.set(key, "[REDACTED]");
        }
      }
      return u.toString();
    } catch (_) {
      return String(rawUrl).split("?")[0];
    }
  }

  function isStudyPlayerFrame() {
    try {
      const host = (window.location && window.location.hostname ? window.location.hostname : "").toLowerCase();
      return host === "study.better.efekta.com" || host.endsWith(".study.better.efekta.com");
    } catch (_) {
      return false;
    }
  }

  // Fallback injection ONLY on study player frames, and ONLY if manifest world: "MAIN" didn't already load injected.js
  function injectPageScriptFallback() {
    if (!isStudyPlayerFrame()) return;
    setTimeout(() => {
      callVoiceBridge({ type: "hello" }, 300).then((res) => {
        if (res && res.ok) return;
        try {
          const script = document.createElement("script");
          script.src = chrome.runtime.getURL("injected.js");
          script.onload = () => script.remove();
          script.onerror = () => script.remove();
          (document.head || document.documentElement).appendChild(script);
        } catch (_) {}
      });
    }, 150);
  }

  function getClassName(el) {
    if (!el) return "";
    if (typeof el.className === "string") return el.className;
    if (el.getAttribute) return el.getAttribute("class") || "";
    return "";
  }

  function getClassTokens(clsOrEl) {
    const raw = typeof clsOrEl === "string" ? clsOrEl : getClassName(clsOrEl);
    return String(raw || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  function hasClassToken(clsOrEl, reOrToken) {
    const tokens = getClassTokens(clsOrEl);
    if (typeof reOrToken === "string") {
      return tokens.includes(reOrToken.toLowerCase());
    }
    return tokens.some((tok) => reOrToken.test(tok));
  }

  function isCorrectClass(clsOrEl) {
    return !isIncorrectClass(clsOrEl) && hasClassToken(clsOrEl, /(?:^|[-_])correct(?:$|[-_])/);
  }

  function isIncorrectClass(clsOrEl) {
    return hasClassToken(clsOrEl, /(?:^|[-_])incorrect(?:$|[-_])/);
  }

  function isDisabledClass(clsOrEl) {
    // "mat-mdc-tooltip-disabled" only means "no tooltip", NOT "control disabled"
    return getClassTokens(clsOrEl).some(
      (tok) => tok !== "mat-mdc-tooltip-disabled" && /(?:^|[-_])disabled(?:$|[-_])/.test(tok)
    );
  }

  // Register frame with background service so commands can be routed directly to iframes,
  // and send a lightweight 5s keepalive ping from HTTPS tabs so MV3 event pages stay connected.
  try {
    const isTop = window === window.top;
    let keepaliveTimer = null;
    const registerFrame = (type) => {
      try {
        chrome.runtime.sendMessage({
          type,
          url: sanitizeUrl(window.location.href),
          isTop,
          isLessonPlayer: !isTop && isStudyPlayerFrame()
        });
      } catch (e) {
        if (keepaliveTimer && e && /context invalidated/i.test(String(e.message || e))) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
      }
    };
    registerFrame("FRAME_REGISTER");
    if (window.location && window.location.protocol === "https:" && typeof setInterval === "function") {
      keepaliveTimer = setInterval(() => registerFrame("FRAME_PING"), 5000);
    }
  } catch (_) {}


  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Send a request to MAIN-world injected.js over CustomEvent JSON bridge
  let voiceReqSeq = 0;
  function callVoiceBridge(payload, timeoutMs = 4000) {
    return new Promise((resolve) => {
      const reqId = `vreq-${Date.now()}-${++voiceReqSeq}`;
      let done = false;
      const onOut = (ev) => {
        if (done) return;
        let data = null;
        try {
          data = JSON.parse(String(ev.detail || ""));
        } catch (_) {
          return;
        }
        if (!data || data.reqId !== reqId) return;
        done = true;
        document.removeEventListener(EVT_OUT, onOut);
        clearTimeout(timer);
        resolve(data);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        document.removeEventListener(EVT_OUT, onOut);
        resolve({ ok: false, error: "Voice bridge timeout" });
      }, timeoutMs);

      document.addEventListener(EVT_OUT, onOut);
      try {
        document.dispatchEvent(
          new CustomEvent(EVT_IN, {
            detail: JSON.stringify(Object.assign({}, payload, { reqId }))
          })
        );
      } catch (e) {
        done = true;
        document.removeEventListener(EVT_OUT, onOut);
        clearTimeout(timer);
        resolve({ ok: false, error: (e && e.message) || String(e) });
      }
    });
  }
  injectPageScriptFallback();


  Object.assign(E, {
    sanitizeUrl,
    isStudyPlayerFrame,
    getClassName,
    getClassTokens,
    hasClassToken,
    isCorrectClass,
    isIncorrectClass,
    isDisabledClass,
    sleep,
    callVoiceBridge
  });
})();
