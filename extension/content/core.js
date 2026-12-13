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
    lastOpenedGapEl: null,
    humanize: null,
    humanizeDeadline: 0,
    humanizeTimeScale: 1,
    humanizeStats: null
  };

  const HUMANIZE_PROFILES = {
    fast: {
      level: "fast",
      scale: 0.55,
      videoRate: 1.5,
      clickHoldMs: [40, 95],
      preActionMs: [450, 1100],
      betweenItemsMs: [350, 850],
      afterWrongMs: [450, 950],
      beforeNextMs: [350, 800],
      readBaseMs: [700, 1400],
      readPerWordMs: 22,
      readMaxMs: 5500,
      scrollSteps: [2, 3],
      scrollPauseMs: [350, 750],
      typeCharMs: [28, 68],
      typePunctMs: [120, 260],
      typeParaMs: [600, 1200],
      typoProb: 0.006,
      microBreakProb: 0.14,
      microBreakMs: [1500, 3200],
      noiseRetryMs: [800, 1600],
      drillBetweenMs: [700, 1400],
      chunkBudgetMs: 165000
    },
    normal: {
      level: "normal",
      scale: 1.0,
      videoRate: 1.25,
      clickHoldMs: [55, 140],
      preActionMs: [900, 2200],
      betweenItemsMs: [650, 1550],
      afterWrongMs: [850, 1750],
      beforeNextMs: [600, 1450],
      readBaseMs: [1200, 2400],
      readPerWordMs: 38,
      readMaxMs: 10500,
      scrollSteps: [2, 4],
      scrollPauseMs: [650, 1450],
      typeCharMs: [48, 120],
      typePunctMs: [220, 500],
      typeParaMs: [1100, 2300],
      typoProb: 0.012,
      microBreakProb: 0.18,
      microBreakMs: [2800, 6200],
      noiseRetryMs: [1500, 2900],
      drillBetweenMs: [1200, 2400],
      chunkBudgetMs: 175000
    },
    slow: {
      level: "slow",
      scale: 1.65,
      videoRate: 1.0,
      clickHoldMs: [75, 185],
      preActionMs: [1600, 3600],
      betweenItemsMs: [1100, 2600],
      afterWrongMs: [1400, 2900],
      beforeNextMs: [1000, 2400],
      readBaseMs: [2000, 4000],
      readPerWordMs: 60,
      readMaxMs: 16000,
      scrollSteps: [3, 5],
      scrollPauseMs: [1000, 2100],
      typeCharMs: [75, 175],
      typePunctMs: [350, 800],
      typeParaMs: [1800, 3800],
      typoProb: 0.018,
      microBreakProb: 0.24,
      microBreakMs: [4500, 9500],
      noiseRetryMs: [2200, 4200],
      drillBetweenMs: [1800, 3500],
      chunkBudgetMs: 180000
    }
  };

  function parseHumanizeSpec(spec = "") {
    const tokens = String(spec || "").trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i].toLowerCase();
      const eqMatch = tok.match(/^(?:--)?humanize(?:=|:)(fast|normal|slow)$/);
      if (eqMatch) {
        return Object.assign({}, HUMANIZE_PROFILES[eqMatch[1]]);
      }
      if (tok === "--humanize" || tok === "humanize") {
        const next = (tokens[i + 1] || "").toLowerCase();
        if (next === "fast" || next === "normal" || next === "slow") {
          return Object.assign({}, HUMANIZE_PROFILES[next]);
        }
        return Object.assign({}, HUMANIZE_PROFILES.normal);
      }
    }
    return null;
  }

  function getHumanizeConfig() {
    return E.state.humanize || null;
  }

  function humanGaussian() {
    let u = 0;
    let v = 0;
    while (u <= 1e-7) u = Math.random();
    while (v <= 1e-7) v = Math.random();
    const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    return Math.max(-2.2, Math.min(2.2, z));
  }

  function humanScaleMs(rawMs) {
    const rawScale = Number(E.state.humanizeTimeScale);
    const ts = Number.isFinite(rawScale) && rawScale >= 0 ? rawScale : 1;
    return Math.max(0, Math.round(rawMs * ts));
  }

  // Right-skewed human timing distribution inside [minMs, maxMs] (most actions near lower-middle, occasional slower tail)
  function humanRangeMs(minMs, maxMs) {
    const lo = Math.max(0, Number(minMs) || 0);
    const hi = Math.max(lo, Number(maxMs) || lo);
    if (hi <= lo) return humanScaleMs(lo);
    const z = humanGaussian();
    const norm = Math.max(0, Math.min(1, (z + 2.2) / 4.4));
    // Skew slightly right: t^1.35 concentrates most samples in lower-mid while allowing natural longer pauses
    const skewed = Math.pow(norm, 1.35);
    return humanScaleMs(lo + (hi - lo) * skewed);
  }

  function countWordsSimple(text) {
    const s = String(text || "").trim();
    if (!s) return 0;
    return s.split(/\s+/).filter(Boolean).length;
  }

  async function humanPause(kind, extraText = "") {
    const cfg = E.state.humanize;
    if (!cfg) return 0;

    const words = typeof extraText === "number" ? extraText : countWordsSimple(extraText);
    let rawMs = 0;

    switch (kind) {
      case "pre_action": {
        const base = humanRangeMs(cfg.preActionMs[0], cfg.preActionMs[1]);
        const wordBonus = humanScaleMs(Math.min(1800, words * 18) * cfg.scale);
        rawMs = base + wordBonus;
        break;
      }
      case "between_items":
        rawMs = humanRangeMs(cfg.betweenItemsMs[0], cfg.betweenItemsMs[1]);
        break;
      case "between_tokens":
        rawMs = humanRangeMs(cfg.betweenItemsMs[0] * 0.45, cfg.betweenItemsMs[1] * 0.55);
        break;
      case "after_wrong":
        rawMs = humanRangeMs(cfg.afterWrongMs[0], cfg.afterWrongMs[1]);
        break;
      case "before_next":
        rawMs = humanRangeMs(cfg.beforeNextMs[0], cfg.beforeNextMs[1]);
        break;
      case "step_skip":
        rawMs = humanRangeMs(cfg.beforeNextMs[0] * 1.2, cfg.beforeNextMs[1] * 1.45);
        break;
      case "read": {
        const base = humanRangeMs(cfg.readBaseMs[0], cfg.readBaseMs[1]);
        const perWord = humanScaleMs(words * cfg.readPerWordMs);
        const cap = humanScaleMs(cfg.readMaxMs);
        rawMs = Math.min(cap, base + perWord);
        break;
      }
      case "noise_retry":
        rawMs = humanRangeMs(cfg.noiseRetryMs[0], cfg.noiseRetryMs[1]);
        break;
      case "drill_between":
        rawMs = humanRangeMs(cfg.drillBetweenMs[0], cfg.drillBetweenMs[1]);
        break;
      case "micro_break":
        if (Math.random() >= cfg.microBreakProb) return 0;
        rawMs = humanRangeMs(cfg.microBreakMs[0], cfg.microBreakMs[1]);
        break;
      default:
        rawMs = humanRangeMs(cfg.betweenItemsMs[0], cfg.betweenItemsMs[1]);
        break;
    }

    if (E.state.humanizeDeadline > 0 && Date.now() >= E.state.humanizeDeadline) {
      rawMs = Math.min(rawMs, humanScaleMs(160));
    }

    if (E.state.humanizeStats) {
      E.state.humanizeStats.pauses = (E.state.humanizeStats.pauses || 0) + 1;
      E.state.humanizeStats.totalPauseMs = (E.state.humanizeStats.totalPauseMs || 0) + rawMs;
    }
    if (rawMs > 0) await sleep(rawMs);
    return rawMs;
  }

  function humanShuffle(arr) {
    if (!E.state.humanize || !Array.isArray(arr) || arr.length <= 1) return arr;
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    if (E.state.humanizeStats) {
      E.state.humanizeStats.shuffles = (E.state.humanizeStats.shuffles || 0) + 1;
    }
    return copy;
  }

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
    HUMANIZE_PROFILES,
    parseHumanizeSpec,
    getHumanizeConfig,
    humanGaussian,
    humanScaleMs,
    humanRangeMs,
    humanPause,
    humanShuffle,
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
