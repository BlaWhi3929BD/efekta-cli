// Efekta Bridge - Content Script (Turbo Engine v3.0 + Voice Engine v3.0)
(function () {
  if (window.__efekta_content_active_instance) return;
  window.__efekta_content_active_instance = true;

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

  const elementRegistry = new Map();
  const idToTextMap = new Map();
  // Batch-level snapshot preserved across same-screen subcommands in a single batch call
  const batchElementSnapshot = new Map();
  const batchTextSnapshot = new Map();
  let inBatchExecution = false;
  let lastKnownTabUrl = "";
  let commandQueue = Promise.resolve();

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

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return false;
      const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      const style = win.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  // Extract clean human-visible text without screen-reader duplicates (.cdk-visually-hidden),
  // hidden gap sizing placeholders, or icon ligatures
  function cleanText(el) {
    if (!el) return "";
    const hiddenSelector =
      ".cdk-visually-hidden, .sr-only, .visually-hidden, .screen-reader-overview, [hidden], .longest-option, ef-icon, mat-icon, svg, script, style";
    let raw = "";
    try {
      const doc = el.ownerDocument || document;
      const win = doc.defaultView || window;
      const walker = doc.createTreeWalker(
        el,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            const p = node.parentElement;
            if (!p) return NodeFilter.FILTER_ACCEPT;
            if (p.closest && p.closest(hiddenSelector)) {
              return NodeFilter.FILTER_REJECT;
            }
            try {
              const st = win.getComputedStyle(p);
              if (
                st &&
                (st.display === "none" ||
                  st.visibility === "hidden" ||
                  parseFloat(st.opacity) === 0)
              ) {
                return NodeFilter.FILTER_REJECT;
              }
            } catch (_) {}
            return NodeFilter.FILTER_ACCEPT;
          }
        }
      );
      const parts = [];
      let cur = walker.nextNode();
      while (cur) {
        const val = (cur.nodeValue || "").trim();
        if (val) parts.push(val);
        cur = walker.nextNode();
      }
      raw = parts.join(" ");
    } catch (_) {
      raw = el.innerText || el.textContent || "";
    }

    if (!raw) {
      raw =
        el.value ||
        el.getAttribute("aria-label") ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        "";
    }

    raw = String(raw).trim().replace(/\s+/g, " ");

    // Deduplicate repeated halves caused by nested aria spans (e.g. "stress stress" -> "stress")
    const words = raw.split(" ");
    if (words.length >= 2 && words.length % 2 === 0) {
      const half = words.length / 2;
      const firstHalf = words.slice(0, half).join(" ");
      const secondHalf = words.slice(half).join(" ");
      if (firstHalf.toLowerCase() === secondHalf.toLowerCase()) {
        raw = firstHalf;
      }
    }
    return raw;
  }

  const NEXT_BTN_TEXT_RE =
    /^(next|start next step|continue|submit|check|proceed|done|finish|start lesson|try again|back to lesson overview|return to unit overview|generate feedback|далее|продолжить|проверить|готово)$/i;
  const CHECK_SUBMIT_RE = /\b(check|submit|проверить)\b/i;

  // Lightweight zero-mutation DOM probe for hot polling loops (avoids full inspectState() layout thrashing)
  function probeFastStatus(docs) {
    docs = docs || getAllDocs();
    let nextEl = null;
    let isCheck = false;
    let hasIncorrectFeedback = false;

    for (const doc of docs) {
      const btns = Array.from(
        doc.querySelectorAll(
          "button.next-task-button, button.check-task-button, button.self-evaluation-submit, button, [role='button']"
        )
      );
      for (const b of btns) {
        if (!isVisible(b)) continue;
        const cls = getClassName(b).toLowerCase();
        if (
          b.disabled === true ||
          b.getAttribute("aria-disabled") === "true" ||
          isDisabledClass(cls) ||
          cls.includes("no-pointer")
        ) {
          continue;
        }
        if (cls.includes("target-word") || cls.includes("word") || cls.includes("flip-btn")) {
          continue;
        }
        const txt = cleanText(b);
        if (
          cls.includes("next-task-button") ||
          cls.includes("self-evaluation-submit") ||
          NEXT_BTN_TEXT_RE.test(txt)
        ) {
          nextEl = b;
          isCheck = CHECK_SUBMIT_RE.test(txt);
          break;
        }
      }
      if (nextEl) break;
    }

    for (const doc of docs) {
      const fb = Array.from(
        doc.querySelectorAll("[class*='feedback'], [class*=' result'], [role='alert']")
      );
      for (const f of fb) {
        if (!isVisible(f)) continue;
        const fCls = getClassName(f).toLowerCase();
        if (
          isIncorrectClass(fCls) ||
          hasClassToken(fCls, /(?:^|[-_])(wrong|error)(?:$|[-_])/)
        ) {
          hasIncorrectFeedback = true;
          break;
        }
      }
      if (hasIncorrectFeedback) break;
    }

    return {
      canProceed: !!nextEl,
      canAdvance: !!nextEl && !isCheck && !hasIncorrectFeedback,
      hasCheckBtn: !!nextEl && isCheck,
      checkBtnEl: nextEl && isCheck ? nextEl : null,
      nextEl,
      hasIncorrectFeedback
    };
  }

  // Wait automatically until Efekta's transient UI locks (.locked, .item-disabled, card cooldown) clear
  async function waitUntilUnlocked(maxWaitMs = 1600) {
    const start = Date.now();
    const docs = getAllDocs();
    while (Date.now() - start < maxWaitMs) {
      let busy = false;
      for (const doc of docs) {
        const lockNodes = Array.from(
          doc.querySelectorAll(
            ".locked, .item-disabled, .matching-option-wp.disabled, .matching-option-wp.incorrect"
          )
        );
        if (lockNodes.some(isVisible)) {
          busy = true;
          break;
        }
      }
      if (!busy) return true;
      await sleep(25);
    }
    return false;
  }

  // Auto-dismiss transient "Okay, got it" activity instruction overlays
  async function dismissOverlaysIfPresent() {
    const docs = getAllDocs();
    for (const doc of docs) {
      const buttons = Array.from(doc.querySelectorAll("button")).filter(isVisible);
      const gotIt = buttons.find((b) => /^(okay,\s*got it|got it|ok,\s*got it)$/i.test(cleanText(b)));
      if (gotIt) {
        await simulateClick(gotIt);
        await sleep(120);
        return true;
      }
    }
    return false;
  }

  // Dispatch realistic single click (pierces shadow DOM and ef-lesson-overview-step)
  async function simulateClick(rawEl) {
    if (!rawEl) return false;
    let el = rawEl;
    if (rawEl.shadowRoot) {
      const shadowBtn = rawEl.shadowRoot.querySelector(
        'button, a, [role="button"], div, span'
      );
      if (shadowBtn) el = shadowBtn;
    } else if (rawEl.tagName && /^(ef-|app-|ui-)/i.test(rawEl.tagName)) {
      // For Angular custom elements without shadow DOM, target inner clickable element
      const innerTarget = rawEl.querySelector(
        '.content, .step, button, a, [role="button"], ef-lesson-overview-step-info'
      );
      if (innerTarget) el = innerTarget;
    }

    try {
      el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
    } catch (_) {}

    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    const PEvent = win.PointerEvent || PointerEvent;
    const MEvent = win.MouseEvent || MouseEvent;

    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    const doc = el.ownerDocument || document;
    let hitEl = el;
    try {
      if (typeof doc.elementFromPoint === "function") {
        const topEl = doc.elementFromPoint(x, y);
        if (topEl && (topEl === el || el.contains(topEl) || topEl.contains(el))) {
          hitEl = topEl;
        }
      }
    } catch (_) {}

    const baseInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: x,
      clientY: y,
      screenX: x + (win.screenX || 0),
      screenY: y + (win.screenY || 0),
      button: 0,
      buttons: 1,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse"
    };

    hitEl.dispatchEvent(new PEvent("pointerover", baseInit));
    hitEl.dispatchEvent(new PEvent("pointerenter", { ...baseInit, bubbles: false }));
    hitEl.dispatchEvent(new MEvent("mouseover", baseInit));
    hitEl.dispatchEvent(new MEvent("mouseenter", { ...baseInit, bubbles: false }));
    hitEl.dispatchEvent(new PEvent("pointerdown", baseInit));
    hitEl.dispatchEvent(new MEvent("mousedown", baseInit));

    if (typeof hitEl.focus === "function") {
      try {
        hitEl.focus({ preventScroll: true });
      } catch (_) {}
    }

    await sleep(20);

    const upInit = { ...baseInit, buttons: 0 };
    hitEl.dispatchEvent(new PEvent("pointerup", upInit));
    hitEl.dispatchEvent(new MEvent("mouseup", upInit));

    const targetToClick =
      el && (el.tagName === "BUTTON" || el.tagName === "INPUT" || el.getAttribute("role") === "button" || el.hasAttribute("data-efekta-id"))
        ? el
        : (hitEl || el);

    // EXACTLY ONE click: a second click would toggle selectable cards (matching/multi-select) straight back off
    if (typeof targetToClick.click === "function") {
      targetToClick.click();
    } else {
      targetToClick.dispatchEvent(new MEvent("click", upInit));
    }

    return true;
  }

  // Simulate Drag and Drop across HTML5 DnD, @dnd-kit (Pointer), and react-beautiful-dnd (Mouse)
  async function simulateDragAndDrop(sourceEl, targetEl) {
    if (!sourceEl || !targetEl) return false;

    // Special handling for Angular CDK sortable list items via accessibility keyboard controls
    try {
      const isCdkSortItem = (el) =>
        el &&
        (el.tagName === "EF-SEQUENCING-SORT-COLUMN-ITEM" ||
          (el.closest && el.closest("ef-sequencing-sort-column-item, .cdk-drop-list")));
      if (isCdkSortItem(sourceEl) && isCdkSortItem(targetEl)) {
        const srcId = sourceEl.getAttribute("data-efekta-id") || "";
        const dstId = targetEl.getAttribute("data-efekta-id") || "";
        if (srcId && dstId) {
          const r = await callVoiceBridge(
            {
              type: "cdkSort",
              srcId,
              dstId
            },
            500
          );
          if (r && r.ok && r.result) {
            await sleep(60);
            return true;
          }
        }
      }
    } catch (_) {}

    try {
      sourceEl.scrollIntoView({ behavior: "instant", block: "center" });
      targetEl.scrollIntoView({ behavior: "instant", block: "center" });
    } catch (_) {}

    await sleep(10);

    const srcRect = sourceEl.getBoundingClientRect();
    const dstRect = targetEl.getBoundingClientRect();

    const startX = srcRect.left + srcRect.width / 2;
    const startY = srcRect.top + srcRect.height / 2;
    const endX = dstRect.left + dstRect.width / 2;
    const endY = dstRect.top + dstRect.height / 2;

    const win = (sourceEl.ownerDocument && sourceEl.ownerDocument.defaultView) || window;
    const doc = sourceEl.ownerDocument || document;
    const PEvent = win.PointerEvent || PointerEvent;
    const MEvent = win.MouseEvent || MouseEvent;
    const DEvent = (typeof win.DragEvent === "function" && win.DragEvent) || (typeof DragEvent === "function" ? DragEvent : null);

    const downInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: startX,
      clientY: startY,
      screenX: startX + (win.screenX || 0),
      screenY: startY + (win.screenY || 0),
      button: 0,
      buttons: 1,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse"
    };

    sourceEl.dispatchEvent(new PEvent("pointerover", downInit));
    sourceEl.dispatchEvent(new MEvent("mouseover", downInit));
    sourceEl.dispatchEvent(new PEvent("pointerdown", downInit));
    sourceEl.dispatchEvent(new MEvent("mousedown", downInit));

    let dataTransfer = null;
    try {
      if (DEvent && typeof DataTransfer === "function") {
        dataTransfer = new DataTransfer();
        const text = cleanText(sourceEl);
        dataTransfer.setData("text/plain", text);
        sourceEl.dispatchEvent(
          new DEvent("dragstart", {
            bubbles: true,
            cancelable: true,
            composed: true,
            dataTransfer,
            clientX: startX,
            clientY: startY
          })
        );
      }
    } catch (_) {}

    await sleep(40);

    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      const curX = startX + ((endX - startX) * i) / steps;
      const curY = startY + ((endY - startY) * i) / steps;
      const moveInit = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: win,
        clientX: curX,
        clientY: curY,
        screenX: curX + (win.screenX || 0),
        screenY: curY + (win.screenY || 0),
        button: 0,
        buttons: 1,
        isPrimary: true,
        pointerId: 1,
        pointerType: "mouse"
      };

      const hoverEl = doc.elementFromPoint(curX, curY) || targetEl;
      hoverEl.dispatchEvent(new PEvent("pointermove", moveInit));
      hoverEl.dispatchEvent(new MEvent("mousemove", moveInit));
      doc.dispatchEvent(new PEvent("pointermove", moveInit));
      doc.dispatchEvent(new MEvent("mousemove", moveInit));
      if (win && typeof win.dispatchEvent === "function") {
        win.dispatchEvent(new PEvent("pointermove", moveInit));
        win.dispatchEvent(new MEvent("mousemove", moveInit));
      }

      if (dataTransfer && DEvent) {
        if (i === steps - 1) {
          targetEl.dispatchEvent(
            new DEvent("dragenter", {
              bubbles: true,
              cancelable: true,
              composed: true,
              dataTransfer,
              clientX: curX,
              clientY: curY
            })
          );
        }
        targetEl.dispatchEvent(
          new DEvent("dragover", {
            bubbles: true,
            cancelable: true,
            composed: true,
            dataTransfer,
            clientX: curX,
            clientY: curY
          })
        );
      }
      await sleep(25);
    }

    if (dataTransfer && DEvent) {
      targetEl.dispatchEvent(
        new DEvent("drop", {
          bubbles: true,
          cancelable: true,
          composed: true,
          dataTransfer,
          clientX: endX,
          clientY: endY
        })
      );
    }

    const upInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: win,
      clientX: endX,
      clientY: endY,
      screenX: endX + (win.screenX || 0),
      screenY: endY + (win.screenY || 0),
      button: 0,
      buttons: 0,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse"
    };

    targetEl.dispatchEvent(new PEvent("pointerup", upInit));
    targetEl.dispatchEvent(new MEvent("mouseup", upInit));
    doc.dispatchEvent(new PEvent("pointerup", upInit));
    doc.dispatchEvent(new MEvent("mouseup", upInit));
    win.dispatchEvent(new PEvent("pointerup", upInit));
    win.dispatchEvent(new MEvent("mouseup", upInit));

    if (dataTransfer && DEvent) {
      sourceEl.dispatchEvent(
        new DEvent("dragend", {
          bubbles: true,
          cancelable: true,
          composed: true,
          dataTransfer,
          clientX: endX,
          clientY: endY
        })
      );
    }

    return true;
  }

  // React/Angular compatible controlled input value setter
  function setNativeValue(el, value) {
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    let proto = null;
    if (tag === "input") proto = win.HTMLInputElement ? win.HTMLInputElement.prototype : null;
    else if (tag === "textarea") proto = win.HTMLTextAreaElement ? win.HTMLTextAreaElement.prototype : null;
    else if (tag === "select") proto = win.HTMLSelectElement ? win.HTMLSelectElement.prototype : null;

    if (proto) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      if (descriptor && descriptor.set) {
        descriptor.set.call(el, value);
      }
    }
    el.value = value;
  }

  // Simulate text typing compatible with React/Angular and contenteditable blanks.
  // Fast-paths long essay inputs (>30 chars) in <50ms so 120-word writing tasks never time out!
  async function simulateType(el, text, delayMs = 6) {
    if (!el) return false;
    await dismissOverlaysIfPresent();
    await simulateClick(el);
    try {
      el.focus();
    } catch (_) {}

    const str = String(text || "");
    const isContentEditable =
      el.isContentEditable || el.getAttribute("contenteditable") === "true";

    if (isContentEditable) {
      el.textContent = "";
      el.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })
      );
      if (str.length > 35) {
        el.textContent = str;
        el.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            cancelable: false,
            inputType: "insertText",
            data: str
          })
        );
      } else {
        for (const ch of str) {
          el.dispatchEvent(
            new KeyboardEvent("keydown", { key: ch, bubbles: true, cancelable: true })
          );
          el.textContent += ch;
          el.dispatchEvent(
            new InputEvent("input", {
              bubbles: true,
              cancelable: false,
              inputType: "insertText",
              data: ch
            })
          );
          el.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
          if (delayMs > 0) await sleep(delayMs);
        }
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    setNativeValue(el, "");
    el.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })
    );

    if (str.length > 50) {
      setNativeValue(el, str);
      el.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: str
        })
      );
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertText",
          data: str
        })
      );
      el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      el.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));

      try {
        const efId = el.getAttribute("data-efekta-id") || "";
        await callVoiceBridge({
          type: "triggerZoneInput",
          efId
        });
      } catch (_) {}
      await sleep(60);
      return true;
    }

    const stepDelay = delayMs || 4;
    let current = "";
    for (const ch of str) {
      current += ch;
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: ch, bubbles: true, cancelable: true })
      );
      el.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: ch
        })
      );
      setNativeValue(el, current);
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertText",
          data: ch
        })
      );
      el.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
      if (stepDelay > 0) await sleep(stepDelay);
    }
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));
    return true;
  }

  // Simulate pressing a special key (Enter, Backspace, Escape, Tab, Space, Arrow*)
  async function simulateKeyPress(targetSpec, key) {
    const el =
      (targetSpec ? resolveElement(targetSpec) : null) ||
      document.activeElement ||
      document.body;
    const keyMap = {
      enter: { key: "Enter", code: "Enter", keyCode: 13 },
      escape: { key: "Escape", code: "Escape", keyCode: 27 },
      esc: { key: "Escape", code: "Escape", keyCode: 27 },
      backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
      tab: { key: "Tab", code: "Tab", keyCode: 9 },
      space: { key: " ", code: "Space", keyCode: 32 },
      arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
      arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
      arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
      arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 }
    };
    const keyStr = String(key || "Enter");
    const info = keyMap[keyStr.toLowerCase()] || { key: keyStr, code: keyStr, keyCode: keyStr.charCodeAt(0) || 0 };
    const init = {
      key: info.key,
      code: info.code,
      keyCode: info.keyCode,
      which: info.keyCode,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keypress", init));
    await sleep(10);
    el.dispatchEvent(new KeyboardEvent("keyup", init));
    return true;
  }

  // Gather all accessible documents (top-level window + same-origin iframes)
  function getAllDocs() {
    const docs = [document];
    try {
      const iframes = Array.from(document.querySelectorAll("iframe"));
      for (const frame of iframes) {
        try {
          if (frame.contentDocument && frame.contentDocument.body) {
            docs.push(frame.contentDocument);
          }
        } catch (_) {}
      }
    } catch (_) {}
    return docs;
  }

  function findInteractiveByText(needleRaw) {
    if (!needleRaw) return null;
    const needle = needleRaw.trim().toLowerCase();
    if (!needle) return null;
    const docs = getAllDocs();
    const sel =
      "button, [role='button'], .matching-option-wp, .drawer-option, ef-lesson-overview-step, a, label, li, div, span";
    for (const doc of docs) {
      const candidates = Array.from(doc.querySelectorAll(sel)).filter(isVisible);
      const exact = candidates.find((e) => cleanText(e).toLowerCase() === needle);
      if (exact) return exact;
      const partial = candidates.find((e) => cleanText(e).toLowerCase().includes(needle));
      if (partial) return partial;
    }
    return null;
  }

  // Resolve element by virtual ID, batch snapshot, saved ID text snapshot, data-efekta-id, coordinates "x,y", CSS selector, or text
  function resolveElement(target) {
    if (!target) return null;

    function isConnectedNode(el) {
      return (
        el &&
        (el.isConnected ||
          (el.ownerDocument && el.ownerDocument.body && el.ownerDocument.body.contains(el)))
      );
    }

    function findOnce(allowSavedTextFallback) {
      // 1. If in batch execution, prefer the initial pre-batch DOM reference if still connected!
      if (inBatchExecution && batchElementSnapshot.has(target)) {
        const snapEl = batchElementSnapshot.get(target);
        if (isConnectedNode(snapEl) && isVisible(snapEl)) {
          return snapEl;
        }
      }

      if (elementRegistry.has(target)) {
        const el = elementRegistry.get(target);
        if (isConnectedNode(el)) {
          return el;
        }
      }

      const docs = getAllDocs();

      // Lookup via persistent data attribute (including shadow roots)
      const escapedTarget =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(String(target))
          : String(target).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
      for (const doc of docs) {
        try {
          const byAttr = doc.querySelector(`[data-efekta-id="${escapedTarget}"]`);
          if (byAttr && isVisible(byAttr)) return byAttr;
          const allHosts = doc.querySelectorAll("*");
          for (const host of allHosts) {
            if (host.shadowRoot) {
              const inner = host.shadowRoot.querySelector(
                `[data-efekta-id="${escapedTarget}"]`
              );
              if (inner && isVisible(inner)) return inner;
            }
          }
        } catch (_) {}
      }

      // If target was a virtual ID whose DOM element re-rendered mid-batch, match by its snapshotted clean text!
      if (allowSavedTextFallback) {
        const savedText =
          (inBatchExecution && batchTextSnapshot.get(target)) || idToTextMap.get(target);
        if (savedText) {
          const bySaved = findInteractiveByText(savedText);
          if (bySaved) return bySaved;
        }
      }

      // Coordinate lookup "x,y"
      if (typeof target === "string" && /^\d+\s*,\s*\d+$/.test(target.trim())) {
        const [x, y] = target.split(",").map((s) => Number(s.trim()));
        if (!isNaN(x) && !isNaN(y)) {
          for (const doc of docs) {
            const el = doc.elementFromPoint(x, y);
            if (el) return el;
          }
        }
      }

      // CSS selector lookup
      for (const doc of docs) {
        try {
          const bySelector = doc.querySelector(target);
          if (bySelector && isVisible(bySelector)) return bySelector;
          const allHosts = doc.querySelectorAll("*");
          for (const host of allHosts) {
            if (host.shadowRoot) {
              const inner = host.shadowRoot.querySelector(target);
              if (inner && isVisible(inner)) return inner;
            }
          }
        } catch (_) {}
      }

      // Text content match fallback
      return findInteractiveByText(target);
    }

    const firstTry = findOnce(true);
    if (firstTry) return firstTry;

    // Element not found - re-index DOM and retry
    inspectState();
    return findOnce(true);
  }

  // Extract visible media status (Video & Audio)
  function getMediaStatus() {
    const docs = getAllDocs();
    const mediaList = [];
    for (const doc of docs) {
      mediaList.push(...Array.from(doc.querySelectorAll("video")));
      mediaList.push(...Array.from(doc.querySelectorAll("audio")));
    }
    if (!mediaList.length) {
      return {
        hasVideo: false,
        hasAudio: false,
        isPlaying: false,
        paused: true,
        ended: true,
        currentTime: 0,
        duration: 0
      };
    }
    const visibleMedia = mediaList.filter((m) => {
      const src = (m.currentSrc || m.src || "").toLowerCase();
      if (src.includes("addi") || src.includes("rain.mp4")) return false;
      if (!isVisible(m)) return false;
      return true;
    });
    const candidates = visibleMedia.length ? visibleMedia : mediaList;
    const active = candidates.find((m) => !m.paused && !m.ended) || candidates[0];
    const hasVideo = candidates.some((m) => m.tagName.toLowerCase() === "video");
    const hasAudio = candidates.some((m) => m.tagName.toLowerCase() === "audio");
    return {
      hasVideo,
      hasAudio,
      paused: !!active.paused,
      ended: !!active.ended,
      currentTime: Number((active.currentTime || 0).toFixed(2)),
      duration: Number((active.duration || 0).toFixed(2)) || 0,
      isPlaying: !active.paused && !active.ended && active.currentTime > 0
    };
  }

  // Extract speaking task metadata (target phrase to pronounce, Play Audio button, progress counter)
  function extractSpeakingInfo(docs) {
    let targetPhrase = "";
    let playAudioBtn = null;
    let progressText = "";
    let isSpeakingPractice = false;

    for (const doc of docs) {
      const practiceTask = doc.querySelector("ef-speaking-practice-task");
      if (practiceTask && isVisible(practiceTask)) {
        isSpeakingPractice = true;
      }

      const wordLabels = Array.from(
        doc.querySelectorAll("ef-speaking-practice-task label.word, span.target ol li label, label.word")
      ).filter(isVisible);
      if (wordLabels.length > 0) {
        const joined = wordLabels
          .map((w) => cleanText(w))
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (joined) {
          targetPhrase = joined;
          isSpeakingPractice = true;
        }
      }

      if (!targetPhrase) {
        const targetOl = doc.querySelector("ef-speaking-practice-task span.target ol, span.target ol");
        if (targetOl && isVisible(targetOl)) {
          targetPhrase = cleanText(targetOl);
          isSpeakingPractice = true;
        }
      }

      const audioBtn = doc.querySelector(
        "ef-speaking-practice-task button.audio-btn, ef-media-short-audio-player button, button.audio-btn.with-label, button.audio-btn"
      );
      if (audioBtn && isVisible(audioBtn)) {
        playAudioBtn = audioBtn;
      }

      const heading = doc.querySelector(".question-options-heading");
      if (heading && isVisible(heading)) {
        progressText = cleanText(heading);
      }
    }

    return {
      isSpeakingPractice,
      targetPhrase,
      playAudioBtn,
      progressText
    };
  }

  // True if currently on a formal assessment / Progress Test ("Take the final test")
  // Brute-force / trial-and-error solver is strictly forbidden on progress tests to protect the score.
  function isProgressTest(docs) {
    docs = docs || getAllDocs();
    const curPath = (window.location && window.location.pathname) || "";
    const testPathRe = /\/(test-view|progress-test|final-test|test-player)\b/i;
    if (testPathRe.test(curPath)) {
      return true;
    }
    if (lastKnownTabUrl) {
      try {
        const parsedTab = new URL(lastKnownTabUrl);
        if (testPathRe.test(parsedTab.pathname || "")) {
          return true;
        }
      } catch (_) {
        if (testPathRe.test(lastKnownTabUrl)) return true;
      }
    }
    for (const doc of docs) {
      if (
        doc.querySelector(
          "ef-test-player, ef-test-header, ef-assessment-test, [class*='test-header'], [data-id*='test-player'], [data-qa*='progress-test'], [data-qa*='final-test']"
        ) ||
        /progress\s*test|final\s*test|assessment\s*test/i.test(doc.title || "")
      ) {
        return true;
      }
      // Check headers and breadcrumbs
      const headers = doc.querySelectorAll("header, .header, .lesson-header, .top-bar, .activity-bar, ef-activity-navigator, .breadcrumbs");
      for (const h of headers) {
        if (/progress\s*test|final\s*test/i.test(cleanText(h))) return true;
      }
      // Check instructions
      const instructions = doc.querySelectorAll("ef-instructions, .instructions, .task-instruction, .modal-title");
      for (const inst of instructions) {
        if (/progress\s*test|final\s*test/i.test(cleanText(inst))) return true;
      }
    }
    return false;
  }

  // Build rich, noise-free semantic page state + instant agentHint for AI agents
  function inspectState() {
    elementRegistry.clear();
    idToTextMap.clear();
    const docs = getAllDocs();
    for (const doc of docs) {
      try {
        doc
          .querySelectorAll("[data-efekta-id]")
          .forEach((n) => n.removeAttribute("data-efekta-id"));
      } catch (_) {}
    }

    const counters = {
      opt: 1,
      item: 1,
      slot: 1,
      input: 1,
      next: 1,
      skip: 1,
      act: 1,
      mic: 1,
      stage: 1,
      btn: 1
    };

    const interactiveSelectors = [
      "button",
      "[role='button']",
      "input:not([type='hidden'])",
      "textarea",
      "select",
      "[contenteditable='true']",
      "[role='radio']",
      "[role='checkbox']",
      "[role='option']",
      "[role='tab']",
      ".matching-option-wp",
      ".drawer-option",
      "ef-multiple-choice-speech-task-response-option",
      ".response-option",
      "button.selection-gap-button",
      "button.item",
      "ef-lesson-overview-step",
      "ef-activity-navigator .wp",
      "[draggable='true']",
      ".draggable",
      ".cdk-drag",
      "[cdkdrag]",
      "ef-sequencing-sort-column-item",
      "[data-rbd-draggable-id]",
      "[data-rbd-droppable-id]",
      "[data-testid]",
      "[class*='option']",
      "[class*='choice']",
      "[class*='answer-option']",
      "[class*='answer-item']",
      "[class*='card']",
      "[class*='word']",
      "[class*='chip']",
      "[class*='token']",
      "[class*='blank']",
      "[class*='gap']",
      "[class*='slot']",
      "[class*='drop']",
      "[class*='column']",
      "[class*='category']",
      "[class*='stage']",
      "[class*='step']"
    ].join(",");

    const containerBlacklistSelector = [
      ".question-options",
      ".question-options-heading",
      ".options",
      ".task-wp",
      ".contents",
      ".item-list",
      ".items-container",
      ".matching-options",
      ".drawer-options",
      ".answers-info",
      ".correct-answers-info",
      ".skipped-answers-info",
      "ef-end-of-activity-summary",
      ".summary-wp",
      ".end-of-activity-summary",
      "ef-instructions",
      "ef-matching-task",
      "ef-dynamic-renderer",
      "ef-activity-navigator",
      "ef-speaking-practice-task",
      "ef-multiple-choice-speech-task",
      ".step-overview-list",
      ".cdk-drop-list",
      "[cdkdroplist]",
      ".drop-list"
    ].join(",");

    const chromeNoiseRegex =
      /^(show subtitles|hide subtitles|mute video|unmute video|play video|pause video|1x|1\.25x|1\.5x|0\.75x|0\.5x|view activity instructions|open help menu|open hint|open calculator|more options|close|back)$/i;

    const rawSet = new Set();
    for (const doc of docs) {
      doc.querySelectorAll(interactiveSelectors).forEach((el) => rawSet.add(el));
      const pointerCandidates = doc.querySelectorAll("div, span, li, label");
      for (const node of pointerCandidates) {
        if (rawSet.has(node)) continue;
        if (node.matches && node.matches(containerBlacklistSelector)) continue;
        const r = node.getBoundingClientRect();
        if (r.width >= 20 && r.width <= 700 && r.height >= 18 && r.height <= 220) {
          try {
            const w = (node.ownerDocument && node.ownerDocument.defaultView) || window;
            if (w.getComputedStyle(node).cursor === "pointer") {
              rawSet.add(node);
            }
          } catch (_) {}
        }
      }
    }

    const rawList = Array.from(rawSet);
    const elements = [];
    const registeredNodes = new Set();

    for (const el of rawList) {
      if (registeredNodes.has(el)) continue;
      if (!isVisible(el)) continue;

      const tag = el.tagName.toLowerCase();
      if (
        tag === "body" ||
        tag === "html" ||
        tag === "head" ||
        tag === "ol" ||
        tag === "ul" ||
        tag === "form" ||
        tag === "ef-matching-option"
      ) {
        continue;
      }

      // Skip non-interactive speaking display word labels (<label class="word"> inside ef-speaking-practice-task)
      const cls = getClassName(el).toLowerCase();
      const role = (el.getAttribute("role") || "").toLowerCase();
      const testId = (el.getAttribute("data-testid") || "").toLowerCase();
      const ariaLabel = (el.getAttribute("aria-label") || "").trim();
      const rawText = cleanText(el);
      if (
        tag === "label" &&
        /\bword\b/.test(cls) &&
        el.closest &&
        el.closest("ef-speaking-practice-task, span.target")
      ) {
        continue;
      }

      // Skip known layout/wrapper containers so they never swallow child options/cards
      try {
        if (el.matches && el.matches(containerBlacklistSelector)) continue;
      } catch (_) {}

      // Skip wrapper custom elements that contain a real interactive child button/input (avoids duplicate opt-1/opt-2 & slot/input)
      if (
        tag === "ef-multiple-choice-tap-task-response-option" &&
        el.querySelector &&
        el.querySelector("button, [role='radio'], [role='checkbox']")
      ) {
        continue;
      }
      if (
        tag === "ef-gapfill-item" &&
        el.querySelector &&
        el.querySelector("input:not([type='hidden']), textarea, [contenteditable='true']")
      ) {
        continue;
      }
      if (
        cls.includes("more-options") ||
        cls.includes("column-header")
      ) {
        continue;
      }

      // Skip static non-button children inside end-of-activity summary or instructions
      if (
        el.closest &&
        el.closest(
          "ef-end-of-activity-summary, .summary-wp, .end-of-activity-summary, ef-instructions, .answers-info"
        )
      ) {
        if (tag !== "button" && role !== "button") {
          continue;
        }
      }

      // Skip already completed matching pairs
      if (
        hasClassToken(cls, "matching-option-wp") &&
        (isCorrectClass(cls) || (el.parentElement && isCorrectClass(el.parentElement)))
      ) {
        continue;
      }

      // Skip generic container divs/sections that wrap multiple interactive children
      if (tag === "div" || tag === "section" || tag === "main" || tag === "article") {
        if (
          !cls.includes("matching-option-wp") &&
          !cls.includes("drawer-option") &&
          !cls.includes("wp")
        ) {
          const childInteractives = el.querySelectorAll(
            "button, [role='button'], .matching-option-wp, .drawer-option, input, ef-lesson-overview-step"
          );
          if (childInteractives.length >= 2) {
            continue;
          }
        }
      }

      const rect = el.getBoundingClientRect();
      if (
        tag === "div" &&
        rect.width > window.innerWidth * 0.8 &&
        rect.height > window.innerHeight * 0.45 &&
        !el.getAttribute("draggable")
      ) {
        continue;
      }

      // Filter out irrelevant media player / header UI chrome
      if (
        chromeNoiseRegex.test(rawText) ||
        chromeNoiseRegex.test(ariaLabel)
      ) {
        continue;
      }

      // Skip child spans/divs if an interactive parent is already registered
      let hasRegisteredParent = false;
      let parent = el.parentElement;
      while (
        parent &&
        parent.tagName &&
        parent.tagName.toLowerCase() !== "body" &&
        parent.tagName.toLowerCase() !== "html"
      ) {
        if (registeredNodes.has(parent)) {
          const pTag = parent.tagName.toLowerCase();
          if (pTag !== "ol" && pTag !== "ul") {
            if (
              tag !== "input" &&
              tag !== "textarea" &&
              tag !== "button" &&
              !cls.includes("matching-option-wp") &&
              !cls.includes("drawer-option") &&
              tag !== "ef-multiple-choice-speech-task-response-option" &&
              !cls.includes("response-option")
            ) {
              hasRegisteredParent = true;
              break;
            }
          }
        }
        parent = parent.parentElement;
      }
      if (hasRegisteredParent) continue;

      // Classify element accurately
      let type = "button";
      let prefix = "btn";
      const lowerText = (rawText + " " + ariaLabel + " " + testId).toLowerCase();

      // 1. Top activity progress dots (ef-activity-navigator .wp)
      if (
        (el.closest && el.closest("ef-activity-navigator")) ||
        lowerText.includes("step navigation") ||
        /\bactivity\s+\d+\s+of\s+\d+\b/i.test(lowerText)
      ) {
        type = "activity_nav";
        prefix = "act";
      }
      // 2. Skip task button ("SKIP")
      else if (
        cls.includes("skip-task-button") ||
        /^skip$/i.test(rawText)
      ) {
        type = "skip_btn";
        prefix = "skip";
      }
      // 3. Matching pairs (.matching-option-wp) & Sorting buttons (button.item.target / button.item.option)
      else if (cls.includes("matching-option-wp") || (tag === "button" && /\bitem\b/.test(cls))) {
        if (cls.includes("target")) {
          type = "drop_target";
          prefix = "slot";
        } else {
          type = "draggable";
          prefix = "item";
        }
      }
      // 4. Selection-gap blank button (button.selection-gap-button)
      else if (cls.includes("selection-gap-button")) {
        type = "drop_target";
        prefix = "slot";
      }
      // 5. Bottom word drawer option (div.drawer-option)
      else if (cls.includes("drawer-option")) {
        type = "choice";
        prefix = "opt";
      }
      // 6. Text inputs / contenteditable blanks
      else if (
        tag === "input" ||
        tag === "textarea" ||
        el.isContentEditable ||
        el.getAttribute("contenteditable") === "true"
      ) {
        if (el.type === "radio" || el.type === "checkbox") {
          type = "choice";
          prefix = "opt";
        } else {
          type = "input";
          prefix = "input";
        }
      }
      // 7. Next / Continue / Start Next Step / Back to lesson overview / Generate feedback button
      else if (
        cls.includes("next-task-button") ||
        cls.includes("self-evaluation-submit") ||
        ((tag === "button" || role === "button" || cls.includes("button") || cls.includes("btn") || el.hasAttribute("onclick")) &&
          !cls.includes("target-word") &&
          !cls.includes("word") &&
          !cls.includes("flip-btn") &&
          /^(next|start next step|continue|submit|check|proceed|done|finish|start lesson|try again|back to lesson overview|return to unit overview|generate feedback|далее|продолжить|проверить|готово)$/i.test(
            rawText
          ))
      ) {
        type = "next_btn";
        prefix = "next";
      }
      // 8. Microphone / Record button (excluding choices / radio buttons)
      else if (
        role !== "radio" &&
        role !== "checkbox" &&
        role !== "option" &&
        !cls.includes("option-button") &&
        !cls.includes("response-option") &&
        (
          cls.includes("audio-recorder-btn") ||
          cls.includes("mic-button") ||
          cls.includes("speech-action-control") ||
          (el.hasAttribute("data-qa") && el.getAttribute("data-qa") === "audio-record-or-play") ||
          (/\b(start recording|stop recording|click to record|record audio|запись)\b/i.test(lowerText) &&
            (tag === "button" || role === "button" || cls.includes("mic") || cls.includes("record")))
        )
      ) {
        type = "mic_btn";
        prefix = "mic";
      }
      // 9. Lesson Overview Steps / Stage navigation
      else if (
        tag === "ef-lesson-overview-step" ||
        role === "tab" ||
        cls.includes("stage") ||
        cls.includes("overview-step") ||
        testId.includes("stage") ||
        testId.includes("step")
      ) {
        type = "stage_nav";
        prefix = "stage";
      }
      // 10. Draggable tokens / cards (excluding passive study flashcards)
      else if (
        !cls.includes("flip-btn") &&
        tag !== "ef-flashcard" &&
        !cls.includes("flashcard") &&
        !(el.closest && el.closest("ef-flashcards-task, .flashcard-wp")) &&
        (el.getAttribute("draggable") === "true" ||
          el.hasAttribute("data-rbd-draggable-id") ||
          el.hasAttribute("cdkdrag") ||
          cls.includes("cdk-drag") ||
          cls.includes("drop-list-item") ||
          tag === "ef-sequencing-sort-column-item" ||
          cls.includes("draggable") ||
          cls.includes("word-chip") ||
          cls.includes("chip") ||
          cls.includes("token") ||
          (cls.includes("card") && !cls.includes("column") && rect.height < 180))
      ) {
        type = "draggable";
        prefix = "item";
      }
      // 11. Drop slots / blanks / columns
      else if (
        !(el.closest && el.closest("ef-sequencing-task") && (cls.includes("drop-list") || cls.includes("cdk-drop-list"))) &&
        (el.hasAttribute("data-rbd-droppable-id") ||
          cls.includes("slot") ||
          cls.includes("blank") ||
          (/\b(gap|fill-gap)\b/.test(cls) && !cls.includes("gap-b2s")) ||
          cls.includes("drop") ||
          cls.includes("column") ||
          cls.includes("category") ||
          cls.includes("bucket"))
      ) {
        type = "drop_target";
        prefix = "slot";
      }
      // 12. Multiple choice options & avatar speech response options (A, B, C), excluding read-only summary badges
      else if (
        !cls.includes("summary-option") &&
        !(el.closest && el.closest(".summary-wp, ef-end-of-activity-summary, .summary-shown")) &&
        (role === "radio" ||
          role === "checkbox" ||
          role === "option" ||
          tag === "ef-multiple-choice-speech-task-response-option" ||
          cls.includes("response-option") ||
          (cls.includes("choice") && !cls.includes("heading")) ||
          (cls.includes("option") && !cls.includes("heading")) ||
          /\b(answer-option|answer-item)\b/i.test(cls))
      ) {
        type = "choice";
        prefix = "opt";
      } else if (tag === "button" || role === "button") {
        type = "button";
        prefix = "btn";
      } else {
        if (!rawText) continue;
        type = "element";
        prefix = "btn";
      }

      let finalText = rawText;
      if (
        tag === "ef-multiple-choice-speech-task-response-option" ||
        cls.includes("response-option")
      ) {
        const pfxEl = el.querySelector(".prefix, [class*='prefix']");
        const cntEl = el.querySelector(".content, label, [class*='content']");
        if (pfxEl && cntEl) {
          const p = (pfxEl.textContent || "").replace(/[:.)-\s]+$/, "").trim().toUpperCase();
          const c = (cntEl.textContent || "").replace(/\s+/g, " ").trim();
          if (p && c) {
            finalText = `${p}: ${c}`;
          }
        } else if (/^[A-Z]\s*[:.)-]?\s+\S/i.test(rawText)) {
          finalText = rawText.replace(/^([A-Z])\s*[:.)-]?\s+(.*)$/i, "$1: $2");
        }
      }

      // Image cards (picture-matching tasks) have no visible text: describe them via aria-label / <img alt>
      if (!finalText) {
        const aria = (el.getAttribute("aria-label") || "").trim();
        const imgEl = el.querySelector && el.querySelector("img[alt]");
        const desc = aria || (imgEl ? (imgEl.getAttribute("alt") || "").trim() : "");
        if (desc) finalText = `[image] ${desc.replace(/^image of\s+/i, "")}`.slice(0, 110);
      }

      const id = `${prefix}-${counters[prefix]++}`;
      el.setAttribute("data-efekta-id", id);
      elementRegistry.set(id, el);
      if (finalText) idToTextMap.set(id, finalText);
      registeredNodes.add(el);

      const selected =
        el.getAttribute("aria-selected") === "true" ||
        el.getAttribute("aria-checked") === "true" ||
        el.checked === true ||
        cls.includes("selected") ||
        cls.includes("active") ||
        cls.includes("checked");

      let disabled =
        el.disabled === true ||
        el.getAttribute("aria-disabled") === "true" ||
        isDisabledClass(cls);
      if (type !== "mic_btn") {
        disabled = disabled || cls.includes("no-pointer");
      }

      elements.push({
        id,
        type,
        text: finalText.slice(0, 140),
        tag,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        selected,
        disabled,
        className: cls.slice(0, 80)
      });
    }

    // Extract clean task prompt / instructions (filtering out persistent Catalyst chrome noise)
    const uiChromeNoiseRegex =
      /^(view activity instructions|debugging details|okay,?\s*got it|close lesson|user|details)$/i;
    const stripLeadingNoise = (str) =>
      String(str || "")
        .replace(/^view activity instructions\s*/i, "")
        .replace(/\s*okay,?\s*got it$/i, "")
        .trim();

    const promptCandidates = [];
    for (const doc of docs) {
      promptCandidates.push(
        ...Array.from(
          doc.querySelectorAll(
            "h1, h2, h3, ef-instructions, [class*='prompt'], [class*='instruction'], [class*='question-title'], [class*='rubric'], [class*='header-title']"
          )
        )
          .filter(isVisible)
          .map((e) => stripLeadingNoise(cleanText(e)))
          .filter((t) => t.length > 2 && t.length < 300 && !uiChromeNoiseRegex.test(t))
      );
    }
    const prompt = Array.from(new Set(promptCandidates)).slice(0, 3).join(" | ");

    // Extract speaking practice phrase if present
    const speakingInfo = extractSpeakingInfo(docs);

    // Helper to extract text with inline [input-N] / [slot-N] placeholders while skipping hidden sizing spans
    const extractTextWithBlanks = (rootNode) => {
      let textWithBlanks = "";
      const nodeDoc = rootNode.ownerDocument || document;
      const walker = nodeDoc.createTreeWalker(
        rootNode,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
          acceptNode(n) {
            const p = n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement;
            if (!p) return NodeFilter.FILTER_ACCEPT;
            if (
              p.closest &&
              p.closest(
                ".cdk-visually-hidden, .sr-only, .screen-reader-overview, [hidden], .longest-option, ef-icon, svg"
              )
            ) {
              return NodeFilter.FILTER_REJECT;
            }
            // Skip any hidden width-sizing spans inside selection-gap wrappers
            if (n.nodeType === Node.TEXT_NODE && n.parentElement) {
              const pe = n.parentElement;
              if (
                pe.closest &&
                pe.closest("ef-selection-gap, .selection-gap-wrapper, .selection-gap") &&
                !pe.closest("[data-efekta-id^='slot-']")
              ) {
                return NodeFilter.FILTER_REJECT;
              }
              try {
                const w = (pe.ownerDocument && pe.ownerDocument.defaultView) || window;
                const st = w.getComputedStyle(pe);
                if (
                  st.display === "none" ||
                  st.visibility === "hidden" ||
                  parseFloat(st.opacity) === 0
                ) {
                  return NodeFilter.FILTER_REJECT;
                }
              } catch (_) {}
            }
            return NodeFilter.FILTER_ACCEPT;
          }
        }
      );
      let cur = walker.nextNode();
      while (cur) {
        if (cur.nodeType === Node.TEXT_NODE) {
          const parentGap =
            cur.parentElement &&
            cur.parentElement.closest &&
            cur.parentElement.closest("[data-efekta-id^='slot-'], [data-efekta-id^='input-']");
          if (!parentGap) {
            textWithBlanks += cur.nodeValue;
          }
        } else if (cur.nodeType === Node.ELEMENT_NODE) {
          const eid = cur.getAttribute("data-efekta-id");
          if (eid && (eid.startsWith("input-") || eid.startsWith("slot-"))) {
            const val = cleanText(cur);
            textWithBlanks += ` [${eid}${val ? "=" + val : ""}] `;
          }
        }
        cur = walker.nextNode();
      }
      return (textWithBlanks || cleanText(rootNode)).trim().replace(/\s+/g, " ");
    };

    // Extract context sentences, reading bullet lists, and table rows (with inline [input-N] / [slot-N] placeholders!)
    const contextNodes = [];
    for (const doc of docs) {
      contextNodes.push(
        ...Array.from(
          doc.querySelectorAll(
            "tr, ef-stimulus li, p, ef-gapfill-task, ef-selection-gap-task, .gapfill-task, [class*='sentence'], [class*='passage'], [class*='dialogue'], [class*='transcript'], [class*='phrase'], [class*='statement'], [class*='question-text'], .gap-sentence"
          )
        ).filter(isVisible)
      );
    }

    const contextLines = [];
    const seenContext = new Set();

    if (speakingInfo.targetPhrase) {
      seenContext.add(speakingInfo.targetPhrase);
      contextLines.push(speakingInfo.targetPhrase);
      if (speakingInfo.progressText) {
        contextLines.push(`Progress: ${speakingInfo.progressText}`);
      }
    }

    for (const node of contextNodes) {
      const nTag = node.tagName ? node.tagName.toLowerCase() : "";
      // Skip <p> inside <tr> or <li> if its parent row/item is already captured cleanly
      if (nTag === "p" && node.closest && node.closest("tr, ef-stimulus li")) {
        continue;
      }
      // Skip outer ef-gapfill-task / ef-selection-gap-task wrapper if it already contains inner <p> or <tr>
      if (
        (nTag === "ef-gapfill-task" ||
          nTag === "ef-selection-gap-task" ||
          getClassName(node).toLowerCase().includes("gapfill-task")) &&
        node.querySelector &&
        node.querySelector("p, tr, ef-stimulus li")
      ) {
        continue;
      }
      let cleaned = "";
      if (nTag === "tr") {
        const cells = Array.from(node.querySelectorAll("th, td")).filter(isVisible);
        if (cells.length > 0) {
          cleaned = cells
            .map((c) => extractTextWithBlanks(c))
            .filter(Boolean)
            .join(" | ");
        } else {
          cleaned = extractTextWithBlanks(node);
        }
      } else {
        cleaned = extractTextWithBlanks(node);
      }
      cleaned = stripLeadingNoise(cleaned);
      if (
        cleaned.length > 2 &&
        cleaned.length < 1600 &&
        !uiChromeNoiseRegex.test(cleaned) &&
        !seenContext.has(cleaned)
      ) {
        seenContext.add(cleaned);
        contextLines.push(cleaned);
      }
    }

    // Detect feedback
    let feedback = "";
    const feedbackEls = [];
    for (const doc of docs) {
      feedbackEls.push(
        ...Array.from(
          doc.querySelectorAll(
            "[class*='feedback'], [class*=' result'], [role='alert'], .step-passed"
          )
        ).filter(isVisible)
      );
    }
    for (const f of feedbackEls) {
      const fText = cleanText(f);
      const fCls = getClassName(f).toLowerCase();
      if (isIncorrectClass(fCls) || hasClassToken(fCls, /(?:^|[-_])(wrong|error)(?:$|[-_])/)) {
        feedback = "incorrect: " + fText.slice(0, 100);
        break;
      } else if (isCorrectClass(fCls) || hasClassToken(fCls, /(?:^|[-_])success(?:$|[-_])/)) {
        feedback = "correct: " + fText.slice(0, 100);
        break;
      } else if (fText.length > 0 && fText.length < 120) {
        feedback = fText;
      }
    }

    const videoStatus = getMediaStatus();

    const allChoiceEls = elements.filter((e) => e.type === "choice");
    const choiceEls = allChoiceEls.filter((e) => !e.disabled);
    const dragEls = elements.filter((e) => e.type === "draggable" && !e.disabled);
    const slotEls = elements.filter((e) => e.type === "drop_target");
    const inputEls = elements.filter((e) => e.type === "input");
    const stageEls = elements.filter((e) => e.type === "stage_nav");
    const skipBtn = elements.find((e) => e.type === "skip_btn" && !e.disabled);
    const nextBtn = elements.find((e) => e.type === "next_btn" && !e.disabled);
    const hasMic = elements.some((e) => e.type === "mic_btn");

    const hasMatchingCards = elements.some((e) =>
      (e.className || "").includes("matching-option-wp")
    );
    const hasSelectionGaps = elements.some((e) =>
      (e.className || "").includes("selection-gap-button")
    );

    // Also inspect hidden drawer options if selection_gaps drawer hasn't been opened yet
    let drawerChoiceStrings = choiceEls.map((o) => `${o.id}: ${o.text}`);
    if (hasSelectionGaps && drawerChoiceStrings.length === 0) {
      const hiddenDrawerOpts = [];
      for (const doc of docs) {
        doc.querySelectorAll("div.drawer-option, .drawer-option").forEach((el) => {
          const t = (el.textContent || "").trim().replace(/\s+/g, " ");
          if (t && !hiddenDrawerOpts.includes(t)) hiddenDrawerOpts.push(t);
        });
      }
      if (hiddenDrawerOpts.length > 0) {
        drawerChoiceStrings = hiddenDrawerOpts.map((t, idx) => `opt-${idx + 1}: ${t}`);
      }
    }

    // Precise Exercise Type & Instant Agent Hint
    let exerciseType = "unknown";
    let actionTemplate = "";
    let summary = "";
    const progressTest = isProgressTest(docs);

    const isActivitySummary = docs.some((doc) => {
      const summaryEl = doc.querySelector(
        "ef-end-of-activity-summary, .tasks-wp.summary-shown, .summary-wp, .summary-shown"
      );
      return summaryEl && isVisible(summaryEl);
    });

    const isHumanVerification = docs.some((doc) =>
      doc.querySelector("#cf-turnstile, script[src*='challenges.cloudflare.com/turnstile'], iframe[src*='challenges.cloudflare.com']")
    );

    const overviewSteps = [];
    for (const d of docs) {
      overviewSteps.push(
        ...Array.from(d.querySelectorAll("ef-lesson-overview-step")).filter(isVisible)
      );
    }
    const isOverviewStepPassed = (s) => {
      const txt = (s.innerText || s.textContent || "").toLowerCase();
      const cls = getClassName(s).toLowerCase();
      return (
        cls.includes("completed") ||
        cls.includes("passed") ||
        txt.includes("completed") ||
        /\bpassed\b/.test(txt) ||
        !!s.querySelector(".completed, .passed, .is-passed, [class*='is-passed'], [class*='check']")
      );
    };
    const allOverviewStepsPassed =
      overviewSteps.length > 0 && overviewSteps.every(isOverviewStepPassed);

    const isCourseOverview = docs.some((d) =>
      d.querySelector("div[data-id^='selfStudy-level-view-list-section-unit-']")
    );

    if (isHumanVerification) {
      exerciseType = "human_verification_required";
      actionTemplate = "";
      summary = "Human verification (Cloudflare Turnstile) is displayed in the browser. Complete it manually in the browser window.";
    } else if (isActivitySummary) {
      exerciseType = "passive_screen";
      actionTemplate = `efekta next --json -c`;
      summary = `End of activity summary screen (${nextBtn ? nextBtn.id : "unlocked"}). Run 'efekta next --json -c' to continue.`;
    } else if (hasMic) {
      const speechChoices = choiceEls.filter(
        (e) =>
          e.tag === "ef-multiple-choice-speech-task-response-option" ||
          (e.className || "").includes("response-option") ||
          (e.text && /^[A-Z]\s*:/i.test(e.text))
      );

      if (speechChoices.length > 0) {
        exerciseType = "speaking_avatar";
        actionTemplate = `efekta batch "speak opt-1; next" --json -c`;
        summary = `Avatar dialogue with ${speechChoices.length} options (${speechChoices.map((c) => c.text.slice(0, 2)).join(", ")}). Run 'efekta batch "speak opt-X; next" --json -c' or 'speak B; next' to select and speak your chosen option.`;
      } else if (speakingInfo.isSpeakingPractice || speakingInfo.targetPhrase || speakingInfo.playAudioBtn) {
        exerciseType = "speaking_practice";
        actionTemplate = `efekta batch "speak all; next" --json -c`;
        summary = speakingInfo.targetPhrase
          ? `Pronunciation speaking drill ("${speakingInfo.targetPhrase}"). Run 'efekta batch "speak all; next" --json -c' to speak with real English audio${skipBtn ? ` (or 'click ${skipBtn.id}; next' to skip)` : ""}.`
          : `Speaking drill. Run 'efekta batch "speak all; next" --json -c' to speak with real English audio.`;
      } else {
        exerciseType = "speaking_avatar";
        if (skipBtn) {
          actionTemplate = `efekta batch "click ${skipBtn.id}; next" --json -c`;
          summary = `Speaking task (skip: ${skipBtn.id}). Run 'efekta batch "speak; next" --json -c' or 'click ${skipBtn.id}; next' to skip.`;
        } else if (videoStatus.isPlaying || (videoStatus.hasVideo && !videoStatus.ended)) {
          actionTemplate = `efekta batch "wait video-end; next" --json -c`;
          summary = "Avatar video is playing. Run 'efekta batch \"wait video-end; next\" --json -c' to wait for dialogue options.";
        } else {
          actionTemplate = `efekta batch "speak; next" --json -c`;
          summary = "Speaking task. Run 'efekta batch \"speak; next\" --json -c' to speak English.";
        }
      }
    } else if (hasMatchingCards && slotEls.length > 0 && dragEls.length > 0) {
      exerciseType = "matching_pairs";
      actionTemplate = `efekta batch "pair slot-1:item-X, slot-2:item-Y; next" --json -c`;
      summary = `Match ${slotEls.length} left slots with ${dragEls.length} right items in one batch, ending with '; next'.`;
    } else if (hasSelectionGaps && slotEls.length > 0) {
      exerciseType = "selection_gaps";
      actionTemplate = `efekta batch "gaps word1, word2, word3; next" --json -c`;
      summary = `Fill ${slotEls.length} gap buttons in order using 'gaps word1, word2...; next'.`;
    } else if (inputEls.length > 0) {
      const hasTextarea = docs.some(
        (d) =>
          Array.from(d.querySelectorAll("textarea, .word-counter")).some(isVisible) ||
          /write\s*\d+\+?\s*words/i.test(d.body?.innerText || "")
      );
      if (hasTextarea) {
        exerciseType = "writing_essay";
        actionTemplate = `efekta batch "essay; next" --json -c`;
        summary = `Writing/essay task (requires 80+ words). Run 'efekta batch "essay; next" --json -c' to auto-write a fluent formal email/essay and advance.`;
      } else {
        exerciseType = "fill_in_the_blanks";
        actionTemplate = `efekta batch "gaps word1, word2; next" --json -c`;
        summary = `Type ${inputEls.length} blanks in order using 'gaps word1, word2; next'.`;
      }
    } else if (dragEls.length > 0 && slotEls.length > 1) {
      exerciseType = "categorize_columns";
      actionTemplate = `efekta batch "sort slot-1:item-1,item-2; sort slot-2:item-3,item-4; next" --json -c`;
      summary = `Sort ${dragEls.length} items into ${slotEls.length} categories in one batch, ending with '; next'.`;
    } else if (hasMatchingCards && slotEls.length === 0 && dragEls.length >= 4) {
      // "Tap to match the pairs": every card (image or word) is an item; pair them with item-A:item-B
      exerciseType = "matching_pairs";
      const sug = suggestImageWordPairs(dragEls);
      if (sug) {
        actionTemplate = `efekta batch "pair ${sug.pairs.map((p) => `${p.img}:${p.word}`).join(", ")}; next" --json -c`;
        summary = `Tap-to-match (image cards described as 'Image of ...'). Program-suggested pairs ${sug.confident ? "(confident - just run it)" : `(PARTLY GUESSED: verify ${sug.uncertain.join(", ")})`}: ${sug.pairs.map((p) => `${p.img}=${p.word}`).join(" ")}.`;
      } else {
        actionTemplate = `efekta batch "pair item-1:item-7, item-2:item-8, ...; next" --json -c`;
        summary = `Tap-to-match: ${dragEls.length} cards. Pair each image card with its word card using 'pair item-A:item-B, ...; next'.`;
      }
    } else if (dragEls.length > 0) {
      const isTapSequencing = docs.some((d) =>
        Array.from(d.querySelectorAll("ef-sequencing-tap-option-task, .ordered-item-container")).some(isVisible)
      );
      if (isTapSequencing) {
        exerciseType = "order_sentence";
        actionTemplate = `efekta batch "sequence auto; next" --json -c`;
        summary = `Tap-ordering task (${dragEls.length} tokens). Tap tokens into sentence order using 'sequence "<sentence>"; next' or 'sequence auto; next'.`;
      } else {
        const hasSequencing = docs.some((d) =>
          Array.from(d.querySelectorAll("ef-sequencing-task, [class*='sequencing']")).some(isVisible)
        );
        if (hasSequencing) {
          exerciseType = "order_dialogue";
          actionTemplate = `efekta batch "drag item-1 item-2; next" --json -c`;
          summary = `Dialogue/sequence reordering task (${dragEls.length} items). Drag items into the correct order, ending with '; next'.`;
        } else {
          exerciseType = "order_sentence";
          actionTemplate = `efekta batch "pick item-1,item-2,item-3; next" --json -c`;
          summary = `Click/order ${dragEls.length} tokens in sentence order using 'pick item-X,item-Y; next'.`;
        }
      }
    } else if (choiceEls.length >= 2 || (allChoiceEls.length >= 2 && choiceEls.length === 1)) {
      if (progressTest) {
        exerciseType = "progress_test_choice";
        actionTemplate = `efekta batch "pick opt-X; next" --json -c`;
        summary = `PROGRESS TEST: Single-shot formal assessment. Trial-and-error ('solve choice') is disabled to protect your certificate score. Derive the linguistically correct choice and submit with 'pick opt-X; next'.`;
      } else {
        exerciseType = "multiple_choice";
        actionTemplate = `efekta batch "pick ${choiceEls[0] ? choiceEls[0].id : "opt-1"}; next" --json -c`;
        summary = `Pick the right option(s) from ${choiceEls.length} choices and auto-advance with '; next'.`;
      }
    } else if (allOverviewStepsPassed) {
      exerciseType = "lesson_completed";
      actionTemplate = `efekta lesson next --json -c`;
      summary = `Lesson completed (${overviewSteps.length}/${overviewSteps.length} steps passed). Run 'efekta lesson next --json -c' to advance to the next lesson.`;
    } else if (stageEls.length >= 2 && !nextBtn) {
      exerciseType = "lesson_overview";
      actionTemplate = `efekta next --json -c`;
      summary = `Lesson overview screen (${stageEls.length} steps). Run 'efekta next --json -c' to enter the next incomplete step.`;
    } else if (nextBtn) {
      exerciseType = "passive_screen";
      actionTemplate = `efekta next --json -c`;
      summary = `Passive/reading/summary screen (${nextBtn.id} unlocked). Run 'efekta next --json -c' to fast-forward to the next interactive exercise.`;
    } else if (videoStatus.hasVideo) {
      exerciseType = "video_stage";
      actionTemplate = `efekta next --json -c`;
      summary = `Video stage. Run 'efekta next --json -c' or 'efekta wait video-end'.`;
    } else if (isCourseOverview) {
      exerciseType = "course_overview";
      actionTemplate = `efekta batch "lesson next; auto" --json -c`;
      summary = `Course overview dashboard. Run 'efekta batch "lesson next; auto" --json -c' or 'efekta lesson list --json -c'.`;
    }

    const actEls = elements.filter((e) => e.type === "activity_nav");
    const activities = actEls.map((a) => {
      const txt = a.text || "";
      const pctMatch = txt.match(/(\d+%)/);
      const label = pctMatch
        ? pctMatch[1]
        : /\b(completed|complete|passed)\b/i.test(txt)
        ? "100%"
        : /summary/i.test(txt)
        ? "summary"
        : txt.slice(0, 24);
      return `${a.id}${a.selected ? "*" : ""}: ${label}`;
    });

    const formatHintItem = (i) => {
      if (exerciseType === "order_dialogue") {
        const domEl = elementRegistry.get(i.id);
        if (domEl && domEl.tagName && domEl.tagName.toLowerCase() === "ef-sequencing-sort-column-item") {
          const isUnlocked = !!domEl.querySelector(".is-unassessed");
          const isLocked =
            !isUnlocked &&
            (!!domEl.querySelector(".is-correct, .correct") ||
              isCorrectClass(domEl) ||
              docs.some((d) => d.querySelector("ef-sequencing-sort-column-item .is-unassessed")));
          if (isLocked) return `${i.id}: [✓] ${i.text}`;
        }
      }
      return `${i.id}: ${i.text}`;
    };

    const agentHint = {
      exerciseType,
      actionTemplate,
      summary,
      slots: slotEls.map((s) => `${s.id}: ${s.text || "___"}`),
      items: dragEls.map(formatHintItem),
      options: drawerChoiceStrings,
      inputs: inputEls.map((inp) => `${inp.id}: ${inp.text || "___"}`),
      ...(activities.length > 0 ? { activities } : {})
    };

    let canProceed = !!nextBtn;
    if (exerciseType === "speaking_practice") {
      let isBusy = false;
      let isCorrect = false;
      let isIncorrect = false;
      for (const doc of docs) {
        if (
          doc.querySelector(
            ".speech-action-control.recording, .speech-action-control.waiting_for_assessment"
          )
        ) {
          isBusy = true;
        }
        if (
          doc.querySelector(
            ".speech-action-control.correct, .speech-action-control.playbackEnabled.correct"
          )
        ) {
          isCorrect = true;
        }
        if (doc.querySelector(".speech-action-control.incorrect")) {
          isIncorrect = true;
        }
      }
      if (isBusy || isIncorrect) {
        canProceed = false;
      } else if (isCorrect) {
        canProceed = !!nextBtn;
      } else if (hasMic) {
        canProceed = false;
      }
    }

    return {
      url: sanitizeUrl(window.location.href),
      title: document.title,
      exerciseType,
      isProgressTest: progressTest,
      prompt,
      contextText: contextLines.slice(0, 16),
      feedback,
      agentHint,
      video: videoStatus,
      canProceed,
      nextButtonId: nextBtn ? nextBtn.id : "",
      elementsCount: elements.length,
      elements
    };
  }

  let lastOpenedGapEl = null;

  function getVisibleDrawerOptionNodes(docs) {
    const list = [];
    for (const doc of docs || getAllDocs()) {
      list.push(
        ...Array.from(doc.querySelectorAll("div.drawer-option, .drawer-option")).filter(isVisible)
      );
    }
    return list;
  }

  // Auto-peek ALL unfilled selection-gap drawers so agentHint.options shows per-slot choices upfront,
  // then close the drawer cleanly so executeGaps never double-toggles slot-1 closed!
  async function autoPeekSelectionGapOptions(st) {
    if (!st || st.exerciseType !== "selection_gaps") return st;

    const docs = getAllDocs();
    const gapButtons = [];
    for (const doc of docs) {
      gapButtons.push(
        ...Array.from(doc.querySelectorAll("button.selection-gap-button")).filter(isVisible)
      );
    }
    if (gapButtons.length === 0) return st;

    // If options already have per-slot annotations ("slot-1: ..."), nothing more to peek
    if (
      st.agentHint &&
      Array.isArray(st.agentHint.options) &&
      st.agentHint.options.some((o) => /^slot-\d+:/i.test(String(o)))
    ) {
      return st;
    }

    const perSlotLists = [];
    let lastClickedGap = null;

    for (let idx = 0; idx < Math.min(gapButtons.length, 10); idx++) {
      const gapBtn = gapButtons[idx];
      if (!gapBtn || !gapBtn.isConnected || !isVisible(gapBtn)) continue;

      const prevNodes = new Set(getVisibleDrawerOptionNodes(docs));
      const prevKey = Array.from(prevNodes)
        .map((o) => cleanText(o))
        .filter(Boolean)
        .join("|");

      await simulateClick(gapBtn);
      lastClickedGap = gapBtn;
      lastOpenedGapEl = gapBtn;

      let opts = [];
      const start = Date.now();
      while (Date.now() - start < 420) {
        await sleep(35);
        opts = getVisibleDrawerOptionNodes(docs);
        if (opts.length > 0) {
          const curKey = opts
            .map((o) => cleanText(o))
            .filter(Boolean)
            .join("|");
          const hasNewNode = opts.some((o) => !prevNodes.has(o));
          if (prevNodes.size === 0 || hasNewNode || curKey !== prevKey || Date.now() - start >= 180) {
            break;
          }
        }
      }

      // If clicking an already-open gap closed its drawer, click once more to read its options
      if (opts.length === 0) {
        await simulateClick(gapBtn);
        const retryStart = Date.now();
        while (Date.now() - retryStart < 380) {
          await sleep(35);
          opts = getVisibleDrawerOptionNodes(docs);
          if (opts.length > 0) break;
        }
      }

      const texts = Array.from(
        new Set(
          opts
            .filter((o) => !o.classList.contains("disabled"))
            .map((o) => cleanText(o))
            .filter(Boolean)
        )
      );
      const fallbackTexts =
        texts.length > 0
          ? texts
          : Array.from(new Set(opts.map((o) => cleanText(o)).filter(Boolean)));
      const slotId = gapBtn.getAttribute("data-efekta-id") || `slot-${idx + 1}`;
      if (fallbackTexts.length > 0) {
        perSlotLists.push({ slotId, options: fallbackTexts });
      }
    }

    // Close the last open drawer so executeGaps starts from a clean, deterministic state
    if (lastClickedGap && lastClickedGap.isConnected && getVisibleDrawerOptionNodes(docs).length > 0) {
      await simulateClick(lastClickedGap);
      const closeStart = Date.now();
      while (Date.now() - closeStart < 240) {
        await sleep(30);
        if (getVisibleDrawerOptionNodes(docs).length === 0) {
          lastOpenedGapEl = null;
          break;
        }
      }
    }

    const updated = inspectState();
    if (perSlotLists.length > 0 && updated.agentHint) {
      const uniqueSets = new Set(perSlotLists.map((p) => p.options.join("|")));
      if (perSlotLists.length > 1 && uniqueSets.size > 1) {
        updated.agentHint.options = perSlotLists.map(
          (p) => `${p.slotId}: ${p.options.join(" | ")}`
        );
      } else {
        updated.agentHint.options = perSlotLists[0].options.map(
          (t, i) => `opt-${i + 1}: ${t}`
        );
      }
    }
    return updated;
  }

  // Wait for a condition ("video-end", "next", "unlocked", or duration like "350", "350ms", "2s")
  async function waitForCondition(condition, timeoutMs = 15000) {
    const start = Date.now();
    const rawStr = String(condition || "").trim();
    if (!rawStr) {
      await sleep(200);
      return { success: true, message: "Waited 200ms" };
    }
    const durMatch = rawStr.match(/^(\d+(?:\.\d+)?)\s*(ms|s)?$/i);
    if (durMatch) {
      const val = parseFloat(durMatch[1]);
      const unit = (durMatch[2] || "ms").toLowerCase();
      const ms = Number.isFinite(val) ? Math.max(0, Math.round(unit === "s" ? val * 1000 : val)) : 200;
      await sleep(ms);
      return { success: true, message: `Waited ${ms}ms` };
    }

    const cond = String(condition).toLowerCase();
    if (cond === "unlocked") {
      await waitUntilUnlocked(timeoutMs);
      return { success: true, message: "UI unlocked" };
    }

    while (Date.now() - start < timeoutMs) {
      if (cond === "video-end" || cond === "video" || cond === "audio-end") {
        const media = getMediaStatus();
        if (!media.isPlaying || media.ended) {
          return { success: true, message: "Media playback finished", media };
        }
      } else if (cond === "next" || cond === "proceed") {
        if (probeFastStatus().canProceed) {
          const st = inspectState();
          if (st.canProceed) {
            return { success: true, message: `Next button unlocked (${st.nextButtonId})` };
          }
        }
      }
      await sleep(100);
    }
    return {
      success: false,
      error: `Timeout (${timeoutMs}ms) waiting for condition: ${condition}`
    };
  }

  // Turbo Action 1: Multi-target click / pick ("opt-1,opt-3,opt-5") with automatic lock synchronization
  async function executePick(targetSpec) {
    if (!targetSpec) {
      return { success: false, error: "No target specified for pick/click" };
    }
    await dismissOverlaysIfPresent();
    const rawStr = String(targetSpec).trim();
    const isCoord = /^\d+\s*,\s*\d+$/.test(rawStr);
    const targets = isCoord
      ? [rawStr]
      : rawStr
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

    // Snapshot DOM nodes & texts BEFORE clicking so DOM re-indexing never shifts IDs
    if (!inBatchExecution) inspectState();
    const snapshots = targets.map((t) => ({
      target: t,
      el: resolveElement(t),
      text: (inBatchExecution && batchTextSnapshot.get(t)) || idToTextMap.get(t) || t
    }));

    const clicked = [];
    for (let i = 0; i < snapshots.length; i++) {
      await waitUntilUnlocked(1600);
      const snap = snapshots[i];
      let el = snap.el;
      if (!el || !el.isConnected) {
        el = findInteractiveByText(snap.text) || resolveElement(snap.target);
      }
      if (!el) {
        return {
          success: false,
          error: `Element not found: ${snap.target} (${snap.text})`,
          clicked
        };
      }
      await simulateClick(el);
      clicked.push(`${snap.target} ("${cleanText(el)}")`);
      if (i + 1 < snapshots.length) {
        await sleep(190);
      } else {
        await sleep(140);
      }
    }
    await waitUntilUnlocked(1600);
    return {
      success: true,
      message: `Clicked ${clicked.join(", ")}`,
      clicked
    };
  }

  // Turbo Action 2: Pair matching ("slot-1:item-3, slot-2:item-1") with upfront text snapshot
  async function executePair(specStr) {
    if (!specStr) {
      return { success: false, error: "Usage: pair slot-1:item-3, slot-2:item-1" };
    }
    await dismissOverlaysIfPresent();
    if (!inBatchExecution) inspectState();
    const rawPairs = String(specStr)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const planned = [];
    for (const pairToken of rawPairs) {
      const sepIdx = pairToken.indexOf(":");
      const eqIdx = pairToken.indexOf("=");
      const idx = sepIdx !== -1 ? sepIdx : eqIdx;
      if (idx === -1) continue;
      const leftKey = pairToken.slice(0, idx).trim();
      const rightKey = pairToken.slice(idx + 1).trim();
      const leftEl = resolveElement(leftKey);
      const rightEl = resolveElement(rightKey);
      planned.push({
        leftKey,
        rightKey,
        leftEl,
        rightEl,
        leftText:
          (inBatchExecution && batchTextSnapshot.get(leftKey)) ||
          idToTextMap.get(leftKey) ||
          (leftEl ? cleanText(leftEl) : leftKey),
        rightText:
          (inBatchExecution && batchTextSnapshot.get(rightKey)) ||
          idToTextMap.get(rightKey) ||
          (rightEl ? cleanText(rightEl) : rightKey)
      });
    }

    if (planned.length === 0) {
      return { success: false, error: `No valid left:right pairs in "${specStr}"` };
    }

    const matched = [];
    for (const p of planned) {
      await waitUntilUnlocked(1800);
      const lEl =
        p.leftEl && p.leftEl.isConnected
          ? p.leftEl
          : findInteractiveByText(p.leftText) || resolveElement(p.leftKey);
      const rEl =
        p.rightEl && p.rightEl.isConnected
          ? p.rightEl
          : findInteractiveByText(p.rightText) || resolveElement(p.rightKey);
      if (!lEl || !rEl) {
        return {
          success: false,
          error: `Pair element not found: ${p.leftKey} ("${p.leftText}") -> ${p.rightKey} ("${p.rightText}")`,
          matched
        };
      }
      await simulateClick(lEl);
      await sleep(85);
      await simulateClick(rEl);
      matched.push(`${p.leftText} -> ${p.rightText}`);

      // Wait up to 600ms for pair animation (.correct) to finish
      const start = Date.now();
      while (Date.now() - start < 600) {
        await sleep(40);
        const lCls = getClassName(lEl).toLowerCase();
        const rCls = getClassName(rEl).toLowerCase();
        if (isCorrectClass(lCls) || isCorrectClass(rCls) || !lEl.isConnected) {
          break;
        }
      }
    }
    await sleep(100);
    return {
      success: true,
      message: `Matched ${matched.length} pairs: ${matched.join(" | ")}`,
      matched
    };
  }

  // Turbo Action 3: Category sorting ("slot-1:item-1,item-3" or multiple groups) immune to DOM removal
  async function executeSort(specStr) {
    if (!specStr) {
      return { success: false, error: "Usage: sort slot-1:item-1,item-2" };
    }
    await dismissOverlaysIfPresent();
    if (!inBatchExecution) inspectState();

    // Support multiple groups separated by "|" OR space-separated "slot-1:item-1,item-2 slot-2:item-3,item-4"
    const normalized = String(specStr).replace(/\s+(?=(?:slot|col|cat)-\d+\s*:)/gi, " | ");
    const groupsRaw = normalized
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);

    const groups = [];
    for (const g of groupsRaw) {
      const colonIdx = g.indexOf(":");
      if (colonIdx === -1) continue;
      const slotKey = g.slice(0, colonIdx).trim();
      const itemKeys = g
        .slice(colonIdx + 1)
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      const slotEl = resolveElement(slotKey);
      const slotText =
        (inBatchExecution && batchTextSnapshot.get(slotKey)) ||
        idToTextMap.get(slotKey) ||
        (slotEl ? cleanText(slotEl) : slotKey);
      const items = itemKeys.map((k) => {
        const el = resolveElement(k);
        return {
          key: k,
          el,
          text:
            (inBatchExecution && batchTextSnapshot.get(k)) ||
            idToTextMap.get(k) ||
            (el ? cleanText(el) : k)
        };
      });
      groups.push({ slotKey, slotEl, slotText, items });
    }

    if (groups.length === 0) {
      return { success: false, error: `Invalid sort specification: "${specStr}"` };
    }

    const sorted = [];
    for (const grp of groups) {
      for (const it of grp.items) {
        await waitUntilUnlocked(1800);
        let itemEl = it.el && it.el.isConnected && isVisible(it.el) ? it.el : null;
        if (!itemEl) {
          itemEl = findInteractiveByText(it.text) || resolveElement(it.key);
        }
        let slotEl = grp.slotEl && grp.slotEl.isConnected ? grp.slotEl : null;
        if (!slotEl) {
          slotEl = findInteractiveByText(grp.slotText) || resolveElement(grp.slotKey);
        }
        if (!itemEl || !slotEl) {
          return {
            success: false,
            error: `Sort element not found: ${it.key} ("${it.text}") -> ${grp.slotKey} ("${grp.slotText}")`,
            sorted
          };
        }

        await simulateClick(itemEl);
        await sleep(95);
        await simulateClick(slotEl);
        sorted.push(`${it.text} -> ${grp.slotText}`);

        // Wait up to 700ms until item is removed from DOM or animation finishes
        const start = Date.now();
        while (Date.now() - start < 700) {
          await sleep(40);
          if (!itemEl.isConnected || !isVisible(itemEl)) break;
        }
        await waitUntilUnlocked(1500);
      }
    }
    await sleep(80);
    return {
      success: true,
      message: `Sorted ${sorted.length} items: ${sorted.join(" | ")}`,
      sorted
    };
  }

  // Turbo Action 4: Fill selection-gap drawers or text blanks in order ("word1, word2, word3")
  // Immune to DOM replacement when filled gaps turn into spans, and never double-clicks an already-open gap!
  async function executeGaps(specStr) {
    if (!specStr) {
      return { success: false, error: "Usage: gaps word1, word2, word3" };
    }
    await dismissOverlaysIfPresent();

    let entries = [];
    const raw = String(specStr || "").trim();
    if (raw.includes("|")) {
      entries = raw.split("|").map((s) => s.trim()).filter(Boolean);
    } else {
      let current = "";
      let inQuote = false;
      let quoteChar = "";
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        // Contraction/possessive apostrophes (didn't, I'm, students') are not quote delimiters!
        if (c === "'" && i > 0 && /[a-zA-Z]/.test(raw[i - 1])) {
          if (!inQuote || (i < raw.length - 1 && /[a-zA-Z]/.test(raw[i + 1]))) {
            current += c;
            continue;
          }
        }
        if ((c === '"' || c === "'") && (i === 0 || raw[i - 1] !== "\\")) {
          if (!inQuote) {
            inQuote = true;
            quoteChar = c;
          } else if (c === quoteChar) {
            inQuote = false;
          }
          current += c;
        } else if (c === "," && !inQuote) {
          if (current.trim()) entries.push(current.trim());
          current = "";
        } else {
          current += c;
        }
      }
      if (current.trim()) entries.push(current.trim());
    }

    const filled = [];
    const docs = getAllDocs();

    // Snapshot all selection-gap buttons and inputs upfront before filling any gap!
    const initialGapButtons = [];
    for (const doc of docs) {
      initialGapButtons.push(
        ...Array.from(doc.querySelectorAll("button.selection-gap-button")).filter(isVisible)
      );
    }
    const slotDomMap = new Map();
    initialGapButtons.forEach((btn, idx) => {
      slotDomMap.set(`slot-${idx + 1}`, btn);
      const attrId = btn.getAttribute("data-efekta-id");
      if (attrId) slotDomMap.set(attrId, btn);
    });

    const initialInputs = [];
    if (initialGapButtons.length === 0) {
      const initSt = inspectState();
      const initInputEls = initSt.elements.filter((e) => e.type === "input");
      for (const meta of initInputEls) {
        const domEl = resolveElement(meta.id);
        if (domEl) initialInputs.push({ id: meta.id, el: domEl });
      }
    }
    const inputDomMap = new Map();
    initialInputs.forEach((entry, idx) => {
      inputDomMap.set(`input-${idx + 1}`, entry.el);
      inputDomMap.set(entry.id, entry.el);
    });

    const isGapTextUnfilled = (btn) => {
      const t = cleanText(btn).toLowerCase();
      const cls = getClassName(btn).toLowerCase();
      return !t || /^blank(\s+\d+\s+of\s+\d+)?$/i.test(t) || /^[_.\s-]+$/.test(t) || cls.includes("empty");
    };

    const getVisibleDrawerOptions = () => {
      const list = [];
      for (const doc of docs) {
        list.push(
          ...Array.from(doc.querySelectorAll("div.drawer-option, .drawer-option")).filter(
            isVisible
          )
        );
      }
      return list;
    };

    const findTypingStatusButton = (inputDom) => {
      const scope =
        inputDom && inputDom.closest
          ? inputDom.closest("ef-gapfill-item, td, tr, .gapfill-item, .gap-item")
          : null;
      if (scope) {
        const localBtn = Array.from(
          scope.querySelectorAll("button.typing-status, .typing-status")
        ).find(isVisible);
        if (localBtn) return localBtn;
      }
      for (const doc of getAllDocs()) {
        const globalBtn = Array.from(
          doc.querySelectorAll("button.typing-status, .typing-status")
        ).find(isVisible);
        if (globalBtn) return globalBtn;
      }
      return null;
    };

    for (let i = 0; i < entries.length; i++) {
      await waitUntilUnlocked(1500);
      let targetKey = "";
      let word = entries[i];
      const eqIdx = word.indexOf("=");
      if (eqIdx !== -1 && /^(slot|input)-\d+$/i.test(word.slice(0, eqIdx).trim())) {
        targetKey = word.slice(0, eqIdx).trim().toLowerCase();
        word = word.slice(eqIdx + 1).trim();
      }
      // Strip only a matching pair of outer quotes so trailing possessive apostrophes (e.g. students') are preserved
      if (
        word.length >= 2 &&
        ((word.startsWith('"') && word.endsWith('"')) ||
          (word.startsWith("'") && word.endsWith("'")))
      ) {
        word = word.slice(1, -1).trim();
      } else {
        word = word.trim();
      }

      if (initialGapButtons.length > 0) {
        // Resolve the exact gap button for this iteration from our upfront snapshot
        let gapBtn =
          (targetKey && slotDomMap.get(targetKey)) ||
          initialGapButtons[i] ||
          null;

        if (!gapBtn || !gapBtn.isConnected || !isVisible(gapBtn)) {
          // Fallback: find the first currently visible unfilled gap button
          const currentButtons = [];
          for (const doc of docs) {
            currentButtons.push(
              ...Array.from(doc.querySelectorAll("button.selection-gap-button")).filter(
                isVisible
              )
            );
          }
          gapBtn = currentButtons.find(isGapTextUnfilled) || currentButtons[0];
        }

        let drawerOpts = getVisibleDrawerOptions();
        const gapCls = getClassName(gapBtn).toLowerCase();
        const isGapAlreadySelected =
          !!gapBtn &&
          drawerOpts.length > 0 &&
          (gapBtn === lastOpenedGapEl ||
            gapCls.includes("selected") ||
            gapCls.includes("active") ||
            gapCls.includes("open") ||
            gapBtn.getAttribute("aria-expanded") === "true" ||
            !!(gapBtn.closest && gapBtn.closest(".selected, .active, .open")));

        if (!isGapAlreadySelected && gapBtn) {
          // Wait briefly if a previous slot's drawer is still animating out so we never read stale options!
          if (drawerOpts.length > 0 && lastOpenedGapEl && lastOpenedGapEl !== gapBtn) {
            const staleStart = Date.now();
            while (Date.now() - staleStart < 350) {
              await sleep(30);
              drawerOpts = getVisibleDrawerOptions();
              if (drawerOpts.length === 0) break;
            }
          }

          const prevNodes = new Set(drawerOpts);
          const prevKey = drawerOpts.map((o) => cleanText(o)).filter(Boolean).join("|");
          await simulateClick(gapBtn);
          lastOpenedGapEl = gapBtn;

          const waitStart = Date.now();
          while (Date.now() - waitStart < 750) {
            await sleep(35);
            drawerOpts = getVisibleDrawerOptions();
            if (drawerOpts.length > 0) {
              const hasNewNode = drawerOpts.some((o) => !prevNodes.has(o));
              const curKey = drawerOpts.map((o) => cleanText(o)).filter(Boolean).join("|");
              if (prevNodes.size === 0 || hasNewNode || curKey !== prevKey || Date.now() - waitStart >= 240) {
                break;
              }
            }
          }
        }

        // If drawer still didn't open (e.g. first click closed an open drawer), click gapBtn once more
        if (drawerOpts.length === 0 && gapBtn) {
          await simulateClick(gapBtn);
          lastOpenedGapEl = gapBtn;
          const waitStart = Date.now();
          while (Date.now() - waitStart < 650) {
            await sleep(35);
            drawerOpts = getVisibleDrawerOptions();
            if (drawerOpts.length > 0) break;
          }
        }

        const needle = word.toLowerCase();
        const enabledOpts = drawerOpts.filter((o) => !o.classList.contains("disabled"));
        const matchPool = enabledOpts.length > 0 ? enabledOpts : drawerOpts;
        const matchOpt =
          matchPool.find((o) => cleanText(o).toLowerCase() === needle) ||
          drawerOpts.find((o) => cleanText(o).toLowerCase() === needle) ||
          matchPool.find((o) => cleanText(o).toLowerCase().includes(needle)) ||
          drawerOpts.find((o) => cleanText(o).toLowerCase().includes(needle));

        if (!matchOpt) {
          return {
            success: false,
            error: `Drawer option "${word}" not found (available: ${drawerOpts
              .map((o) => cleanText(o))
              .join(", ")})`,
            filled
          };
        }

        await simulateClick(matchOpt);
        await sleep(80);
        if (matchOpt.isConnected && matchOpt.classList.contains("deselected")) {
          await simulateClick(matchOpt);
          await sleep(80);
        }
        filled.push(word);

        // Wait up to 600ms for drawer selection to commit and close cleanly before moving to next gap
        const commitStart = Date.now();
        while (Date.now() - commitStart < 600) {
          await sleep(40);
          if (
            !matchOpt.isConnected ||
            !isVisible(matchOpt) ||
            (gapBtn && !gapBtn.isConnected) ||
            getVisibleDrawerOptions().length === 0
          ) {
            break;
          }
        }
        lastOpenedGapEl = null;
        await sleep(100);
        continue;
      }

      // Case B: Standard <input> / <textarea> / [contenteditable] blanks (including Catalyst ef-writing-gap-task)
      let inputDom =
        (targetKey && inputDomMap.get(targetKey)) ||
        (initialInputs[i] && initialInputs[i].el) ||
        null;
      let targetId = targetKey || (initialInputs[i] && initialInputs[i].id) || `input-${i + 1}`;

      if (!inputDom || !inputDom.isConnected || !isVisible(inputDom)) {
        const st = inspectState();
        const inputEls = st.elements.filter((e) => e.type === "input");
        const fallbackMeta =
          (targetKey && inputEls.find((e) => e.id === targetKey)) ||
          inputEls.find((e) => !e.text || e.text === "___") ||
          inputEls[0] ||
          null;
        targetId = fallbackMeta ? fallbackMeta.id : targetId;
        inputDom = fallbackMeta ? resolveElement(fallbackMeta.id) : null;
      }

      if (!inputDom) {
        const stNow = inspectState();
        const avail = stNow.elements.filter((e) => e.type === "input").length;
        return {
          success: false,
          error: `No gap button or input element found for "${word}" (index ${i + 1}, inputs available: ${avail})`,
          filled
        };
      }
      await simulateType(inputDom, word, 6);

      // Catalyst ef-writing-gap-task requires clicking button.typing-status to commit each typed gap!
      // Poll up to 420ms for button.typing-status to mount, then click and verify commit.
      let typingSubmitBtn = null;
      const findBtnStart = Date.now();
      while (Date.now() - findBtnStart < 420) {
        typingSubmitBtn = findTypingStatusButton(inputDom);
        if (typingSubmitBtn) break;
        await sleep(45);
      }
      if (typingSubmitBtn) {
        for (let attempt = 0; attempt < 2; attempt++) {
          await simulateClick(typingSubmitBtn);
          const commitStart = Date.now();
          let committed = false;
          while (Date.now() - commitStart < 420) {
            await sleep(40);
            if (
              !inputDom.isConnected ||
              !isVisible(inputDom) ||
              !typingSubmitBtn.isConnected ||
              !isVisible(typingSubmitBtn)
            ) {
              committed = true;
              break;
            }
          }
          if (committed) break;
          typingSubmitBtn = findTypingStatusButton(inputDom);
          if (!typingSubmitBtn) break;
        }
      }
      filled.push(`${targetId}=${word}`);
      await sleep(140);
    }

    // Post-fill verification: ensure all gap buttons are committed and next-1 unlocks cleanly
    if (initialGapButtons.length > 0) {
      await sleep(150);
      const docsCurrent = getAllDocs();
      for (const doc of docsCurrent) {
        const deselected = doc.querySelectorAll(".drawer-option.deselected, div.drawer-option.deselected");
        for (const dOpt of deselected) {
          if (isVisible(dOpt)) {
            await simulateClick(dOpt);
            await sleep(80);
          }
        }
      }

      let stNow = inspectState();
      // On regular lessons (never Progress Tests!), if any selection gap remained unfilled (e.g. two words were swapped),
      // automatically finish the remaining gaps using the autonomous selection-gap solver!
      if (!stNow.canProceed && !stNow.isProgressTest) {
        const subSolve = await solveSelectionGaps();
        if (subSolve && Array.isArray(subSolve.filled) && subSolve.filled.length > 0) {
          filled.push(...subSolve.filled);
        }
      }
    }

    // Wait briefly for Next/Check button to unlock after committing all gaps
    const unlockStart = Date.now();
    while (Date.now() - unlockStart < 600) {
      if (probeFastStatus().canProceed) break;
      await sleep(50);
    }

    return {
      success: true,
      message: `Filled ${filled.length} gaps: ${filled.join(", ")}`,
      filled
    };
  }

  // Check if a state represents an active exercise requiring agent decision
  function isInteractiveExercise(st) {
    if (!st) return false;
    const t = st.exerciseType;
    if (
      t === "matching_pairs" ||
      t === "categorize_columns" ||
      t === "selection_gaps" ||
      t === "fill_in_the_blanks" ||
      t === "writing_essay" ||
      t === "order_sentence" ||
      t === "order_dialogue" ||
      t === "multiple_choice" ||
      t === "progress_test_choice" ||
      t === "speaking_practice" ||
      t === "speaking_avatar"
    ) {
      // Self-evaluation screen ("How did you find the task?") is handled automatically by executeAutoNext!
      if (
        t === "multiple_choice" &&
        /how did you find the task/i.test(st.prompt || "")
      ) {
        return false;
      }
      // Passive study flashcards (ef-flashcards-task) are not interactive exercises!
      const docs = getAllDocs();
      if (docs.some((d) => Array.from(d.querySelectorAll("ef-flashcards-task")).some(isVisible))) {
        return false;
      }
      // If end-of-activity summary is visible, it's a passive screen!
      if (isSummaryVisible()) {
        return false;
      }
      // Progress Tests MUST never be treated as passive even if a Next/Skip button is enabled by default!
      if (t === "progress_test_choice" || st.isProgressTest) {
        return true;
      }
      // If canProceed is ALREADY true (e.g. "Correct answers" review screen where old options are disabled), it's passive!
      if (st.canProceed && t !== "speaking_avatar" && t !== "speaking_practice") {
        return false;
      }
      return true;
    }
    return false;
  }

  // Scroll scrollable panels + iframe viewports so IntersectionObserver-gated reading cards unlock reliably
  function scrollContainerElements(docs, deltaY = null) {
    let scrolledAny = false;
    const scrolledWindows = new Set();
    const selector =
      ".task-area, [cdkscrollable], .tasks-scroll-internal, .scrollable-panel, [class*='scrollable'], .content, .reading-activity__content, .task-wp";
    for (const doc of docs || getAllDocs()) {
      const scrollables = Array.from(doc.querySelectorAll(selector));
      const rootScroller = doc.scrollingElement || doc.documentElement;
      if (rootScroller && !scrollables.includes(rootScroller)) scrollables.push(rootScroller);
      if (doc.body && !scrollables.includes(doc.body)) scrollables.push(doc.body);

      for (const el of scrollables) {
        if (el.scrollHeight > el.clientHeight) {
          if (deltaY === null) {
            const maxTop = el.scrollHeight;
            el.scrollTop = Math.floor(maxTop * 0.5);
            el.dispatchEvent(new Event("scroll", { bubbles: true }));
            el.scrollTop = maxTop;
          } else {
            el.scrollTop += deltaY;
          }
          el.dispatchEvent(new Event("scroll", { bubbles: true }));
          scrolledAny = true;
        }
      }
      const win = (doc && doc.defaultView) || null;
      if (win && !scrolledWindows.has(win) && typeof win.scrollBy === "function") {
        scrolledWindows.add(win);
        try {
          win.scrollBy({ top: deltaY === null ? 1000 : deltaY, behavior: "instant" });
          scrolledAny = true;
        } catch (_) {}
      }
    }
    if (typeof window !== "undefined" && !scrolledWindows.has(window) && typeof window.scrollBy === "function") {
      try {
        window.scrollBy({ top: deltaY === null ? 1000 : deltaY, behavior: "instant" });
      } catch (_) {}
    }
    return scrolledAny;
  }

  // Click Angular's overlay Play controls on passive intro/reading media cards (unlocks video_stage in ~100ms)
  async function clickPassiveMediaControls(docs) {
    let clickedAny = false;
    for (const doc of docs || getAllDocs()) {
      const mediaBtns = Array.from(
        doc.querySelectorAll(
          ".audio-btn, button[aria-label^='Play audio'], button[aria-label^='Play video'], button[data-qa='media-playback-control']"
        )
      ).filter((b) => isVisible(b) && !b.disabled);
      for (const b of mediaBtns) {
        await simulateClick(b);
        await sleep(80);
        clickedAny = true;
      }
    }
    return clickedAny;
  }

  // Fast-forward passive video/audio cleanly under Firefox & Chrome autoplay policies by muting before play(),
  // waiting for network Range buffering if remote src is present, with direct duration + timeupdate/ended fallback.
  async function fastForwardPassiveMedia(docs) {
    docs = docs || getAllDocs();
    let count = 0;
    let hasRemoteSrc = false;
    for (const doc of docs) {
      for (const v of Array.from(doc.querySelectorAll("video, audio"))) {
        try {
          if (isFinite(v.duration) && v.duration > 0 && !v.ended) {
            if (v.currentSrc || v.getAttribute("src") || (v.querySelector && v.querySelector("source[src]"))) {
              hasRemoteSrc = true;
            }
            v.muted = true;
            v.defaultMuted = true;
            v.currentTime = Math.max(0, v.duration - 0.35);
            try {
              const p = v.play();
              if (p && typeof p.catch === "function") p.catch(() => {});
            } catch (_) {}
            count++;
          }
        } catch (_) {}
      }
    }
    if (count === 0) return 0;

    const maxWaitMs = hasRemoteSrc ? 2200 : 900;
    const waitStart = Date.now();
    while (Date.now() - waitStart < maxWaitMs) {
      await sleep(80);
      const allEnded = docs.every((doc) =>
        Array.from(doc.querySelectorAll("video, audio")).every(
          (v) => !isFinite(v.duration) || v.duration <= 0 || v.ended
        )
      );
      if (allEnded) break;
    }

    // Fallback if browser still blocked playback: snap to duration and emit timeupdate + ended
    for (const doc of docs) {
      for (const v of Array.from(doc.querySelectorAll("video, audio"))) {
        try {
          if (isFinite(v.duration) && v.duration > 0 && !v.ended) {
            v.currentTime = v.duration;
            v.dispatchEvent(new Event("timeupdate"));
            v.dispatchEvent(new Event("ended"));
          }
        } catch (_) {}
      }
    }
    await sleep(180);
    return count;
  }

  // Turbo Action 5: Auto-Fast-Forward ("next" / "ff")
  // Advances from current screen and automatically glides through consecutive passive screens
  // (reading cards, "Correct answers" review, self-evaluation, AI feedback, "Step passed!" summary, Lesson Overview)
  async function executeAutoNext(maxHops = 9) {
    const autoReadNotes = [];
    let hops = 0;

    for (let step = 0; step < maxHops; step++) {
      await dismissOverlaysIfPresent();
      await waitUntilUnlocked(1500);
      let st = inspectState();

      if (st.exerciseType === "lesson_completed") {
        return {
          success: true,
          message: "Lesson completed (all steps passed). Run 'efekta lesson next --json -c' to move to the next lesson.",
          hops,
          autoReadNotes
        };
      }

      if (st.exerciseType === "human_verification_required") {
        return {
          success: false,
          error: "Human verification (Cloudflare Turnstile) is displayed in the browser. Complete it manually.",
          hops,
          autoReadNotes
        };
      }

      // Avatar dialogue: NEVER fast-forward (seeking its video skips every question). Hand over to `dialogue`.
      if (isAvatarContext(st) && !isSummaryVisible() && !(step === 0 && st.canProceed && st.exerciseType !== "speaking_avatar")) {
        return {
          success: true,
          message: "Avatar dialogue detected - run 'efekta dialogue' (answers every turn automatically).",
          hops,
          autoReadNotes,
          needsDialogue: true
        };
      }

      // On step > 0, stop immediately as soon as we land on an interactive exercise!
      if (step > 0 && isInteractiveExercise(st)) {
        return {
          success: true,
          message: `Advanced ${hops} screen(s) to ${st.exerciseType}`,
          hops,
          autoReadNotes
        };
      }

      // Record note from passive screen before advancing
      const noteParts = [];
      if (st.prompt) noteParts.push(st.prompt);
      if (st.contextText && st.contextText.length > 0) {
        noteParts.push(st.contextText.slice(0, 4).join(" | "));
      }
      if (noteParts.length > 0) {
        const note = noteParts.join(" — ").slice(0, 260);
        if (!autoReadNotes.includes(note)) autoReadNotes.push(note);
      }

      let clickedTarget = "";

      // Priority 0.5: Unlock passive video stage immediately via Angular's overlay Play button, then fast-forward media if still locked
      const isInteractiveTask =
        st.exerciseType === "speaking_avatar" ||
        st.exerciseType === "speaking_practice" ||
        (st.agentHint && st.agentHint.options && st.agentHint.options.length > 0) ||
        (st.agentHint && st.agentHint.slots && st.agentHint.slots.length > 0) ||
        (st.agentHint && st.agentHint.items && st.agentHint.items.length > 0);

      if (!st.canProceed && !isInteractiveTask && (st.exerciseType === "video_stage" || (st.video && st.video.hasVideo))) {
        const docs = getAllDocs();
        let mediaHandled = await clickPassiveMediaControls(docs);
        if (mediaHandled) {
          await sleep(160);
          st = inspectState();
        }
        if (!st.canProceed && (!st.video || !st.video.ended || mediaHandled)) {
          const seekCount = await fastForwardPassiveMedia(docs);
          if (seekCount > 0) {
            mediaHandled = true;
            st = inspectState();
          }
        }
        if (mediaHandled && st.canProceed && st.nextButtonId) {
          const btn = resolveElement(st.nextButtonId);
          if (btn) {
            await simulateClick(btn);
            clickedTarget = st.nextButtonId;
          }
        }
      }

      // Priority 0: Self-evaluation screen ("How did you find the task?") -> auto-pick option & click "Generate feedback"
      if (/how did you find the task/i.test(st.prompt || "")) {
        const docs = getAllDocs();
        for (const doc of docs) {
          const evalOpts = Array.from(
            doc.querySelectorAll("button.self-evaluation-option, .self-evaluation-option")
          ).filter(isVisible);
          if (evalOpts.length > 0) {
            const pickEl = evalOpts[1] || evalOpts[0];
            await simulateClick(pickEl);
            await sleep(160);
          }
          const genBtn = doc.querySelector("button.self-evaluation-submit, .self-evaluation-submit");
          if (genBtn && isVisible(genBtn)) {
            await simulateClick(genBtn);
            clickedTarget = "self-evaluation-submit";
            // Wait up to 4.5s for Efekta's AI feedback screen (next-1) to appear
            const waitStart = Date.now();
            while (Date.now() - waitStart < 4500) {
              await sleep(160);
              if (probeFastStatus().canProceed) break;
            }
            break;
          }
        }
      }

      // Priority 1: Auto-unlock reading/presentation/intro cards by scrolling containers + viewport
      if (!st.canProceed && !isInteractiveTask) {
        const docs = getAllDocs();
        if (scrollContainerElements(docs, null)) {
          await sleep(180);
          st = inspectState();
        }
      }

      // Priority 1: Active Next / Start next step / Continue / Back to lesson overview button
      if (!clickedTarget && st.canProceed && st.nextButtonId) {
        const btn = resolveElement(st.nextButtonId);
        if (btn) {
          await simulateClick(btn);
          clickedTarget = st.nextButtonId;
        }
      }

      // Priority 2: Lesson Overview screen -> click first incomplete ef-lesson-overview-step (or Return to unit overview if all done)
      if (!clickedTarget) {
        const docs = getAllDocs();
        for (const doc of docs) {
          const returnBtn = Array.from(doc.querySelectorAll("button.primary, button")).find(
            (b) => isVisible(b) && /^return to unit overview$/i.test(cleanText(b))
          );
          if (returnBtn) {
            await simulateClick(returnBtn);
            clickedTarget = "return-to-unit-overview";
            break;
          }

          const steps = Array.from(
            doc.querySelectorAll("ef-lesson-overview-step")
          ).filter(isVisible);
          if (steps.length > 0) {
            const incomplete =
              steps.find((s) => {
                const txt = (s.innerText || s.textContent || "").toLowerCase();
                const cls = getClassName(s).toLowerCase();
                return (
                  !cls.includes("completed") &&
                  !cls.includes("passed") &&
                  !txt.includes("completed") &&
                  !s.querySelector(".completed, .passed, [class*='check'], [class*='is-passed']")
                );
              }) || null;
            if (incomplete) {
              await simulateClick(incomplete);
              clickedTarget = "lesson-overview-step";
              break;
            }
          }
        }
      }

      // Priority 3: Optional speaking task with SKIP button on step 0 when 'next' is explicitly invoked (never on Progress Test)
      if (!clickedTarget && step === 0 && !st.isProgressTest) {
        const skipEl = st.elements.find((e) => e.type === "skip_btn" && !e.disabled);
        if (skipEl) {
          const domSkip = resolveElement(skipEl.id);
          if (domSkip) {
            await simulateClick(domSkip);
            clickedTarget = skipEl.id;
          }
        }
      }

      // Priority 4: Step Summary pill when step is already passable (never click arbitrary .can-pass pills backwards!)
      if (!clickedTarget && !isInteractiveTask) {
        const plan = analyzeStepActivities(st);
        if (plan && plan.stepAlreadyPassable && plan.summaryEl) {
          const sumDom = resolveElement(plan.summaryEl.id);
          if (sumDom) {
            await simulateClick(sumDom);
            clickedTarget = plan.summaryEl.id;
          }
        }
      }

      // Priority 5: Presentation/reading cards with audio/video buttons locking Next
      if (!clickedTarget && !st.canProceed) {
        const docs = getAllDocs();
        let unlockedMedia = await clickPassiveMediaControls(docs);
        const mediaSeeked = await fastForwardPassiveMedia(docs);
        if (mediaSeeked > 0) unlockedMedia = true;
        if (unlockedMedia) {
          await sleep(220);
          const checkSt = inspectState();
          if (checkSt.canProceed && checkSt.nextButtonId) {
            const btn = resolveElement(checkSt.nextButtonId);
            if (btn) {
              await simulateClick(btn);
              clickedTarget = checkSt.nextButtonId;
            }
          }
        }
      }

      if (!clickedTarget) {
        if (step === 0) {
          return {
            success: false,
            error: "No active Next, Skip, or Lesson Overview step button available to advance",
            autoReadNotes
          };
        }
        break;
      }

      hops++;

      // Wait for screen transition (poll until DOM changes and settles)
      await sleep(340);
      await waitUntilUnlocked(1500);
      await dismissOverlaysIfPresent();
      const afterSt = inspectState();
      if (isInteractiveExercise(afterSt)) {
        return {
          success: true,
          message: `Advanced ${hops} screen(s) to ${afterSt.exerciseType}`,
          hops,
          autoReadNotes
        };
      }
      await sleep(200);
    }

    const finalSt = inspectState();
    return {
      success: true,
      message: `Fast-forwarded ${hops} screen(s) (current: ${finalSt.exerciseType})`,
      hops,
      autoReadNotes
    };
  }

  // Turbo Action 6: Real-Speech Voice Engine ("speak [text|all|ref]")
  // Speaks a single phrase using either the page's own native reference audio ("Play audio")
  // or synthesized English TTS via the Go daemon (/api/tts), streaming into the one-shot armed microphone!
  async function speakSinglePhrase(customSpec = "") {
    await dismissOverlaysIfPresent();
    const log = [];

    const docs = getAllDocs();
    const hasChoicesOrMic = docs.some((d) =>
      d.querySelector(
        "ef-multiple-choice-speech-task-response-option, .response-option, .speech-action-control, .mic-button, button[class*='mic']"
      )
    );

    const media = getMediaStatus();
    if (!hasChoicesOrMic && media.isPlaying && media.hasVideo) {
      log.push("Waiting for avatar video to finish speaking...");
      await waitForCondition("video-end", 6000);
    }

    const speakingInfo = extractSpeakingInfo(docs);
    const st = inspectState();

    const rawSpec = String(customSpec || "").trim();
    const isAutoOrRef =
      !rawSpec ||
      rawSpec.toLowerCase() === "auto" ||
      rawSpec.toLowerCase() === "all" ||
      rawSpec.toLowerCase() === "ref" ||
      rawSpec.toLowerCase() === "reference";

    // 1. Resolve avatar multiple-choice response option (opt-X, A/B/C, 1/2/3, text match)
    let chosenOptionEl = null;
    let chosenOptionText = "";

    const choiceEntries = Array.from(elementRegistry.entries()).filter(([id, el]) => {
      if (!el) return false;
      const tag = (el.tagName || "").toLowerCase();
      const cls = (typeof el.className === "string" ? el.className : "").toLowerCase();
      return (
        tag === "ef-multiple-choice-speech-task-response-option" ||
        cls.includes("response-option") ||
        id.startsWith("opt-")
      );
    });

    if (rawSpec && !isAutoOrRef) {
      const s = rawSpec.toLowerCase().replace(/^["']|["']$/g, "").trim();
      // Match by exact ID ("opt-2")
      for (const [id, el] of choiceEntries) {
        if (id.toLowerCase() === s) {
          chosenOptionEl = el;
          chosenOptionText = idToTextMap.get(id) || cleanText(el);
          break;
        }
      }
      // Match by single letter ("a", "b", "c")
      if (!chosenOptionEl && /^[a-z]$/i.test(s)) {
        for (const [id, el] of choiceEntries) {
          const t = idToTextMap.get(id) || cleanText(el);
          if (new RegExp(`^${s}\\s*[:.)-]`, "i").test(t)) {
            chosenOptionEl = el;
            chosenOptionText = t;
            break;
          }
        }
      }
      // Match by single digit ("1", "2", "3") -> maps to opt-1, opt-2...
      if (!chosenOptionEl && /^[1-9]$/.test(s)) {
        const targetId = `opt-${s}`;
        for (const [id, el] of choiceEntries) {
          if (id.toLowerCase() === targetId) {
            chosenOptionEl = el;
            chosenOptionText = idToTextMap.get(id) || cleanText(el);
            break;
          }
        }
      }
      // Match by substring in option text
      if (!chosenOptionEl && choiceEntries.length > 0) {
        for (const [id, el] of choiceEntries) {
          const t = idToTextMap.get(id) || cleanText(el);
          if (t.toLowerCase().includes(s)) {
            chosenOptionEl = el;
            chosenOptionText = t;
            break;
          }
        }
      }
    } else if (choiceEntries.length > 0 && !speakingInfo.isSpeakingPractice) {
      // Default to first option if avatar dialogue options are on screen and no specific spec was provided
      chosenOptionEl = choiceEntries[0][1];
      chosenOptionText = idToTextMap.get(choiceEntries[0][0]) || cleanText(chosenOptionEl);
    }

    let targetPhrase = "";
    if (chosenOptionEl) {
      // Simulate click on the chosen option card so Angular registers the selection
      await simulateClick(chosenOptionEl);
      await sleep(120);
      // Strip any letter prefix ("A: ", "B: ", "C. ") so TTS speaks only the clean sentence
      targetPhrase = chosenOptionText.replace(/^[A-Z]\s*[:.)-]\s*/i, "").trim();
      log.push(`Selected dialogue option: "${chosenOptionText}" (speaking: "${targetPhrase}")`);
    } else if (!isAutoOrRef && rawSpec) {
      targetPhrase = rawSpec.replace(/^["']|["']$/g, "").trim();
    } else {
      targetPhrase =
        speakingInfo.targetPhrase ||
        (st.contextText && st.contextText[0]) ||
        st.prompt ||
        "I think that is a great point and I completely agree.";
    }

    const explicitText = isAutoOrRef ? "" : rawSpec.replace(/^["']|["']$/g, "").trim();
    let preparedClip = null;

    try {
      // Strategy 1: Native Reference Audio Loopback (if "Play audio" button exists and no custom option/text chosen)
      if (!chosenOptionEl && !explicitText && speakingInfo.playAudioBtn) {
        const sinceTs = Date.now() - 50;
        log.push("Clicking 'Play audio' to capture native reference audio...");
        await simulateClick(speakingInfo.playAudioBtn);

        const waitStart = Date.now();
        while (Date.now() - waitStart < 1500) {
          await sleep(90);
          const vStat = await callVoiceBridge({ type: "status" });
          if (
            vStat &&
            vStat.ok &&
            ((vStat.lastAudioPlayback && vStat.lastAudioPlayback.ts >= sinceTs) ||
              (vStat.lastVideoPlayback && vStat.lastVideoPlayback.ts >= sinceTs))
          ) {
            break;
          }
        }

        const prep = await callVoiceBridge({ type: "prepareRef", since: sinceTs }, 5000);
        if (prep && prep.ok) {
          preparedClip = prep;
          log.push(`Prepared native reference audio (${prep.durationMs}ms)`);
        } else if (prep && prep.needFetch) {
          log.push(`Fetching reference audio via extension background: ${prep.needFetch}`);
          const fetched = await new Promise((resolve) => {
            chrome.runtime.sendMessage(
              { type: "FETCH_AUDIO_B64", url: prep.needFetch },
              (r) => resolve(r || { ok: false })
            );
          });
          if (fetched && fetched.ok && fetched.b64) {
            const dec = await callVoiceBridge(
              { type: "prepareAudio", b64: fetched.b64, source: "reference-url" },
              5000
            );
            if (dec && dec.ok) {
              preparedClip = dec;
              log.push(`Prepared fetched reference audio (${dec.durationMs}ms)`);
            }
          }
        }

        // Pause preview audio or wait until Play Audio finishes so mic-1 is unlocked
        for (const doc of docs) {
          doc.querySelectorAll("audio").forEach((a) => {
            try {
              a.pause();
            } catch (_) {}
          });
        }
        await sleep(220);
      }

      // Strategy 2: Synthesize clean English speech via Go Daemon (/api/tts)
      if (!preparedClip) {
        log.push(`Synthesizing English TTS for: "${targetPhrase}"`);
        const ttsResp = await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { type: "SYNTH_TTS_B64", text: targetPhrase, lang: "en" },
            (r) => resolve(r || { ok: false, error: "No response from background TTS" })
          );
        });
        if (!ttsResp || !ttsResp.ok || !ttsResp.b64) {
          return {
            success: false,
            error: `Failed to prepare speech audio: ${(ttsResp && ttsResp.error) || "TTS unavailable"}`,
            log
          };
        }
        const dec = await callVoiceBridge(
          { type: "prepareAudio", b64: ttsResp.b64, source: "tts" },
          5000
        );
        if (!dec || !dec.ok) {
          return {
            success: false,
            error: `Failed to decode TTS audio: ${(dec && dec.error) || "decode error"}`,
            log
          };
        }
        preparedClip = dec;
        log.push(`Prepared English TTS audio (${dec.durationMs}ms)`);
      }

      // Wait up to 4.5s for mic button to be present and enabled
      let micEl = null;
      const micWaitStart = Date.now();
      while (Date.now() - micWaitStart < 4500) {
        const curSt = inspectState();
        const micMeta = curSt.elements.find((e) => e.type === "mic_btn" && !e.disabled);
        if (micMeta) {
          const el = resolveElement(micMeta.id);
          if (el) {
            micEl = el;
            break;
          }
        }
        await sleep(140);
      }
      if (!micEl) {
        // Fallback: resolve whatever mic button is currently in DOM
        for (const doc of docs) {
          const btn = doc.querySelector("button.audio-recorder-btn, [data-qa='audio-record-or-play']");
          if (btn && isVisible(btn)) {
            micEl = btn;
            break;
          }
        }
      }

      if (!micEl) {
        return {
          success: false,
          error: "Microphone button (mic-1) not found or disabled",
          log
        };
      }

      // If mic button is in replay / "Not quite right, please try again" state, click once to reset back to ready
      const initialAria = (micEl.getAttribute("aria-label") || "").toLowerCase();
      if (initialAria.includes("try again") || micEl.querySelector("ef-svg-replay")) {
        log.push("Resetting mic button from replay state...");
        await simulateClick(micEl);
        await sleep(250);
      }

      const clipDurMs = Math.max(1200, Number(preparedClip.durationMs) || 2200);
      const leadMs = 220;
      const tailMs = 1300;

      // Arm one-shot microphone stream injection
      const armRes = await callVoiceBridge({
        type: "arm",
        leadMs,
        tailMs,
        timeoutMs: clipDurMs + 10000
      });
      if (!armRes || !armRes.ok) {
        return {
          success: false,
          error: `Failed to arm voice injector: ${(armRes && armRes.error) || "unknown"}`,
          log
        };
      }

      // Click microphone button to start recording (runs directly in main page JS world)
      const micEfId = micEl.getAttribute("data-efekta-id") || "";
      const micSelector = micEfId
        ? `[data-efekta-id="${micEfId}"]`
        : "button.audio-recorder-btn, [data-qa='audio-record-or-play']";
      const startClickRes = await callVoiceBridge({ type: "click", selector: micSelector });
      if (!startClickRes || !startClickRes.ok) {
        await simulateClick(micEl);
      }
      log.push(`Started speaking (${preparedClip.source}, ${clipDurMs}ms)...`);

      // Wait while phrase plays into Efekta's audio stream
      const minPlayMs = clipDurMs + leadMs;
      const recordWaitMs = Math.min(minPlayMs + 1200, 15000);
      const recStart = Date.now();
      let stoppedAutomatically = false;
      while (Date.now() - recStart < recordWaitMs) {
        await sleep(150);
        const vStat = await callVoiceBridge({ type: "status" });
        if (Date.now() - recStart > 1200 && (!vStat || !vStat.session)) {
          log.push("Recording session did not start, aborting wait");
          break;
        }
        if (vStat && vStat.session && vStat.session.stoppedByPage) {
          stoppedAutomatically = true;
          break;
        }
        if (vStat && vStat.session && vStat.session.playEndedAt) {
          await sleep(350);
          break;
        }
      }

      // Ensure recording is stopped so Efekta submits audio to ASR
      await sleep(250);
      if (!stoppedAutomatically) {
        let isRecording = false;
        let recBtn = null;
        for (const doc of getAllDocs()) {
          const btns = Array.from(
            doc.querySelectorAll("button.audio-recorder-btn, [data-qa='audio-record-or-play']")
          );
          for (const b of btns) {
            const aria = (b.getAttribute("aria-label") || "").toLowerCase();
            const txt = (b.innerText || "").toLowerCase();
            const cls = getClassName(b).toLowerCase();
            if (
              aria.includes("recording") ||
              txt.includes("recording") ||
              cls.includes("recording") ||
              b.querySelector(".recording, ef-svg-stop")
            ) {
              isRecording = true;
              recBtn = b;
              break;
            }
          }
          if (recBtn) break;
        }
        if (isRecording && recBtn) {
          const recEfId = recBtn.getAttribute("data-efekta-id") || "";
          const stopSelector = recEfId
            ? `[data-efekta-id="${recEfId}"]`
            : "button.audio-recorder-btn, [data-qa='audio-record-or-play']";
          const stopClickRes = await callVoiceBridge({ type: "click", selector: stopSelector });
          if (!stopClickRes || !stopClickRes.ok) {
            await simulateClick(recBtn);
          }
          log.push("Clicked mic button once to stop recording");
        }
      } else {
        log.push("Recording stopped automatically by page");
      }

      // Wait up to 6.5s for Efekta ASR grading to complete
      const gradeStart = Date.now();
      let wasRejected = false;
      while (Date.now() - gradeStart < 6500) {
        await sleep(200);
        let isWaiting = false;
        let isCorrect = false;
        let isIncorrect = false;
        for (const doc of docs) {
          if (doc.querySelector(".speech-action-control.waiting_for_assessment")) {
            isWaiting = true;
          }
          if (
            doc.querySelector(
              ".speech-action-control.correct, .speech-action-control.playbackEnabled.correct"
            )
          ) {
            isCorrect = true;
          }
          if (doc.querySelector(".speech-action-control.incorrect")) {
            isIncorrect = true;
          }
        }
        const afterSt = inspectState();
        if (!isWaiting) {
          if (isCorrect || afterSt.canProceed) {
            log.push(`Speech accepted! Next button unlocked (${afterSt.nextButtonId || "passed"}).`);
            return {
              success: true,
              accepted: true,
              rejected: false,
              message: `Spoke "${targetPhrase}" (${preparedClip.source}) and passed!`,
              spokenText: targetPhrase,
              source: preparedClip.source,
              canProceed: true,
              log
            };
          }
          if (isIncorrect) {
            wasRejected = true;
            break;
          }
          if (Date.now() - gradeStart >= 1000) {
            break;
          }
        }
      }

      const endSt = inspectState();
      return {
        success: true,
        accepted: !!endSt.canProceed,
        rejected: wasRejected,
        message: `Spoke "${targetPhrase}" (${preparedClip.source})`,
        spokenText: targetPhrase,
        source: preparedClip.source,
        canProceed: endSt.canProceed,
        log
      };
    } finally {
      // ALWAYS disarm so the user's real physical microphone works normally afterward!
      await callVoiceBridge({ type: "disarm", closeSession: true });
    }
  }

  // Execute "speak" or "speak all" across a single phrase or an entire 5-phrase speaking drill
  async function executeSpeak(spec = "") {
    const raw = String(spec || "").trim().toLowerCase();
    const runAll = raw === "all" || raw === "";
    const docs = getAllDocs();
    const info = extractSpeakingInfo(docs);

    // If not a multi-phrase speaking drill or custom text was specified, speak once
    if (!runAll || (!info.isSpeakingPractice && raw !== "all")) {
      return await speakSinglePhrase(spec);
    }

    const spokenPhrases = [];
    const logs = [];
    for (let itemIdx = 0; itemIdx < 20; itemIdx++) {
      const curDocs = getAllDocs();
      const curInfo = extractSpeakingInfo(curDocs);
      const curSt = inspectState();
      const hasMic = curSt.elements.some((e) => e.type === "mic_btn");
      if (!hasMic) break;

      const res = await speakSinglePhrase("");
      if (res.log) logs.push(...res.log);
      if (!res.success) {
        return {
          success: spokenPhrases.length > 0,
          error: res.error,
          spokenPhrases,
          log: logs
        };
      }
      if (res.spokenText) spokenPhrases.push(res.spokenText);

      const postSt = inspectState();
      if (!postSt.canProceed || !postSt.nextButtonId) {
        break;
      }

      // Check if we are on the final item (e.g. "5 / 5" or "6 / 6") -> leave Next ready for '; next'
      const optList = (postSt.agentHint && postSt.agentHint.options) || [];
      const ctxList = postSt.contextText || [];
      const allText = optList.concat(ctxList).join(" ") + " " + (curInfo.progressText || "");
      const m = allText.match(/(\d+)\s*\/\s*(\d+)/);
      if (m && Number(m[2]) > 0 && Number(m[1]) >= Number(m[2])) {
        break;
      }

      // Otherwise click Next to advance to the next phrase (e.g. 1/5 -> 2/5)
      const nextEl = resolveElement(postSt.nextButtonId);
      if (!nextEl) break;
      await simulateClick(nextEl);
      await sleep(380);
      await waitUntilUnlocked(1500);
    }

    return {
      success: true,
      message: `Completed ${spokenPhrases.length} speaking phrase(s): ${spokenPhrases.join(" | ")}`,
      spokenPhrases,
      log: logs
    };
  }

  // True when nextButtonId is an unsubmitted Check/Submit button rather than a post-answer Next button
  function isCheckOrSubmitButton(st) {
    if (!st || !st.nextButtonId || !Array.isArray(st.elements)) return false;
    const btn = st.elements.find((e) => e.id === st.nextButtonId);
    return !!(btn && /\b(check|submit|проверить)\b/i.test(btn.text || ""));
  }

  // Solver 1: Multiple Choice Smart Solver (Single & Multi-Select with Instant Incorrect Abort)
  async function solveMultipleChoice(delayMs = 100) {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver ('solve choice') is strictly disabled on formal tests to protect your certificate score! Please analyze the question grammatically and use 'pick opt-X; next'."
      };
    }
    await dismissOverlaysIfPresent();
    const initialState = inspectState();
    let candidateMeta = initialState.elements.filter((e) => e.type === "choice" && !e.disabled);
    if (candidateMeta.length === 0) {
      candidateMeta = initialState.elements.filter(
        (e) => e.type === "button" && !e.disabled && e.text.length > 0 && e.type !== "next_btn"
      );
    }

    if (candidateMeta.length === 0) {
      return { success: false, message: "No clickable choice options found on page" };
    }

    // Deduplicate candidate options by text
    const seenTexts = new Set();
    const candidates = [];
    for (const meta of candidateMeta) {
      const clean = (meta.text || "").trim().toLowerCase();
      if (clean && !seenTexts.has(clean)) {
        seenTexts.add(clean);
        candidates.push({ meta, domEl: resolveElement(meta.id), text: meta.text });
      }
    }

    const isElMarkedCorrect = (el) =>
      !!(el && (isCorrectClass(el) || (el.closest && el.closest(".correct, .is-correct"))));
    const isElMarkedIncorrect = (el) =>
      !!(
        el &&
        (isIncorrectClass(el) ||
          (el.closest && el.closest(".incorrect, .is-incorrect")) ||
          (el.querySelector && el.querySelector(".incorrect, .is-incorrect")))
      );

    const clicked = [];
    for (const { meta, domEl, text } of candidates) {
      await waitUntilUnlocked(1200);
      const targetEl = domEl && domEl.isConnected ? domEl : findInteractiveByText(text);
      if (!targetEl) continue;

      // If already selected and marked correct, keep it
      if (isElMarkedCorrect(targetEl)) {
        continue;
      }
      // Skip if already marked incorrect
      if (isElMarkedIncorrect(targetEl)) {
        continue;
      }

      for (let clickTry = 0; clickTry < 2; clickTry++) {
        await simulateClick(targetEl);
        if (clickTry === 0) clicked.push(`${meta.id} ("${text}")`);

        // Zero-mutation fast-poll: abort immediately if marked incorrect (within 30-50ms)!
        let sawOutcome = false;
        let wasIncorrect = false;
        const waitStart = Date.now();
        while (Date.now() - waitStart < Math.max(delayMs, 240)) {
          await sleep(30);
          const fast = probeFastStatus();
          if (fast.canAdvance) {
            const checkSt = inspectState();
            if (checkSt.canProceed && !isCheckOrSubmitButton(checkSt) && !checkSt.feedback.startsWith("incorrect")) {
              return {
                success: true,
                message: `Unlocked progression with ${meta.id} ("${text}")`,
                nextButtonId: checkSt.nextButtonId,
                clicked
              };
            }
          }

          const elNow = targetEl.isConnected ? targetEl : findInteractiveByText(text) || targetEl;
          if (isElMarkedIncorrect(elNow) || fast.hasIncorrectFeedback) {
            sawOutcome = true;
            wasIncorrect = true;
            // In multi-select checkboxes, deselect the wrong option so it doesn't block progress
            if (elNow && (elNow.classList.contains("is-selected") || elNow.getAttribute("aria-checked") === "true")) {
              await simulateClick(elNow);
              await sleep(40);
            }
            break;
          }

          if (isElMarkedCorrect(elNow)) {
            sawOutcome = true;
            break;
          }

          if (fast.hasCheckBtn) {
            sawOutcome = true;
            break;
          }
        }

        if (wasIncorrect) {
          // Wait for Catalyst's .incorrect shake animation lock to clear before clicking the next option!
          await sleep(240);
          await waitUntilUnlocked(1200);
          break;
        }
        if (sawOutcome) {
          break;
        }
        // If click produced neither .correct nor .incorrect nor Check button (swallowed during cooldown), wait and retry once
        await sleep(200);
        await waitUntilUnlocked(1200);
      }

      // Check if a Check/Submit button appeared and needs clicking
      const fastAfter = probeFastStatus();
      if (fastAfter.checkBtnEl) {
        await simulateClick(fastAfter.checkBtnEl);
        await sleep(100);
        const fastPost = probeFastStatus();
        const elAfter = targetEl.isConnected ? targetEl : findInteractiveByText(text) || targetEl;
        const markedInc = isElMarkedIncorrect(elAfter);
        if (fastPost.canAdvance && !markedInc) {
          const afterCheck = inspectState();
          if (
            afterCheck.canProceed &&
            !isCheckOrSubmitButton(afterCheck) &&
            !afterCheck.feedback.startsWith("incorrect")
          ) {
            return {
              success: true,
              message: `Unlocked progression with ${meta.id} ("${text}")`,
              nextButtonId: afterCheck.nextButtonId,
              clicked
            };
          }
        }
        if (markedInc) {
          await sleep(220);
          await waitUntilUnlocked(1200);
        }
      }
    }

    // Final sweep for single-choice: if only 1 enabled non-incorrect choice remains, click it after cooldown
    let finalState = inspectState();
    if (!finalState.canProceed) {
      const remChoices = finalState.elements.filter(
        (e) => e.type === "choice" && !e.disabled && !isIncorrectClass(e.className || "")
      );
      if (remChoices.length === 1) {
        await sleep(220);
        const remEl = resolveElement(remChoices[0].id);
        if (remEl) {
          await simulateClick(remEl);
          clicked.push(`${remChoices[0].id} ("${remChoices[0].text}")`);
          await sleep(200);
          finalState = inspectState();
        }
      }
    }
    if (finalState.canProceed && !isCheckOrSubmitButton(finalState) && !finalState.feedback.startsWith("incorrect")) {
      return { success: true, message: "Completed options and unlocked progression", nextButtonId: finalState.nextButtonId, clicked };
    }

    // Phase 2: Autonomous Multi-Select Solver (for checkboxes needing 2-4 simultaneous selections)
    const isMultiChoice = candidates.some((c) => {
      const el = c.domEl || resolveElement(c.meta.id);
      return el && (el.getAttribute("role") === "checkbox" || el.querySelector("input[type=checkbox]"));
    });
    if (isMultiChoice) {
      // 1. Deselect any currently selected options
      for (const { meta, domEl, text } of candidates) {
        const el = domEl || resolveElement(meta.id) || findInteractiveByText(text);
        if (el && (el.classList.contains("is-selected") || el.getAttribute("aria-checked") === "true")) {
          await simulateClick(el);
          await sleep(50);
        }
      }

      function getCombos(n, k) {
        const result = [];
        function backtrack(start, combo) {
          if (combo.length === k) {
            result.push([...combo]);
            return;
          }
          for (let i = start; i < n; i++) {
            combo.push(i);
            backtrack(i + 1, combo);
            combo.pop();
          }
        }
        backtrack(0, []);
        return result;
      }

      const candEls = candidates.map((c) => c.domEl || resolveElement(c.meta.id) || findInteractiveByText(c.text));
      for (const k of [2, 3, 4]) {
        if (k > candEls.length) break;
        const combos = getCombos(candEls.length, k);
        for (const combo of combos) {
          for (const idx of combo) {
            if (candEls[idx]) await simulateClick(candEls[idx]);
            await sleep(40);
          }
          const stAfter = inspectState();
          if (stAfter.canProceed && !isCheckOrSubmitButton(stAfter) && !stAfter.feedback.startsWith("incorrect")) {
            return {
              success: true,
              message: `Unlocked multi-select progression with combo [${combo.map(i => candidates[i].text).join(", ")}]`,
              nextButtonId: stAfter.nextButtonId,
              clicked
            };
          }
          const chk = stAfter.elements.find((e) => e.type === "next_btn" && !e.disabled && /\b(check|submit|проверить)\b/i.test(e.text));
          if (chk) {
            const chkEl = resolveElement(chk.id);
            if (chkEl) {
              await simulateClick(chkEl);
              await sleep(80);
              const postChk = inspectState();
              if (postChk.canProceed && !isCheckOrSubmitButton(postChk) && !postChk.feedback.startsWith("incorrect")) {
                return {
                  success: true,
                  message: `Unlocked multi-select progression with combo [${combo.map(i => candidates[i].text).join(", ")}]`,
                  nextButtonId: postChk.nextButtonId,
                  clicked
                };
              }
            }
          }
          for (const idx of combo) {
            if (candEls[idx]) await simulateClick(candEls[idx]);
            await sleep(40);
          }
        }
      }
    }

    const postState = inspectState();
    const solved = postState.canProceed && !isCheckOrSubmitButton(postState) && !postState.feedback.startsWith("incorrect");
    return {
      success: solved,
      message: solved
        ? "Completed options and unlocked progression"
        : "Tested choice options; inspect state for multi-select",
      clicked
    };
  }

  // Skip all phrases of a pronunciation drill in 1 shot (disabled on Progress Tests)
  async function executeSkipDrill() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: skipping speaking tasks is disabled on formal assessments."
      };
    }
    let skipped = 0;
    const t0 = Date.now();
    for (let guard = 0; guard < 20 && Date.now() - t0 < 15000; guard++) {
      await dismissOverlaysIfPresent();
      await waitUntilUnlocked(1000);
      const st = inspectState();
      if (st.exerciseType !== "speaking_practice") break;
      const skipBtnMeta = st.elements.find((e) => e.type === "skip_btn" && !e.disabled);
      if (!skipBtnMeta) break;
      const skipEl = resolveElement(skipBtnMeta.id);
      if (!skipEl) break;
      await simulateClick(skipEl);
      skipped++;
      await sleep(150);
    }
    const nextRes = await executeAutoNext(9);
    const nextMsg = nextRes.message || nextRes.error || "stopped";
    return {
      success: true,
      message: `Skipped ${skipped} pronunciation drill phrase(s) and advanced (${nextMsg})`,
      skipped,
      nextResult: nextRes
    };
  }

  // Solver 2: Sentence Ordering Heuristic (Capitalization + End Punctuation)
  async function solveSentenceHeuristic() {
    const state = inspectState();
    const items = state.elements.filter((e) => e.type === "draggable" && e.text.length > 0);
    const slots = state.elements.filter((e) => e.type === "drop_target");

    if (items.length === 0) {
      return { success: false, message: "No draggable word tokens found" };
    }

    const nonICapitalized = items.filter(
      (it) => it.text !== "I" && !it.text.startsWith("I'") && /^[A-ZА-ЯЁ]/.test(it.text)
    );
    const iWords = items.filter((it) => it.text === "I" || it.text.startsWith("I'"));
    const firstCandidates = nonICapitalized.length > 0 ? nonICapitalized : iWords;
    const lastCandidates = items.filter((it) => /[.?!…]+["'”’)]*$/.test(it.text));

    const firstWord = firstCandidates[0] || null;
    const lastWord = lastCandidates[0] || null;
    const middleWords = items.filter(
      (it) =>
        (!firstWord || it.id !== firstWord.id) &&
        (!lastWord || it.id !== lastWord.id)
    );

    return {
      success: true,
      message: "Analyzed sentence tokens with capitalization and punctuation heuristics",
      analysis: {
        prompt: state.prompt,
        contextText: state.contextText,
        totalWords: items.length,
        totalSlots: slots.length,
        firstWord: firstWord ? { id: firstWord.id, text: firstWord.text } : null,
        lastWord: lastWord ? { id: lastWord.id, text: lastWord.text } : null,
        middleWords: middleWords.map((w) => ({ id: w.id, text: w.text })),
        allWords: items.map((w) => ({ id: w.id, text: w.text })),
        slots: slots.map((s) => ({ id: s.id, text: s.text }))
      }
    };
  }

  // Solver 3: Smart Speaking Solver
  // - On pronunciation / speaking practice drills (ef-speaking-practice-task): speaks all phrases with native/TTS audio!
  // - On AI Avatar dialogues: speaks chosen multiple-choice response option cleanly with TTS audio.
  async function solveSpeakingTask() {
    const docs = getAllDocs();
    const info = extractSpeakingInfo(docs);

    // Case 1: Speaking practice drill (target phrase / Play Audio button) -> real speech!
    if (info.isSpeakingPractice || info.targetPhrase || info.playAudioBtn) {
      return await executeSpeak("all");
    }

    const log = [];
    const media = getMediaStatus();
    if (media.isPlaying && media.hasVideo) {
      log.push("Waiting for avatar video to finish speaking...");
      await waitForCondition("video-end", 20000);
    }

    // Check if avatar dialogue has choices A, B, C visible
    const st = inspectState();
    const choiceEls = (st.elements || []).filter(
      (e) =>
        e.type === "choice" &&
        !e.disabled &&
        (e.tag === "ef-multiple-choice-speech-task-response-option" ||
          (e.className || "").includes("response-option") ||
          (e.text && /^[A-Z]\s*:/i.test(e.text)))
    );

    let target = "";
    if (choiceEls.length > 0) {
      target = choiceEls[0].id || "opt-1";
      log.push(`Avatar dialogue detected with ${choiceEls.length} choices. Speaking ${target}...`);
    }

    const res = await speakSinglePhrase(target);
    if (res.log) log.push(...res.log);
    const afterSt = inspectState();
    return {
      success: res.success || afterSt.canProceed,
      message: res.message || (afterSt.canProceed ? "Passed speaking task" : "Spoke phrase"),
      canProceed: afterSt.canProceed,
      spokenText: res.spokenText,
      log
    };
  }

  // ==========================================================================================
  // AUTONOMOUS REGULAR-LESSON SOLVERS (Selection Gaps, Categorize, Pairs, Dialogue Order, Blanks)
  // Strictly disabled on Progress Tests (isProgressTest() === true) to safeguard exam scores.
  // ==========================================================================================

  // Solver 4: Autonomous Selection-Gaps Solver (trials enabled drawer options per gap until committed)
  async function solveSelectionGaps() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver ('solve gaps') is strictly disabled on formal assessments."
      };
    }
    await dismissOverlaysIfPresent();
    const docs = getAllDocs();
    const triedByGap = new WeakMap();
    const filled = [];

    const getGapButtons = () => {
      const list = [];
      for (const doc of docs) {
        list.push(
          ...Array.from(doc.querySelectorAll("button.selection-gap-button")).filter((b) => {
            if (!isVisible(b)) return false;
            return !isCorrectClass(b);
          })
        );
      }
      return list;
    };

    for (let guard = 0; guard < 24; guard++) {
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) break;

      const gaps = getGapButtons();
      if (gaps.length === 0) break;

      const gapBtn = gaps[0];
      if (!triedByGap.has(gapBtn)) triedByGap.set(gapBtn, new Set());
      const triedSet = triedByGap.get(gapBtn);

      // Open drawer for gapBtn if not currently open for it
      let opts = getVisibleDrawerOptionNodes(docs);
      if (opts.length === 0 || lastOpenedGapEl !== gapBtn) {
        const prevNodes = new Set(opts);
        await simulateClick(gapBtn);
        lastOpenedGapEl = gapBtn;
        const wStart = Date.now();
        while (Date.now() - wStart < 550) {
          await sleep(35);
          opts = getVisibleDrawerOptionNodes(docs);
          if (opts.length > 0 && (prevNodes.size === 0 || opts.some((o) => !prevNodes.has(o)) || Date.now() - wStart >= 200)) {
            break;
          }
        }
        if (opts.length === 0) {
          await simulateClick(gapBtn);
          lastOpenedGapEl = gapBtn;
          const rStart = Date.now();
          while (Date.now() - rStart < 450) {
            await sleep(35);
            opts = getVisibleDrawerOptionNodes(docs);
            if (opts.length > 0) break;
          }
        }
      }

      const candidates = opts.filter((o) => {
        if (isDisabledClass(o) || isIncorrectClass(o)) return false;
        const t = cleanText(o).toLowerCase();
        return t && !triedSet.has(t);
      });
      const pool =
        candidates.length > 0
          ? candidates
          : opts.filter((o) => !isDisabledClass(o));

      if (pool.length === 0) break;

      let gapSolved = false;
      for (const opt of pool) {
        const wordText = cleanText(opt);
        triedSet.add(wordText.toLowerCase());
        await simulateClick(opt);

        const cStart = Date.now();
        let wasWrong = false;
        while (Date.now() - cStart < 420) {
          await sleep(35);
          if (!gapBtn.isConnected || !isVisible(gapBtn)) {
            gapSolved = true;
            break;
          }
          if (isIncorrectClass(gapBtn) || isIncorrectClass(opt)) {
            wasWrong = true;
            break;
          }
          if (isCorrectClass(gapBtn) || isCorrectClass(opt)) {
            gapSolved = true;
            break;
          }
        }

        if (gapSolved) {
          filled.push(wordText);
          lastOpenedGapEl = null;
          await sleep(100);
          break;
        }
        if (wasWrong) {
          await sleep(220);
          await waitUntilUnlocked(1000);
          // Re-open gapBtn drawer if it closed after wrong click
          if (getVisibleDrawerOptionNodes(docs).length === 0 && gapBtn.isConnected && isVisible(gapBtn)) {
            await simulateClick(gapBtn);
            lastOpenedGapEl = gapBtn;
            await sleep(140);
          }
        }
      }
    }

    const endSt = inspectState();
    return {
      success: endSt.canProceed || getGapButtons().length === 0,
      message: `Solved selection gaps (${filled.length} filled: ${filled.join(", ")})`,
      filled
    };
  }

  // Solver 5: Autonomous Categorize-Columns Solver (trials category slots per item, skipping distractor items)
  async function solveCategorizeColumns() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver ('solve sort') is strictly disabled on formal assessments."
      };
    }
    await dismissOverlaysIfPresent();
    const sorted = [];
    const triedByItem = new Map();
    const exhaustedItems = new Set();

    for (let guard = 0; guard < 36; guard++) {
      await waitUntilUnlocked(2400);
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) break;

      const allDragEls = st.elements.filter((e) => e.type === "draggable");
      const dragEls = allDragEls.filter((e) => !e.disabled);
      const slotEls = st.elements.filter((e) => e.type === "drop_target" && !e.disabled);
      if (dragEls.length === 0 || slotEls.length === 0) {
        if (allDragEls.some((e) => e.disabled)) {
          await sleep(250);
          continue;
        }
        break;
      }

      const itemMeta = dragEls.find((e) => !exhaustedItems.has(e.text || e.id)) || null;
      if (!itemMeta) break;
      const itemEl = resolveElement(itemMeta.id);
      if (!itemEl) break;

      const itemKey = itemMeta.text || itemMeta.id;
      if (!triedByItem.has(itemKey)) triedByItem.set(itemKey, new Set());
      const triedSlots = triedByItem.get(itemKey);

      const candidateSlots = slotEls.filter((s) => !triedSlots.has(s.text || s.id));
      if (candidateSlots.length === 0) {
        exhaustedItems.add(itemKey);
        continue;
      }

      let committed = false;
      for (const slotMeta of candidateSlots) {
        triedSlots.add(slotMeta.text || slotMeta.id);
        const slotEl = resolveElement(slotMeta.id);
        if (!slotEl || !itemEl.isConnected) break;

        await simulateClick(itemEl);
        await sleep(85);
        await simulateClick(slotEl);

        const cStart = Date.now();
        let wasWrong = false;
        while (Date.now() - cStart < 600) {
          await sleep(40);
          if (!itemEl.isConnected || !isVisible(itemEl)) {
            committed = true;
            break;
          }
          if (isIncorrectClass(itemEl) || isIncorrectClass(slotEl) || isDisabledClass(itemEl)) {
            wasWrong = true;
            break;
          }
          if (isCorrectClass(itemEl)) {
            committed = true;
            break;
          }
        }

        if (committed) {
          sorted.push(`${itemMeta.text} -> ${slotMeta.text}`);
          await sleep(90);
          break;
        }
        if (wasWrong) {
          await sleep(260);
          await waitUntilUnlocked(2400);
        }
      }
      if (!committed && triedSlots.size >= slotEls.length) {
        exhaustedItems.add(itemKey);
      }
    }

    const endSt = inspectState();
    return {
      success: endSt.canProceed || endSt.elements.filter((e) => e.type === "draggable" && !e.disabled).length === 0,
      message: `Auto-sorted ${sorted.length} items: ${sorted.join(" | ")}`,
      sorted
    };
  }

  // Solver 6: Autonomous Matching-Pairs Solver (handles both slot:item and tap-to-match item:item cards)
  async function solveMatchingPairs() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver ('solve pair') is strictly disabled on formal assessments."
      };
    }
    await dismissOverlaysIfPresent();
    const matched = [];
    const triedPairs = new Set();

    // Only .correct or detached/hidden means matched; .disabled alone is a temporary wrong-pair cooldown!
    const isCardDone = (el) => {
      if (!el || !el.isConnected || !isVisible(el)) return true;
      return isCorrectClass(el) || (el.parentElement && isCorrectClass(el.parentElement));
    };
    const isCardCoolingDown = (el) => {
      if (!el || !el.isConnected || !isVisible(el)) return false;
      if (isCorrectClass(el)) return false;
      return isDisabledClass(el) || isIncorrectClass(el) || !!el.disabled;
    };

    let usedHeuristic = false;

    for (let guard = 0; guard < 36; guard++) {
      await waitUntilUnlocked(2400);
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) break;

      const allSlots = st.elements.filter((e) => e.type === "drop_target");
      const allDrags = st.elements.filter((e) => e.type === "draggable");
      const slotEls = allSlots.filter((e) => !e.disabled);
      const dragEls = allDrags.filter((e) => !e.disabled);

      // If cards are still in wrong-attempt cooldown, wait rather than exiting early
      if (
        (allSlots.length > 0 && (slotEls.length === 0 || dragEls.length === 0)) ||
        (allSlots.length === 0 && allDrags.length >= 2 && dragEls.length < 2)
      ) {
        await sleep(300);
        continue;
      }

      // Case A: Left slots + right items
      if (slotEls.length > 0 && dragEls.length > 0) {
        const activeSlots = slotEls.filter((s) => {
          const dom = resolveElement(s.id);
          return !isCardDone(dom) && !isCardCoolingDown(dom);
        });
        const activeItems = dragEls.filter((i) => {
          const dom = resolveElement(i.id);
          return !isCardDone(dom) && !isCardCoolingDown(dom);
        });
        if (activeSlots.length === 0 || activeItems.length === 0) {
          const anyPending = allSlots.some((s) => !isCardDone(resolveElement(s.id)));
          if (anyPending) {
            await sleep(300);
            continue;
          }
          break;
        }

        const leftMeta =
          activeSlots.find((s) => activeItems.some((r) => !triedPairs.has(`${s.text}||${r.text}`))) ||
          activeSlots[0];
        const leftEl = resolveElement(leftMeta.id);
        if (!leftEl) break;

        const candidates = activeItems.filter((r) => !triedPairs.has(`${leftMeta.text}||${r.text}`));
        const pool = candidates.length > 0 ? candidates : activeItems;

        for (const rightMeta of pool) {
          triedPairs.add(`${leftMeta.text}||${rightMeta.text}`);
          const rightEl = resolveElement(rightMeta.id);
          if (!rightEl || isCardDone(leftEl) || isCardCoolingDown(leftEl)) break;

          await simulateClick(leftEl);
          await sleep(85);
          await simulateClick(rightEl);

          let paired = false;
          let wasWrong = false;
          const wStart = Date.now();
          while (Date.now() - wStart < 560) {
            await sleep(40);
            if (isCardDone(leftEl) || isCardDone(rightEl)) {
              paired = true;
              break;
            }
            if (isCardCoolingDown(leftEl) || isCardCoolingDown(rightEl)) {
              wasWrong = true;
              break;
            }
          }
          if (paired) {
            matched.push(`${leftMeta.text} -> ${rightMeta.text}`);
            await sleep(90);
            break;
          }
          if (wasWrong) {
            await sleep(260);
            await waitUntilUnlocked(2400);
          }
        }
        continue;
      }

      // Case B: Tap-to-match cards (no slots, all cards are draggables)
      const activeCards = dragEls.filter((c) => {
        const dom = resolveElement(c.id);
        return !isCardDone(dom) && !isCardCoolingDown(dom);
      });
      if (activeCards.length < 2) {
        const anyPending = allDrags.filter((c) => !isCardDone(resolveElement(c.id))).length >= 2;
        if (anyPending) {
          await sleep(300);
          continue;
        }
        break;
      }

      const sug = suggestImageWordPairs(activeCards);
      if (sug && sug.pairs.length > 0 && !usedHeuristic) {
        usedHeuristic = true;
        const spec = sug.pairs.map((p) => `${p.img}:${p.word}`).join(", ");
        await executePair(spec);
        continue;
      }

      const firstMeta = activeCards[0];
      const firstEl = resolveElement(firstMeta.id);
      if (!firstEl) break;
      const others = activeCards.slice(1).filter((c) => !triedPairs.has(`${firstMeta.text}||${c.text}`));
      const pool = others.length > 0 ? others : activeCards.slice(1);

      for (const secondMeta of pool) {
        triedPairs.add(`${firstMeta.text}||${secondMeta.text}`);
        triedPairs.add(`${secondMeta.text}||${firstMeta.text}`);
        const secondEl = resolveElement(secondMeta.id);
        if (!secondEl || isCardDone(firstEl) || isCardCoolingDown(firstEl)) break;

        await simulateClick(firstEl);
        await sleep(85);
        await simulateClick(secondEl);

        let paired = false;
        let wasWrong = false;
        const wStart = Date.now();
        while (Date.now() - wStart < 560) {
          await sleep(40);
          if (isCardDone(firstEl) || isCardDone(secondEl)) {
            paired = true;
            break;
          }
          if (isCardCoolingDown(firstEl) || isCardCoolingDown(secondEl)) {
            wasWrong = true;
            break;
          }
        }
        if (paired) {
          matched.push(`${firstMeta.text} -> ${secondMeta.text}`);
          await sleep(90);
          break;
        }
        if (wasWrong) {
          await sleep(260);
          await waitUntilUnlocked(2400);
        }
      }
    }

    const endSt = inspectState();
    return {
      success: endSt.canProceed,
      message: `Auto-matched ${matched.length} pairs: ${matched.join(" | ")}`,
      matched
    };
  }

  // Solver 7: Autonomous Order-Dialogue Solver (ef-sequencing-task)
  // Uses Catalyst's per-slot locking after clicking Check: any item in its true slot loses .is-unassessed and locks!
  async function solveOrderDialogue() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver ('solve order') is strictly disabled on formal assessments."
      };
    }
    await dismissOverlaysIfPresent();
    const docs = getAllDocs();
    const triedByPos = new Map();

    const getSortItems = () => {
      const list = [];
      for (const doc of docs) {
        const items = Array.from(doc.querySelectorAll("ef-sequencing-sort-column-item")).filter(isVisible);
        if (items.length > 0) {
          list.push(...items);
        } else {
          list.push(...Array.from(doc.querySelectorAll("ef-sequencing-task .cdk-drag, .cdk-drag")).filter(isVisible));
        }
      }
      return list;
    };

    const isItemUnlocked = (el) => {
      if (!el) return false;
      if (isCorrectClass(el) || el.querySelector(".is-correct, .correct")) {
        return false;
      }
      if (hasClassToken(el, "is-unassessed") || el.querySelector(".is-unassessed")) {
        return true;
      }
      // If no items have .is-unassessed yet, treat as unlocked until Check locks them
      const all = getSortItems();
      const anyUnassessed = all.some(
        (x) => hasClassToken(x, "is-unassessed") || x.querySelector(".is-unassessed")
      );
      return !anyUnassessed;
    };

    const findCheckBtn = () => {
      for (const doc of docs) {
        const btn = Array.from(
          doc.querySelectorAll("button.check-task-button, button.next-task-button")
        ).find((b) => isVisible(b) && /\b(check|submit|проверить)\b/i.test(cleanText(b)));
        if (btn) return btn;
      }
      return null;
    };

    if (!findCheckBtn()) {
      return {
        success: false,
        message: "No Check button found for order_dialogue; requires manual ordering"
      };
    }

    const clickCheckBtn = async () => {
      const btn = findCheckBtn();
      if (btn && !btn.disabled) {
        await simulateClick(btn);
        await sleep(260);
        await waitUntilUnlocked(1200);
        return true;
      }
      return false;
    };

    // Ensure data-efekta-id attributes are assigned before any cdkSort drag
    inspectState();

    // Initial check: if Check is disabled before any drag, swap the last two items to enable Check
    let checkedInit = await clickCheckBtn();
    if (!checkedInit) {
      inspectState();
      const initItems = getSortItems();
      if (initItems.length >= 2 && !(inspectState().canProceed && !isCheckOrSubmitButton(inspectState()))) {
        await simulateDragAndDrop(initItems[initItems.length - 1], initItems[initItems.length - 2]);
        await sleep(160);
        await clickCheckBtn();
      }
    }

    let moves = 0;
    for (let round = 0; round < 28; round++) {
      await waitUntilUnlocked(1200);
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) {
        return {
          success: true,
          message: `Auto-ordered dialogue sequence in ${moves} move(s)`,
          moves
        };
      }

      const items = getSortItems();
      if (items.length < 2) break;

      const firstUnlockedIdx = items.findIndex(isItemUnlocked);
      if (firstUnlockedIdx === -1 || firstUnlockedIdx >= items.length - 1) {
        await clickCheckBtn();
        break;
      }

      if (!triedByPos.has(firstUnlockedIdx)) triedByPos.set(firstUnlockedIdx, new Set());
      const triedAtPos = triedByPos.get(firstUnlockedIdx);
      const curTopText = cleanText(items[firstUnlockedIdx]).toLowerCase();
      if (curTopText) triedAtPos.add(curTopText);

      // Pick the first candidate below firstUnlockedIdx that hasn't been tried at firstUnlockedIdx yet
      let candIdx = -1;
      for (let k = firstUnlockedIdx + 1; k < items.length; k++) {
        if (isItemUnlocked(items[k]) && !triedAtPos.has(cleanText(items[k]).toLowerCase())) {
          candIdx = k;
          break;
        }
      }
      if (candIdx === -1) {
        for (let k = firstUnlockedIdx + 1; k < items.length; k++) {
          if (!triedAtPos.has(cleanText(items[k]).toLowerCase())) {
            candIdx = k;
            break;
          }
        }
      }
      if (candIdx === -1) {
        for (let k = firstUnlockedIdx + 1; k < items.length; k++) {
          if (isItemUnlocked(items[k])) {
            candIdx = k;
            break;
          }
        }
      }
      if (candIdx === -1) break;

      const candText = cleanText(items[candIdx]).toLowerCase();
      if (candText) triedAtPos.add(candText);

      // Perform an exact transposition (swap) ONLY when an intermediate item between firstUnlockedIdx and candIdx is locked;
      // otherwise a single upward drag from candIdx to firstUnlockedIdx never disturbs locked items below candIdx!
      let hasIntermediateLocked = false;
      for (let m = firstUnlockedIdx + 1; m < candIdx; m++) {
        if (!isItemUnlocked(items[m])) {
          hasIntermediateLocked = true;
          break;
        }
      }

      inspectState();
      const curItems1 = getSortItems();
      if (!curItems1[candIdx] || !curItems1[firstUnlockedIdx]) break;
      await simulateDragAndDrop(curItems1[candIdx], curItems1[firstUnlockedIdx]);
      moves++;
      await sleep(120);
      if (hasIntermediateLocked && candIdx > firstUnlockedIdx + 1) {
        inspectState();
        const curItems2 = getSortItems();
        if (curItems2[firstUnlockedIdx + 1] && curItems2[candIdx]) {
          await simulateDragAndDrop(curItems2[firstUnlockedIdx + 1], curItems2[candIdx]);
          moves++;
          await sleep(120);
        }
      }
      await clickCheckBtn();
    }

    const endSt = inspectState();
    const solved = endSt.canProceed && !isCheckOrSubmitButton(endSt);
    return {
      success: solved,
      message: solved
        ? `Auto-ordered dialogue sequence in ${moves} move(s)`
        : `Attempted ${moves} ordering move(s); inspect agentHint.items ([✓] marks locked positions)`,
      moves
    };
  }

  // Solver 8: Autonomous Fill-in-the-Blanks Table Solver (for ef-writing-gap-task with button.typing-status)
  // Derives word-family forms (Verb <-> Noun) + matches words from autoReadNotes and commits via button.typing-status.
  async function solveFillInTheBlanks(notes = []) {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver is strictly disabled on formal assessments."
      };
    }
    const docs = getAllDocs();
    const hasTypingStatusTable = docs.some((d) =>
      d.querySelector("ef-writing-gap-task, ef-gapfill-item, table input")
    );
    if (!hasTypingStatusTable) {
      return { success: false, message: "Free-text blanks require contextual answer" };
    }

    const noteWords = [];
    for (const line of notes || []) {
      for (const tok of String(line).split(/[^a-zA-Z'-]+/)) {
        const w = tok.trim().toLowerCase();
        if (w.length >= 3 && !noteWords.includes(w)) noteWords.push(w);
      }
    }

    const IRREGULAR_WORD_FAMILIES = [
      ["choose", "choice"], ["succeed", "success"], ["fail", "failure"], ["grow", "growth"],
      ["lose", "loss"], ["respond", "response"], ["complain", "complaint"], ["explain", "explanation"],
      ["maintain", "maintenance"], ["receive", "receipt"], ["believe", "belief"], ["advise", "advice"],
      ["analyze", "analysis"], ["analyse", "analysis"], ["solve", "solution"], ["describe", "description"],
      ["produce", "production"], ["reduce", "reduction"], ["introduce", "introduction"],
      ["apply", "application"], ["decide", "decision"], ["depend", "dependence"], ["differ", "difference"],
      ["prefer", "preference"], ["perform", "performance"], ["attend", "attendance"], ["appear", "appearance"],
      ["assist", "assistance"], ["accept", "acceptance"], ["exist", "existence"], ["insist", "insistence"],
      ["persist", "persistence"], ["refer", "reference"], ["occur", "occurrence"], ["deliver", "delivery"],
      ["discover", "discovery"], ["recover", "recovery"], ["injure", "injury"], ["vary", "variety"],
      ["satisfy", "satisfaction"], ["qualify", "qualification"], ["identify", "identification"],
      ["modify", "modification"], ["notify", "notification"], ["specify", "specification"],
      ["clarify", "clarification"], ["simplify", "simplification"], ["verify", "verification"],
      ["justify", "justification"], ["compete", "competition"], ["repeat", "repetition"],
      ["recognize", "recognition"], ["define", "definition"], ["permit", "permission"], ["admit", "admission"],
      ["submit", "submission"], ["commit", "commitment"], ["argue", "argument"], ["judge", "judgment"],
      ["know", "knowledge"], ["think", "thought"], ["speak", "speech"], ["fly", "flight"],
      ["see", "sight"], ["prove", "proof"], ["sell", "sale"], ["live", "life"], ["die", "death"],
      ["marry", "marriage"], ["store", "storage"], ["use", "usage"], ["sign", "signature"],
      ["depart", "departure"], ["expose", "exposure"], ["please", "pleasure"], ["close", "closure"],
      ["apologize", "apology"], ["criticize", "criticism"], ["emphasize", "emphasis"],
      ["expand", "expansion"], ["extend", "extension"], ["comprehend", "comprehension"],
      ["divide", "division"], ["provide", "provision"], ["revise", "revision"], ["supervise", "supervision"],
      ["persuade", "persuasion"], ["include", "inclusion"], ["exclude", "exclusion"], ["conclude", "conclusion"]
    ];
    const irregularMap = new Map();
    for (const [a, b] of IRREGULAR_WORD_FAMILIES) {
      if (!irregularMap.has(a)) irregularMap.set(a, []);
      if (!irregularMap.has(b)) irregularMap.set(b, []);
      irregularMap.get(a).push(b);
      irregularMap.get(b).push(a);
    }

    const buildWordFamilyCandidates = (baseWord) => {
      const w = String(baseWord || "").trim().toLowerCase();
      if (!w || w.length < 3) return [];
      const cands = [];
      const push = (x) => {
        if (x && x.length >= 3 && !cands.includes(x) && cands.length < 14) cands.push(x);
      };

      // Prioritize any word from autoReadNotes that shares a 4-letter stem with w
      const stem = w.slice(0, Math.min(4, w.length));
      for (const nw of noteWords) {
        if (nw !== w && nw.startsWith(stem)) push(nw);
      }
      if (noteWords.includes(w)) push(w);

      // Exact irregular / common B1-C1 verb<->noun pairs
      if (irregularMap.has(w)) {
        for (const form of irregularMap.get(w)) push(form);
      }

      // Noun -> Verb derivations (including plural -ations / -ments / -als / -ances / -ences)
      if (w.endsWith("ification")) {
        push(w.slice(0, -7) + "y"); // clarification -> clarify, modification -> modify
      }
      if (w.endsWith("ations")) {
        push(w.slice(0, -4) + "e"); // congratulations -> congratulate, negotiations -> negotiate
        push(w.slice(0, -6)); // expectations -> expect
        push(w.slice(0, -6) + "e"); // preparations -> prepare
      }
      if (w.endsWith("ation")) {
        push(w.slice(0, -3) + "e"); // evaluation -> evaluate, integration -> integrate, communication -> communicate
        push(w.slice(0, -5)); // resignation -> resign, information -> inform
        push(w.slice(0, -5) + "e"); // preparation -> prepare, organization -> organize
      }
      if (w.endsWith("ition")) {
        push(w.slice(0, -5) + "e");
        push(w.slice(0, -4));
      }
      if (w.endsWith("sion")) {
        push(w.slice(0, -4) + "de"); // conclusion -> conclude, decision -> decide
        push(w.slice(0, -4) + "d");
        push(w.slice(0, -3) + "s"); // discussion -> discuss
      }
      if (w.endsWith("tion")) {
        push(w.slice(0, -3)); // protection -> protect, connection -> connect
        push(w.slice(0, -3) + "e"); // creation -> create
      }
      if (w.endsWith("ance") || w.endsWith("ence")) {
        push(w.slice(0, -4)); // performance -> perform, attendance -> attend, dependence -> depend
        push(w.slice(0, -4) + "e");
      }
      if (w.endsWith("al")) {
        push(w.slice(0, -2) + "e"); // proposal -> propose, approval -> approve
        push(w.slice(0, -2));
      }
      if (w.endsWith("ments")) {
        push(w.slice(0, -5));
      }
      if (w.endsWith("ment")) {
        push(w.slice(0, -4)); // replacement -> replace, agreement -> agree
      }
      if (w.endsWith("ure")) {
        push(w.slice(0, -3)); // failure -> fail, departure -> depart
        push(w.slice(0, -3) + "e");
      }
      // Zero-derivation (start -> start, budget -> budget, promise -> promise, regret -> regret, doubt -> doubt, pressure -> pressure)
      push(w);
      // Verb -> Noun derivations
      if (w.endsWith("ify")) {
        push(w.slice(0, -1) + "ication"); // clarify -> clarification
      } else if (w.endsWith("y") && !/[aeiou]y$/.test(w)) {
        push(w.slice(0, -1) + "ication");
        push(w.slice(0, -1) + "ial");
        push(w.slice(0, -1) + "iance");
      } else if (w.endsWith("e")) {
        push(w.slice(0, -1) + "al"); // propose -> proposal
        push(w.slice(0, -1) + "ation"); // evaluate -> evaluation, integrate -> integration
        push(w.slice(0, -1) + "ations"); // congratulate -> congratulations
        push(w + "ment"); // replace -> replacement, agree -> agreement
        if (w.endsWith("de")) push(w.slice(0, -2) + "sion"); // conclude -> conclusion
        if (w.endsWith("te")) push(w.slice(0, -1) + "ion"); // create -> creation
      } else {
        push(w + "ation"); // resign -> resignation
        push(w + "ion"); // discuss -> discussion, protect -> protection
        push(w + "ment"); // develop -> development
        push(w + "ance"); // perform -> performance
        push(w + "ence"); // depend -> dependence
        push(w + "al");
      }
      return cands;
    };

    const filled = [];
    for (let guard = 0; guard < 12; guard++) {
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) break;

      let activeInput = null;
      for (const doc of docs) {
        activeInput = Array.from(
          doc.querySelectorAll("ef-gapfill-item input, tr input, input:not([type='hidden'])")
        ).find(isVisible);
        if (activeInput) break;
      }
      if (!activeInput) break;

      const row = activeInput.closest && activeInput.closest("tr");
      let siblingWord = "";
      if (row) {
        const inputCell = activeInput.closest && activeInput.closest("td, th");
        const cells = Array.from(row.querySelectorAll("td, th"));
        const inputCellIdx = inputCell ? cells.indexOf(inputCell) : -1;
        // In 2-column (Verb | Noun) or 4-column (Verb | Noun | Verb | Noun) tables, cell i pairs with cell (i ^ 1)!
        if (inputCellIdx !== -1 && cells[inputCellIdx ^ 1]) {
          const pairedCell = cells[inputCellIdx ^ 1];
          if (!(pairedCell.querySelector && pairedCell.querySelector("input, textarea, [contenteditable='true']"))) {
            siblingWord = cleanText(pairedCell);
          }
        }
        if (!siblingWord) {
          for (const c of cells) {
            if (c !== inputCell && !(c.querySelector && c.querySelector("input, textarea, [contenteditable='true']"))) {
              const t = cleanText(c);
              if (t) {
                siblingWord = t;
                break;
              }
            }
          }
        }
      }

      const candidates = buildWordFamilyCandidates(siblingWord);
      if (candidates.length === 0) break;

      let rowSolved = false;
      for (const cand of candidates) {
        if (!activeInput.isConnected || !isVisible(activeInput)) {
          rowSolved = true;
          break;
        }
        await simulateType(activeInput, cand, 4);
        let submitBtn = null;
        const fStart = Date.now();
        while (Date.now() - fStart < 380) {
          const scope =
            (activeInput.closest && activeInput.closest("ef-gapfill-item, td, tr")) ||
            activeInput.ownerDocument;
          submitBtn =
            scope &&
            Array.from(scope.querySelectorAll("button.typing-status, .typing-status")).find(isVisible);
          if (submitBtn) break;
          await sleep(40);
        }
        if (submitBtn) {
          await simulateClick(submitBtn);
          const cStart = Date.now();
          while (Date.now() - cStart < 380) {
            await sleep(40);
            if (!activeInput.isConnected || !isVisible(activeInput)) {
              rowSolved = true;
              break;
            }
          }
        }
        if (rowSolved) {
          filled.push(cand);
          await sleep(100);
          break;
        }
        await sleep(140);
      }
      if (!rowSolved) break;
    }

    const endSt = inspectState();
    return {
      success: endSt.canProceed || endSt.elements.filter((e) => e.type === "input").length === 0,
      message: `Auto-filled ${filled.length} word-family blank(s): ${filled.join(", ")}`,
      filled
    };
  }

  // Dispatch to the matching autonomous solver for the current exerciseType
  async function solveCurrentExercise() {
    const st = inspectState();
    if (st.isProgressTest) {
      return {
        success: false,
        error: "Progress Test detected: autonomous trial-and-error solvers are strictly disabled on formal assessments."
      };
    }
    switch (st.exerciseType) {
      case "multiple_choice":
        return await solveMultipleChoice(80);
      case "selection_gaps":
        return await solveSelectionGaps();
      case "categorize_columns":
        return await solveCategorizeColumns();
      case "matching_pairs":
        return await solveMatchingPairs();
      case "order_dialogue":
        return await solveOrderDialogue();
      case "order_sentence": {
        const isTapSeq = getAllDocs().some((d) =>
          d.querySelector("ef-sequencing-tap-option-task")
        );
        return isTapSeq ? await solveOrderSentence() : await executeSequence("auto");
      }
      case "fill_in_the_blanks":
        return await solveFillInTheBlanks([]);
      case "writing_essay":
        return await executeEssay("auto");
      case "speaking_practice":
        return await executeSkipDrill();
      case "speaking_avatar":
        return await executeDialogue("");
      default:
        return { success: false, error: `No autonomous solver available for exerciseType: ${st.exerciseType}` };
    }
  }

  // Step-level Activity Planner: inspects act-1..act-N in ef-activity-navigator to determine
  // how many activities are passed vs required (> 50%), and which incomplete activity to target next.
  function analyzeStepActivities(st) {
    st = st || inspectState();
    const actEls = (st.elements || []).filter((e) => e.type === "activity_nav");
    if (actEls.length === 0) return null;

    const items = [];
    let summaryEl = null;
    for (const a of actEls) {
      const txt = (a.text || "").toLowerCase();
      if (txt.includes("summary")) {
        summaryEl = a;
        continue;
      }
      const pctMatch = txt.match(/(\d+)%/);
      const pct = pctMatch
        ? Number(pctMatch[1])
        : /\b(completed|complete|passed)\b/i.test(txt)
        ? 100
        : 0;
      items.push({
        id: a.id,
        text: a.text,
        pct,
        passed: pct >= 100,
        selected: !!a.selected
      });
    }
    const total = items.length;
    if (total === 0) return null;
    const passedCount = items.filter((x) => x.passed).length;
    const requiredToPass = total <= 2 ? total : Math.floor(total / 2) + 1;
    const currentIdx = items.findIndex((x) => x.selected);
    const remainingAfterCurrent =
      currentIdx >= 0 ? items.slice(currentIdx + 1).filter((x) => !x.passed).length : 0;
    const earlierIncomplete =
      currentIdx > 0 ? items.slice(0, currentIdx).filter((x) => !x.passed) : [];
    const allIncomplete = items.filter((x) => !x.passed);

    return {
      total,
      passedCount,
      requiredToPass,
      stepAlreadyPassable: passedCount >= requiredToPass,
      currentIdx,
      remainingAfterCurrent,
      earlierIncomplete,
      allIncomplete,
      summaryEl,
      items
    };
  }

  // Execute single action object (used by both direct messages and batch runner)
  // ==========================================================================================
  // v3.1 ENGINE: avatar-aware helpers, `dialogue` macro and `autopilot` macro
  // ==========================================================================================
  let avatarStickyAt = 0;

  // Suggest image<->word pairs for "Tap to match the pairs" tasks by comparing image descriptions with the word cards
  function suggestImageWordPairs(cards) {
    const imgs = cards.filter((c) => /^(\[image\]|image of)/i.test(c.text || ""));
    const words = cards.filter((c) => !/^(\[image\]|image of)/i.test(c.text || ""));
    if (imgs.length === 0 || imgs.length !== words.length) return null;
    const stems = (t) =>
      new Set(
        String(t).toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3).map((w) => w.slice(0, 4))
      );
    const cand = [];
    for (const im of imgs) {
      const is = stems(im.text);
      for (const w of words) {
        let sc = 0;
        for (const st of stems(w.text)) if (is.has(st)) sc++;
        cand.push({ img: im.id, word: w.id, sc });
      }
    }
    cand.sort((a, b) => b.sc - a.sc);
    const usedI = new Set();
    const usedW = new Set();
    const pairs = [];
    const uncertain = [];
    for (const c of cand) {
      if (c.sc > 0 && !usedI.has(c.img) && !usedW.has(c.word)) {
        pairs.push({ img: c.img, word: c.word });
        usedI.add(c.img);
        usedW.add(c.word);
      }
    }
    const leftI = imgs.filter((i) => !usedI.has(i.id));
    const leftW = words.filter((w) => !usedW.has(w.id));
    leftI.forEach((im, k) => {
      pairs.push({ img: im.id, word: leftW[k].id });
      if (leftI.length > 1) uncertain.push(`${im.id}=${leftW[k].id}`);
    });
    pairs.sort((a, b) => Number(a.img.slice(5)) - Number(b.img.slice(5)));
    return { pairs, confident: uncertain.length === 0, uncertain };
  }

  function isSummaryVisible() {
    return getAllDocs().some((d) => {
      const el = d.querySelector(
        "ef-end-of-activity-summary, .tasks-wp.summary-shown, .summary-wp, .summary-shown"
      );
      return el && isVisible(el);
    });
  }

  function findFinishSkippedButton() {
    for (const doc of getAllDocs()) {
      const btns = Array.from(doc.querySelectorAll("button")).filter(isVisible);
      const b = btns.find((x) => /finish skipped/i.test(cleanText(x)));
      if (b) return b;
    }
    return null;
  }

  // Parse the "Correct answers: 6 / 8 ... Activity: Passed|Not passed [Next] [Finish skipped tasks]" screen
  function summaryInfo() {
    const globalFinish = findFinishSkippedButton();
    for (const doc of getAllDocs()) {
      const el = doc.querySelector("ef-end-of-activity-summary");
      if (el && isVisible(el)) {
        const txt = cleanText(el);
        const m = txt.match(/Correct answers\s*:\s*(\d+)\s*\/\s*(\d+)/i);
        const btns = Array.from(el.querySelectorAll("button")).filter(isVisible);
        return {
          text: txt.slice(0, 200),
          correct: m ? Number(m[1]) : null,
          total: m ? Number(m[2]) : null,
          notPassed: /not\s+passed/i.test(txt),
          passed: /activity\s*:\s*passed/i.test(txt),
          finishSkipped: globalFinish || btns.find((b) => /finish skipped/i.test(cleanText(b))) || null,
          nextBtn: btns.find((b) => /^next$/i.test(cleanText(b))) || null
        };
      }
    }
    if (globalFinish) {
      return {
        text: "Finish skipped tasks available",
        correct: null,
        total: null,
        notPassed: true,
        passed: false,
        finishSkipped: globalFinish,
        nextBtn: null
      };
    }
    return null;
  }

  // True while we are inside an avatar dialogue activity (even during the avatar video between questions).
  // `next` must NEVER seek the video there - seeking skips every question and fails the step.
  function isAvatarContext(st) {
    if (isSummaryVisible()) {
      avatarStickyAt = 0;
      return false;
    }
    st = st || inspectState();
    if (
      st.exerciseType === "lesson_overview" ||
      st.exerciseType === "lesson_completed" ||
      st.exerciseType === "course_overview" ||
      st.exerciseType === "multiple_choice" ||
      st.exerciseType === "progress_test_choice" ||
      st.exerciseType === "selection_gaps" ||
      st.exerciseType === "fill_in_the_blanks" ||
      st.exerciseType === "matching_pairs" ||
      st.exerciseType === "categorize_columns" ||
      st.exerciseType === "order_sentence" ||
      st.exerciseType === "order_dialogue" ||
      st.exerciseType === "writing_essay" ||
      st.exerciseType === "speaking_practice"
    ) {
      avatarStickyAt = 0;
      return false;
    }
    const docs = getAllDocs();
    // A 1-activity final video step (act-1 + act-2: summary) with a video player or speech/dialogue task is an avatar dialogue
    const plan = analyzeStepActivities(st);
    const isSingleVideoFinalStep =
      plan &&
      plan.total === 1 &&
      st.exerciseType === "video_stage" &&
      docs.some((d) =>
        d.querySelector(
          "ef-multiple-choice-speech-task, ef-video-dialogue, [class*='dialogue'], [class*='avatar']"
        )
      );
    const hit =
      st.exerciseType === "speaking_avatar" ||
      isSingleVideoFinalStep ||
      docs.some((d) =>
        d.querySelector("ef-multiple-choice-speech-task, ef-video-dialogue")
      ) ||
      /respond when you are prompted/i.test(`${(st.contextText || []).join(" ")} ${st.prompt || ""}`);
    if (hit) avatarStickyAt = Date.now();
    return hit || (Date.now() - avatarStickyAt < 60000 && st.exerciseType === "video_stage");
  }

  function parseDialogueOptions(st) {
    const raw = (st.agentHint && st.agentHint.options) || [];
    const out = [];
    for (const line of raw) {
      const m = String(line).match(/^(opt-\d+):\s*(?:([A-Za-z])[:.)]\s*)?(.*)$/);
      if (m) {
        const id = m[1];
        const elMeta = (st.elements || []).find((e) => e.id === id);
        const isIncorrect = elMeta && isIncorrectClass(elMeta.className || "");
        out.push({
          id,
          letter: (m[2] || "").toUpperCase(),
          text: (m[3] || line).trim(),
          incorrect: !!isIncorrect
        });
      }
    }
    return out;
  }

  const DIALOGUE_GOOD = [
    /let me (make sure|check|get this straight|confirm)/, /you mean/, /don'?t worry/, /\bi can\b/,
    /no problem|not a problem/, /i'?m sure/, /that'?s (correct|right)/, /exactly/, /actually/,
    /i understand/, /could you|would you/, /i'?d like/, /sounds good|that works/, /how about|what about/,
    /shall we/, /i suggest|i recommend/, /to sum up|in summary|to summarize/, /thank/, /\byes\b/,
    /all right|great|good idea|of course|certainly/
  ];
  const DIALOGUE_BAD = [
    /can'?t|cannot/, /not sure i/, /\bnever\b/, /huge problem|so many problems/, /don'?t know/,
    /unfortunately|afraid|sorry, i/, /i give up|forget it/
  ];

  // Heuristic: scenario keyword overlap + functional-language phrases - negativity
  function scoreDialogueOption(text, scenario) {
    const t = text.toLowerCase();
    let s = 0;
    for (const re of DIALOGUE_GOOD) if (re.test(t)) s += 2;
    for (const re of DIALOGUE_BAD) if (re.test(t)) s -= 3;
    const words = new Set(
      String(scenario || "").toLowerCase().split(/[^a-z']+/).filter((w) => w.length > 3)
    );
    for (const w of t.split(/[^a-z']+/)) if (w.length > 3 && words.has(w)) s += 1;
    return s;
  }

  function findSkipButtonEl() {
    const st = inspectState();
    const meta = st.elements.find((e) => e.type === "skip_btn" && !e.disabled);
    return meta ? resolveElement(meta.id) : null;
  }

  // `dialogue [picks] [once]` - answers ALL avatar turns in one command:
  // [click "Okay, got it"] -> wait for options -> speak option -> Next -> wait for next options ... -> summary.
  // picks: comma/space separated per-turn choices (opt-2 | B | text); missing picks use a heuristic.
  async function executeDialogue(spec = "", maxDurationMs = 240000) {
    const tokens = String(spec || "").split(/[\s,]+/).filter(Boolean);
    const once = tokens.some((t) => /^(once|one|1turn)$/i.test(t));
    const picks = tokens.filter((t) => !/^(once|one|1turn|auto|all)$/i.test(t));
    const turns = [];
    let scenario = "";
    let retries = 0;
    let turnSpeechAttempts = 0;
    let emptyOptPolls = 0;
    let lastTurnSig = "";
    const triedTapTexts = new Set();
    const triedSpeechTexts = new Set();
    const t0 = Date.now();
    const budgetMs = Math.max(15000, Number(maxDurationMs) || 240000);

    for (let guard = 0; guard < 60 && Date.now() - t0 < budgetMs; guard++) {
      await dismissOverlaysIfPresent();

      // End-of-activity summary
      const sum = summaryInfo();
      if (sum) {
        if (sum.notPassed && sum.finishSkipped) {
          await simulateClick(sum.finishSkipped);
          await sleep(800);
          continue; // skipped questions come back one by one
        }
        if (sum.nextBtn) {
          await simulateClick(sum.nextBtn);
          await sleep(500);
        } else {
          for (const doc of getAllDocs()) {
            const nb = doc.querySelector("button.next-task-button, button.close-button");
            if (nb && isVisible(nb)) {
              await simulateClick(nb);
              await sleep(400);
              break;
            }
          }
        }
        return {
          success: sum.passed || !sum.notPassed,
          finished: true,
          message: `Dialogue finished: ${sum.correct}/${sum.total} correct, ${sum.passed ? "PASSED" : sum.notPassed ? "NOT passed" : "done"}.`,
          turns,
          summary: sum.text
        };
      }

      const st = inspectState();
      const opts = parseDialogueOptions(st);
      const media = getMediaStatus();
      if (!scenario && st.contextText && st.contextText.length) scenario = st.contextText.join(" ");

      // 1. Advance immediately if Next button is unlocked
      if (st.canProceed && st.nextButtonId) {
        const b = resolveElement(st.nextButtonId);
        if (b) {
          emptyOptPolls = 0;
          retries = 0;
          turnSpeechAttempts = 0;
          triedTapTexts.clear();
          triedSpeechTexts.clear();
          await simulateClick(b);
          await sleep(500);
          continue;
        }
      }

      // 2. If no response options are visible yet, ensure avatar video is playing (Firefox autoplay fix!) and wait briefly
      if (opts.length === 0) {
        if (media.hasVideo && media.ended && emptyOptPolls >= 3) {
          const plan = analyzeStepActivities(st);
          if (plan && plan.items[0] && plan.items[0].pct >= 70) {
            if (plan.summaryEl) {
              const sumDom = resolveElement(plan.summaryEl.id);
              if (sumDom) await simulateClick(sumDom);
            }
            return {
              success: true,
              finished: true,
              message: `Dialogue finished (${plan.items[0].pct}% completed).`,
              turns
            };
          }
          // If clip ended at <70% without mounting options (e.g. premature synthetic ended), rewind clip to 0 and play muted!
          for (const doc of getAllDocs()) {
            doc.querySelectorAll("video").forEach((v) => {
              try {
                v.muted = true;
                v.defaultMuted = true;
                v.currentTime = 0;
                const p = v.play();
                if (p && typeof p.catch === "function") p.catch(() => {});
              } catch (_) {}
            });
          }
        } else if (media.hasVideo && media.paused && !media.ended) {
          for (const doc of getAllDocs()) {
            doc.querySelectorAll("video").forEach((v) => {
              try {
                if (v.paused && !v.ended) {
                  v.muted = true;
                  v.defaultMuted = true;
                  const p = v.play();
                  if (p && typeof p.catch === "function") p.catch(() => {});
                }
              } catch (_) {}
            });
            const playBtn = Array.from(
              doc.querySelectorAll("button[aria-label^='Play'], button.btn, button[data-qa='media-playback-control']")
            ).find((b) => isVisible(b) && /^play(\s+audio|\s+video)?$/i.test(cleanText(b)));
            if (playBtn) {
              simulateClick(playBtn).catch(() => {});
            }
          }
        }
        emptyOptPolls++;
        const waitingForMedia = !!(media.isPlaying || (media.hasVideo && !media.ended));
        const inAvatar = isAvatarContext(st);
        const maxEmptyPolls = waitingForMedia ? 150 : inAvatar ? 45 : 8;
        if (emptyOptPolls >= maxEmptyPolls) {
          return {
            success: false,
            error: "No dialogue response options appeared on page",
            message: "No dialogue response options appeared on page",
            turns
          };
        }
        await sleep(350);
        guard = Math.max(0, guard - 1);
        continue;
      }
      emptyOptPolls = 0;

      const curTurnSig = opts.map((o) => o.text).join("|");
      if (curTurnSig !== lastTurnSig) {
        triedTapTexts.clear();
        triedSpeechTexts.clear();
        retries = 0;
        turnSpeechAttempts = 0;
        lastTurnSig = curTurnSig;
      }

      // Pick option for this turn (excluding options already marked .incorrect or already spoken without unlocking Next!)
      const want = picks[turns.length];
      let choice = null;
      if (want) {
        const w = want.toLowerCase();
        choice =
          opts.find((o) => o.id.toLowerCase() === w) ||
          opts.find((o) => o.letter && o.letter.toLowerCase() === w) ||
          (/^\d+$/.test(w) ? opts[Number(w) - 1] : null) ||
          opts.find((o) => o.text.toLowerCase().includes(w)) ||
          null;
      }
      let how = "pick";
      const availableOpts = opts.filter(
        (o) => !o.incorrect && !triedSpeechTexts.has(o.text.toLowerCase())
      );
      const fallbackOpts = opts.filter((o) => !o.incorrect);
      const pool =
        availableOpts.length > 0
          ? availableOpts
          : fallbackOpts.length > 0
          ? fallbackOpts
          : opts;
      if (
        !choice ||
        ((choice.incorrect || triedSpeechTexts.has(choice.text.toLowerCase())) &&
          availableOpts.length > 0)
      ) {
        how = "heuristic";
        choice = pool
          .map((o) => ({ o, s: scoreDialogueOption(o.text, scenario) }))
          .sort((a, b) => b.s - a.s)[0].o;
      }

      const hasMic = st.elements.some((e) => e.type === "mic_btn");
      let res = null;
      if (hasMic) {
        // Wait up to 35s for avatar video to finish speaking this turn and unlock mic (lightweight DOM probe)
        const mediaWaitStart = Date.now();
        while (Date.now() - mediaWaitStart < 35000) {
          const m = getMediaStatus();
          let micDisabled = false;
          for (const d of getAllDocs()) {
            const micNode = d.querySelector(
              "button.audio-recorder-btn, .mic-button, .speech-action-control, [data-qa='audio-record-or-play']"
            );
            if (micNode && isVisible(micNode)) {
              const mCls = getClassName(micNode).toLowerCase();
              micDisabled =
                micNode.disabled === true ||
                micNode.getAttribute("aria-disabled") === "true" ||
                isDisabledClass(mCls);
              break;
            }
          }
          if ((!m.isPlaying || m.paused || m.ended) && !micDisabled) {
            break;
          }
          await sleep(200);
        }
        triedSpeechTexts.add(choice.text.toLowerCase());
        turnSpeechAttempts++;
        res = await speakSinglePhrase(choice.id);
        const after = inspectState();
        if (!after.canProceed) {
          const exhaustedOptions =
            opts.length > 0 && opts.every((o) => o.incorrect || triedSpeechTexts.has(o.text.toLowerCase()));
          const maxAttemptsForTurn = Math.max(opts.length * 2, 4);
          if (!res.success || exhaustedOptions) {
            retries++;
          }
          if (retries > 2 || turnSpeechAttempts >= maxAttemptsForTurn) {
            const skipBtn = findSkipButtonEl();
            if (skipBtn) {
              await simulateClick(skipBtn);
              await sleep(600);
              retries = 0;
              turnSpeechAttempts = 0;
              triedSpeechTexts.clear();
              continue;
            }
            return {
              success: false,
              error: `Dialogue stopped: speech was not accepted after ${turnSpeechAttempts} attempt(s) (${res.error || res.message || "not accepted"}). Try 'speak ${choice.id}' manually.`,
              message: `Dialogue stopped: speech was not accepted after ${turnSpeechAttempts} attempt(s) (${res.error || res.message || "not accepted"}). Try 'speak ${choice.id}' manually.`,
              turns
            };
          }
          continue;
        }
        retries = 0;
        turnSpeechAttempts = 0;
        triedSpeechTexts.clear();
        turns.push({ turn: turns.length + 1, option: `${choice.id} ${choice.letter}`.trim(), text: choice.text, how });
      } else {
        // Tap turn (multiple-choice): solve using smart choice solver with instant abort on wrong options!
        res = await solveMultipleChoice(80);
        if (!res.success) {
          const untried = pool.find((o) => !triedTapTexts.has(o.text.toLowerCase()));
          if (!untried) {
            return {
              success: false,
              error: `Dialogue tap turn stuck after trying all ${opts.length} options`,
              message: `Dialogue tap turn stuck after trying all ${opts.length} options`,
              turns
            };
          }
          triedTapTexts.add(untried.text.toLowerCase());
          let choiceEl = resolveElement(untried.id) || findInteractiveByText(untried.text);
          if (choiceEl && choiceEl.tagName && choiceEl.tagName.toLowerCase() !== "button") {
            const innerBtn = choiceEl.querySelector && choiceEl.querySelector("button");
            if (innerBtn) choiceEl = innerBtn;
          }
          if (choiceEl) {
            await simulateClick(choiceEl);
            await sleep(160);
          }
          turns.push({ turn: turns.length + 1, option: untried.id, text: untried.text, how: "tap_fallback" });
        } else {
          triedTapTexts.clear();
          turns.push({ turn: turns.length + 1, option: choice.id, text: res.message || choice.text, how: "solve_choice" });
        }
      }

      await sleep(150);
      const after = inspectState();
      if (after.canProceed && after.nextButtonId) {
        const b = resolveElement(after.nextButtonId);
        if (b) await simulateClick(b);
      }
      if (once) {
        return { success: true, message: `Answered turn ${turns.length}: "${choice.text}"`, turns };
      }
      await sleep(450);
    }
    return { success: false, message: "Dialogue timed out", turns };
  }

  // `essay [text]` - automatically composes and submits a fluent formal B2 email or essay, passes self-evaluation, and advances!
  async function executeEssay(customText = "") {
    const docs = getAllDocs();
    let textarea = null;
    for (const doc of docs) {
      textarea = doc.querySelector("textarea");
      if (textarea && isVisible(textarea)) break;
    }
    if (!textarea) {
      return { success: false, error: "No textarea found for essay writing task" };
    }

    let essayText = String(customText || "").trim();
    if (!essayText || essayText.toLowerCase() === "auto") {
      const bullets = [];
      let stimulusPrompt = "";
      for (const doc of docs) {
        doc.querySelectorAll("ef-stimulus li, .task-area li, p").forEach((li) => {
          const t = cleanText(li);
          if (t && !bullets.includes(t) && t.length > 5 && !t.includes("Instructions")) bullets.push(t);
        });
        const p = doc.querySelector("ef-stimulus p, .task-area p");
        if (p) stimulusPrompt = cleanText(p);
      }

      const combinedPrompt = stimulusPrompt + " " + bullets.join(" ");
      const isEmail = /email|boss|colleague|client|manager|write to|meeting/i.test(combinedPrompt);
      if (isEmail) {
        let greeting = "Dear Sir or Madam,";
        const nameMatch = combinedPrompt.match(
          /\b(?:email|write|reply|respond|message)\s+(?:an\s+email\s+)?to\s+((?:Mr\.?|Ms\.?|Mrs\.?|Dr\.?)\s+[A-Z][a-z]+|[A-Z][a-z]+)\b/
        );
        if (nameMatch && nameMatch[1]) {
          greeting = `Dear ${nameMatch[1].trim()},`;
        } else if (/\bcolleague|coworker|teammate\b/i.test(combinedPrompt)) {
          greeting = "Dear Colleague,";
        } else if (/\bmanager|boss|supervisor|director\b/i.test(combinedPrompt)) {
          greeting = "Dear Manager,";
        } else if (/\bteam\b/i.test(combinedPrompt)) {
          greeting = "Dear Team,";
        }

        const bodySentences = [];
        if (bullets.length > 0) {
          bullets.slice(0, 4).forEach((b, idx) => {
            const cleanB = b.replace(/^[•\-\d.)\s]+/, "").trim();
            if (idx === 0) {
              bodySentences.push(`First of all, I would like to inquire regarding ${cleanB.replace(/[?.]+$/, "")}, as having accurate information will assist us in coordinating our schedule effectively.`);
            } else if (idx === 1) {
              bodySentences.push(`In addition, would it be advisable to consider ${cleanB.replace(/[?.]+$/, "")} so that our team can ensure seamless alignment throughout the entire process?`);
            } else {
              bodySentences.push(`Finally, could you please clarify ${cleanB.replace(/[?.]+$/, "")} at your earliest convenience to help us avoid any potential misunderstandings?`);
            }
          });
        } else {
          bodySentences.push("First of all, I would like to inquire about our project timeline, key objectives, and upcoming milestones.");
          bodySentences.push("Furthermore, it would be highly beneficial to review our strategic resources so that our department can achieve optimal efficiency and long-term results.");
          bodySentences.push("Finally, I would greatly appreciate your guidance on the primary responsibilities and priorities we should focus on over the next quarter.");
        }

        essayText = [
          greeting,
          "",
          "I hope this message finds you well. I am writing to provide a comprehensive update and discuss several important matters regarding our ongoing initiatives.",
          "",
          bodySentences.join(" "),
          "Taking these proactive steps will allow our team sufficient time to integrate all essential insights into the overall plan and achieve full alignment across all departments.",
          "",
          "Thank you very much for your time, consideration, and continued support. I look forward to hearing your perspective and receiving your feedback soon.",
          "",
          "Best regards,",
          "Alex"
        ].join("\n");
      } else {
        essayText = [
          "In modern society and contemporary professional environments, effective communication, continuous adaptation, and strategic collaboration play an essential role in achieving long-term success.",
          "",
          "To begin with, addressing complex challenges requires careful preparation, clear analytical thinking, and coordinated cooperation across all involved parties. When individuals take sufficient time to thoroughly investigate relevant options and examine key details, they can consistently make well-informed decisions that benefit the entire organization.",
          "",
          "Furthermore, fostering an open and supportive environment encourages mutual understanding and significantly minimizes potential misunderstandings. Proactive dialogue enables teams to resolve conflicts constructively and maintain high standards of performance and productivity.",
          "",
          "In conclusion, adopting a structured, reflective, and collaborative mindset allows individuals to overcome unforeseen obstacles, enhance personal development, and deliver lasting, positive results in any demanding setting."
        ].join("\n");
      }
    }

    await simulateType(textarea, essayText);
    await sleep(350);

    let submitted = false;
    const stAfter = inspectState();
    if (stAfter.canProceed && stAfter.nextButtonId) {
      const btn = resolveElement(stAfter.nextButtonId);
      if (btn) {
        await simulateClick(btn);
        submitted = true;
      }
    } else {
      for (const doc of docs) {
        const btn = doc.querySelector("button.next-task-button, button.check-task-button");
        if (btn && isVisible(btn) && !btn.disabled) {
          await simulateClick(btn);
          submitted = true;
          break;
        }
      }
    }
    await sleep(400);

    const postNext = await executeAutoNext(5);
    const wordCount = essayText.split(/\s+/).filter(Boolean).length;
    if (!submitted && !(postNext && postNext.success)) {
      return {
        success: false,
        error: `Typed essay (${wordCount} words) but Submit/Next button remained disabled`,
        wordCount
      };
    }
    return {
      success: true,
      message: `Completed and submitted essay (${wordCount} words) and advanced through self-evaluation`,
      wordCount,
      autoReadNotes: postNext.autoReadNotes
    };
  }

  // `sequence [tokens|auto]` - automatically sequences tap-option tokens in ef-sequencing-tap-option-task
  async function executeSequence(spec = "") {
    const rawCheck = String(spec || "").trim();
    if ((!rawCheck || rawCheck.toLowerCase() === "auto") && isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: heuristic auto-sequencing ('sequence auto') is disabled on formal assessments. Pass the exact target sentence instead."
      };
    }
    const docs = getAllDocs();
    let orderedList = null;
    let unorderedList = null;
    for (const doc of docs) {
      const container = doc.querySelector("ef-sequencing-tap-option-task, [class*='sequencing']");
      if (container) {
        orderedList = container.querySelector(".ordered-item-container, ol");
        unorderedList = container.querySelector(".unordered-item-container, ul");
        break;
      }
    }

    if (!orderedList || !unorderedList) {
      return { success: false, error: "No sequencing tap container found (requires ordered/unordered item lists)" };
    }

    const orderedButtons = Array.from(orderedList.querySelectorAll("button.item, button")).filter(isVisible);
    for (let i = orderedButtons.length - 1; i >= 0; i--) {
      await simulateClick(orderedButtons[i]);
      await sleep(45);
    }
    await sleep(80);

    let targetTokens = [];
    const raw = String(spec || "").trim();
    if (raw && raw.toLowerCase() !== "auto") {
      const poolButtons = Array.from(unorderedList.querySelectorAll("button.item, button")).filter(isVisible);
      const poolTexts = poolButtons.map((b) => cleanText(b));
      const hasMultiWordButtons = poolTexts.some((t) => t.includes(" "));

      if (raw.includes("|")) {
        targetTokens = raw.split("|").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      } else if (raw.includes(",") && poolTexts.every((t) => !t.includes(","))) {
        targetTokens = raw.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      } else if (hasMultiWordButtons) {
        // Greedily match available pool buttons (multiset by index, supporting duplicate tokens) from left to right!
        const remainingPool = poolTexts.slice();
        let rem = raw.replace(/\s+/g, " ");
        while (rem.trim().length > 0) {
          const indexed = remainingPool.map((t, idx) => ({ t, idx })).sort((a, b) => b.t.length - a.t.length);
          const nr = rem.toLowerCase().replace(/['’`]/g, "'");
          const nrTrimmed = nr.replace(/^[,.?!:;\s]+/, "");
          const leadingOffset = nr.length - nrTrimmed.length;
          const match = indexed.find(({ t }) => {
            const nt = t.toLowerCase().replace(/['’`]/g, "'");
            const ntTrimmed = nt.replace(/^[,.?!:;\s]+/, "");
            return nt.length > 0 && (nr.startsWith(nt) || (ntTrimmed.length > 0 && nrTrimmed.startsWith(ntTrimmed)));
          });
          if (match) {
            targetTokens.push(match.t);
            remainingPool.splice(match.idx, 1);
            const nt = match.t.toLowerCase().replace(/['’`]/g, "'");
            const sliceLen = nr.startsWith(nt)
              ? nt.length
              : leadingOffset + nt.replace(/^[,.?!:;\s]+/, "").length;
            rem = rem.slice(sliceLen).trim();
          } else {
            const m = rem.match(/^\S+/);
            if (m) {
              targetTokens.push(m[0]);
              rem = rem.slice(m[0].length).trim();
            } else break;
          }
        }
      } else {
        targetTokens = raw.split(/\s+/).filter(Boolean);
      }
    } else {
      const poolButtons = Array.from(unorderedList.querySelectorAll("button.item, button")).filter(isVisible);
      const items = poolButtons.map((b) => ({ text: cleanText(b), el: b }));
      const firstCandidates = items.filter((it) => /^[A-Z]/.test(it.text) && !/[.?!…]$/.test(it.text));
      const lastCandidates = items.filter((it) => /[.?!…]+["'”’)]*$/.test(it.text));
      const middleWords = items.filter((it) => !firstCandidates.includes(it) && !lastCandidates.includes(it));
      targetTokens = [...firstCandidates, ...middleWords, ...lastCandidates].map((it) => it.text);
    }

    const norm = (s) => String(s || "").replace(/\\/g, "").replace(/['’`"]/g, "'").trim().toLowerCase();
    const normNoPunct = (s) => norm(s).replace(/[.,!?;:()]/g, "");
    const clicked = [];
    for (const token of targetTokens) {
      await waitUntilUnlocked(600);
      const poolButtons = Array.from(unorderedList.querySelectorAll("button.item, button")).filter(isVisible);
      const cleanTarget = norm(token);
      const cleanTargetNoPunct = normNoPunct(token);
      const matchBtn =
        poolButtons.find((b) => b.getAttribute("data-efekta-id") === token) ||
        (cleanTarget && poolButtons.find((b) => norm(cleanText(b)) === cleanTarget)) ||
        (cleanTargetNoPunct && poolButtons.find((b) => normNoPunct(cleanText(b)) === cleanTargetNoPunct)) ||
        (cleanTarget && poolButtons.find((b) => {
          const bt = norm(cleanText(b));
          return bt.length > 0 && cleanTarget.includes(bt);
        })) ||
        (cleanTarget && poolButtons.find((b) => norm(cleanText(b)).includes(cleanTarget)));

      if (matchBtn) {
        await simulateClick(matchBtn);
        clicked.push(cleanText(matchBtn));
        await sleep(65);
      }
    }

    await sleep(100);
    let clickedCheck = false;
    for (const doc of docs) {
      const checkBtn = doc.querySelector("button.check-task-button, button.next-task-button");
      if (checkBtn && isVisible(checkBtn) && !checkBtn.disabled) {
        await simulateClick(checkBtn);
        clickedCheck = true;
        break;
      }
    }

    if (clickedCheck) {
      const seqWaitStart = Date.now();
      while (Date.now() - seqWaitStart < 1800) {
        await sleep(50);
        if (probeFastStatus(docs).canAdvance) break;
        const poolNow = Array.from(unorderedList.querySelectorAll("button.item, button")).filter(isVisible);
        if (
          poolNow.length > 0 &&
          Array.from(orderedList.querySelectorAll("button.is-unassessed, .is-unassessed")).length === 0
        ) {
          break;
        }
      }
    }

    return {
      success: clicked.length > 0,
      message: `Sequenced ${clicked.length} tokens: ${clicked.join(" ")}`,
      clicked
    };
  }

  // Solver 9: Autonomous Order-Sentence Solver (ef-sequencing-tap-option-task)
  // After Check, Catalyst permanently locks the contiguous correct prefix in ol.ordered-item-container
  // and returns the mismatched suffix back to ul.unordered-item-container.
  async function solveOrderSentence() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: trial-and-error solver ('solve sentence') is strictly disabled on formal assessments."
      };
    }
    await dismissOverlaysIfPresent();
    const docs = getAllDocs();
    let orderedList = null;
    let unorderedList = null;
    for (const doc of docs) {
      const container = doc.querySelector("ef-sequencing-tap-option-task");
      if (container) {
        orderedList = container.querySelector(".ordered-item-container, ol");
        unorderedList = container.querySelector(".unordered-item-container, ul");
        break;
      }
    }
    if (!orderedList || !unorderedList) {
      return { success: false, message: "No tap-sequencing container found" };
    }

    const norm = (s) => String(s || "").replace(/\\/g, "").replace(/['’`"]/g, "'").trim().toLowerCase();
    const getPoolBtns = () =>
      Array.from(unorderedList.querySelectorAll("button.item, button")).filter(isVisible);
    const getUnassessedOrderedBtns = () =>
      Array.from(orderedList.querySelectorAll("button.item, button")).filter((b) => {
        if (!isVisible(b) || b.disabled) return false;
        return !isCorrectClass(b) && !(b.parentElement && isCorrectClass(b.parentElement));
      });
    const getLockedPrefixLen = () => {
      const lis = Array.from(orderedList.children || []).filter((li) => isVisible(li));
      return lis.filter((li) => {
        const txt = cleanText(li);
        if (!txt) return false;
        if (hasClassToken(li, "is-unassessed")) return false;
        return !li.querySelector(".is-unassessed");
      }).length;
    };
    const findCheckBtn = () => {
      for (const doc of docs) {
        const btn = Array.from(
          doc.querySelectorAll("button.check-task-button, button.next-task-button")
        ).find((b) => isVisible(b) && /\b(check|submit|проверить)\b/i.test(cleanText(b)));
        if (btn) return btn;
      }
      return null;
    };

    // Return any pre-placed unlocked tokens back into the pool first (re-query in case Angular re-renders)
    for (let g = 0; g < 16; g++) {
      const prePlaced = getUnassessedOrderedBtns();
      if (prePlaced.length === 0) break;
      await waitUntilUnlocked(600);
      await simulateClick(prePlaced[prePlaced.length - 1]);
      await sleep(65);
    }

    const triedByPos = new Map();
    let rounds = 0;

    for (let guard = 0; guard < 32; guard++) {
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) {
        return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
      }

      let pool = getPoolBtns();
      if (pool.length === 0) {
        const ck = findCheckBtn();
        if (ck && !ck.disabled) {
          await simulateClick(ck);
          rounds++;
          const w0 = Date.now();
          while (Date.now() - w0 < 1800) {
            await sleep(45);
            if (probeFastStatus(docs).canAdvance) {
              return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
            }
            if (getPoolBtns().length > 0) break;
          }
          pool = getPoolBtns();
        }
        if (pool.length === 0) break;
      }

      const pos = getLockedPrefixLen();
      if (!triedByPos.has(pos)) triedByPos.set(pos, new Set());
      const triedAtPos = triedByPos.get(pos);

      const scored = pool.map((el, idx) => {
        const text = cleanText(el);
        const key = norm(text);
        const isTerminalPunct = /[.?!…]+["'”’)]*$/.test(text);
        const isCapNonEnd = /^[A-Z]/.test(text) && !isTerminalPunct;
        const isFirstPerson = /^I(?:'[a-z]+)?$/.test(text);
        const alreadyTried = triedAtPos.has(key);
        let rank = 0;
        if (alreadyTried) rank += 100;
        if (pos === 0 && isCapNonEnd) rank -= isFirstPerson ? 10 : 20;
        if (pool.length > 1 && isTerminalPunct) rank += 15;
        return { text, key, isTerminalPunct, rank, idx };
      });
      scored.sort((a, b) => a.rank - b.rank || a.idx - b.idx);

      let head = scored[0];
      if (triedAtPos.size > 0 && head.rank >= 100) {
        triedAtPos.clear();
      }
      if (head.key) triedAtPos.add(head.key);

      // Put non-terminal tokens before terminal punctuation tokens in the filler tail
      const tail = scored
        .filter((x) => x !== head)
        .sort((a, b) => Number(a.isTerminalPunct) - Number(b.isTerminalPunct) || a.idx - b.idx);

      // Re-query unordered pool on each tap so Angular @for / CDK DOM replacement never skips stale nodes
      const plannedTokens = [head, ...tail];
      const countOrderedBtns = () => orderedList.querySelectorAll("button.item, button").length;
      for (const tok of plannedTokens) {
        await waitUntilUnlocked(600);
        const curPool = getPoolBtns();
        if (curPool.length === 0) break;
        const btn =
          curPool.find((b) => norm(cleanText(b)) === tok.key) ||
          curPool.find((b) => cleanText(b) === tok.text) ||
          curPool[0];
        if (!btn) continue;
        const poolLenBefore = curPool.length;
        const olLenBefore = countOrderedBtns();
        await simulateClick(btn);
        const m0 = Date.now();
        while (Date.now() - m0 < 240) {
          await sleep(25);
          if (getPoolBtns().length < poolLenBefore || countOrderedBtns() > olLenBefore) {
            break;
          }
        }
        await sleep(30);
      }
      for (let extra = 0; extra < 12; extra++) {
        const leftPool = getPoolBtns();
        if (leftPool.length === 0) break;
        await waitUntilUnlocked(600);
        await simulateClick(leftPool[0]);
        await sleep(65);
      }

      const chkStart = Date.now();
      let checkBtn = findCheckBtn();
      while (checkBtn && checkBtn.disabled && Date.now() - chkStart < 450) {
        await sleep(35);
        checkBtn = findCheckBtn();
      }
      if (!checkBtn || checkBtn.disabled) break;
      await simulateClick(checkBtn);
      rounds++;

      const wStart = Date.now();
      while (Date.now() - wStart < 1800) {
        await sleep(45);
        if (probeFastStatus(docs).canAdvance) {
          return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
        }
        const nowPool = getPoolBtns();
        if (
          nowPool.length > 0 &&
          Array.from(orderedList.querySelectorAll("button.is-unassessed, .is-unassessed")).length === 0
        ) {
          await sleep(70);
          break;
        }
      }
    }

    const endSt = inspectState();
    const solved = endSt.canProceed && !isCheckOrSubmitButton(endSt);
    return {
      success: solved,
      message: solved
        ? `Auto-sequenced sentence in ${rounds} round(s)`
        : `Tested ${rounds} sentence ordering round(s); inspect agentHint.items`,
      rounds
    };
  }

  // `autopilot [maxSteps] [speak]` - drives EVERYTHING that needs no answer knowledge:
  // lesson overview / passive / video / summaries / self-evaluation / avatar dialogues / optional pronunciation drills.
  // Stops (needsAgent:true) on the first exercise that needs a real answer and returns its agentHint.
  async function executeAutopilot(spec = "") {
    const tokens = String(spec || "").split(/\s+/).filter(Boolean);
    const speakDrills = tokens.some((t) => /^speak$/i.test(t));
    const maxSteps = Number(tokens.find((t) => /^\d+$/.test(t))) || 40;
    const steps = [];
    const notes = [];
    const jumpedToActivities = new Set();
    let lastStepPassedCount = 0;
    let lastStepTotal = 0;
    let lastSig = "";
    let same = 0;
    let emptyWaits = 0;
    const t0 = Date.now();

    const finish = (extra) => ({
      success: true,
      steps,
      autoReadNotes: notes,
      ...extra
    });

    for (let i = 0; i < maxSteps && Date.now() - t0 < 150000; i++) {
      const st = inspectState();
      const actSig = ((st.agentHint && st.agentHint.activities) || []).join(",");
      const optSig = ((st.agentHint && st.agentHint.options) || []).join(",");
      const itemSig = ((st.agentHint && st.agentHint.items) || []).join(",");
      const sig = `${st.url}|${st.exerciseType}|${st.prompt}|${(st.contextText || []).join("|")}|${actSig}|${optSig}|${itemSig}|${st.canProceed}`;
      same = sig === lastSig ? same + 1 : 0;
      lastSig = sig;
      if (same >= 3) {
        return finish({ needsAgent: true, stoppedAt: st.exerciseType, message: "Autopilot made no progress - look at agentHint." });
      }

      if (st.exerciseType === "unknown" && (st.elementsCount || 0) === 0 && emptyWaits++ < 8) {
        await sleep(400);
        continue;
      }
      emptyWaits = 0;

      const t = st.exerciseType;

      if (t === "human_verification_required") {
        return finish({
          needsAgent: true,
          stoppedAt: "human_verification_required",
          message: "Human verification (Cloudflare Turnstile) is displayed in the browser. Complete it manually in the browser window."
        });
      }

      if (t === "lesson_completed") {
        return finish({
          needsAgent: true,
          stoppedAt: "lesson_completed",
          message: "Lesson completed (all steps passed)! Run 'efekta lesson next --json -c' to start the next lesson."
        });
      }

      // PROGRESS TEST SAFEGUARD: never run ANY autonomous solver or skip on a graded Progress Test!
      if (st.isProgressTest && isInteractiveExercise(st)) {
        return finish({
          needsAgent: true,
          stoppedAt: t === "multiple_choice" ? "progress_test_choice" : t,
          message: `Progress Test detected (${t}): autopilot stopped to preserve exam score. Answer manually using agentHint.actionTemplate.`
        });
      }

      // Step-level Activity Planner:
      // 1) If we landed on "Step not passed. Pass at least X activities...", jump directly to the first incomplete activity!
      const stepPlan = analyzeStepActivities(st);
      if (!stepPlan) {
        if (jumpedToActivities.size > 0) jumpedToActivities.clear();
        lastStepPassedCount = 0;
        lastStepTotal = 0;
      } else {
        if (stepPlan.total !== lastStepTotal || stepPlan.passedCount < lastStepPassedCount) {
          jumpedToActivities.clear();
        }
        lastStepTotal = stepPlan.total;
        lastStepPassedCount = stepPlan.passedCount;
      }
      const isStepNotPassedScreen = /step not passed|pass at least \d+ activit/i.test(
        `${st.prompt || ""} ${(st.contextText || []).join(" ")}`
      );
      if (isStepNotPassedScreen && stepPlan && stepPlan.allIncomplete.length > 0) {
        const targetAct =
          stepPlan.allIncomplete.find((a) => !jumpedToActivities.has(a.id)) ||
          stepPlan.allIncomplete[0];
        if (targetAct) {
          jumpedToActivities.add(targetAct.id);
          const actEl = resolveElement(targetAct.id);
          if (actEl) {
            await simulateClick(actEl);
            await sleep(350);
            steps.push(`step-planner: jumped to incomplete ${targetAct.id} (${targetAct.pct}%)`);
            continue;
          }
        }
      }

      // 2) If an earlier activity in the current step (e.g. act-1 video or act-2 reading) was skipped at 0%,
      // and we haven't enough passed activities yet, jump back to complete it first!
      if (
        stepPlan &&
        !stepPlan.stepAlreadyPassable &&
        stepPlan.earlierIncomplete.length > 0 &&
        stepPlan.passedCount + stepPlan.remainingAfterCurrent < stepPlan.requiredToPass
      ) {
        const missedAct = stepPlan.earlierIncomplete.find(
          (a) => a.pct === 0 && !jumpedToActivities.has(a.id)
        );
        if (missedAct) {
          jumpedToActivities.add(missedAct.id);
          const actEl = resolveElement(missedAct.id);
          if (actEl) {
            await simulateClick(actEl);
            await sleep(350);
            steps.push(`step-planner: completing missed ${missedAct.id} (${missedAct.pct}%)`);
            continue;
          }
        }
      }

      // If Next/Continue is already unlocked on a regular lesson screen (not Check/Submit, not avatar/speaking),
      // advance immediately instead of re-running solvers on an already-answered screen!
      if (
        st.canProceed &&
        !isCheckOrSubmitButton(st) &&
        !st.isProgressTest &&
        t !== "speaking_avatar" &&
        t !== "speaking_practice" &&
        !isAvatarContext(st)
      ) {
        const n = await executeAutoNext(9);
        steps.push(`next: ${n.message || n.error || "stopped"}`);
        (n.autoReadNotes || []).forEach((x) => notes.push(x));
        continue;
      }

      // 3) Smart step skip: if >50% of activities in this multi-activity regular step are ALREADY 100%,
      // jump directly to Step Summary BEFORE running any slower solvers!
      const summaryJumpKey =
        stepPlan && stepPlan.summaryEl ? `summary:${stepPlan.summaryEl.id}:${sig}` : "";
      if (
        !st.isProgressTest &&
        !isAvatarContext(st) &&
        t !== "speaking_avatar" &&
        isInteractiveExercise(st) &&
        stepPlan &&
        stepPlan.total >= 2 &&
        stepPlan.stepAlreadyPassable &&
        stepPlan.summaryEl &&
        !jumpedToActivities.has(summaryJumpKey)
      ) {
        jumpedToActivities.add(summaryJumpKey);
        const sumEl = resolveElement(stepPlan.summaryEl.id);
        if (sumEl) {
          await simulateClick(sumEl);
          await sleep(350);
          steps.push(`step-planner: step already passable (${stepPlan.passedCount}/${stepPlan.total}), skipping directly to ${stepPlan.summaryEl.id}`);
          continue;
        }
      }

      if (isAvatarContext(st)) {
        const remainingDialogueMs = Math.max(20000, 260000 - (Date.now() - t0));
        const r = await executeDialogue("", remainingDialogueMs);
        steps.push(`dialogue: ${r.message}`);
        if (!r.success) return finish({ success: false, needsAgent: true, stoppedAt: "speaking_avatar", message: r.message });
        continue;
      }

      if (t === "speaking_practice") {
        // Smart step planner: only skip pronunciation drill if the step already has (or will have from remaining activities)
        // enough passed activities (> 50%). Otherwise speak the drill via Voice Engine v3 so the step passes!
        const canSafelySkipDrill =
          !speakDrills &&
          (!stepPlan ||
            stepPlan.stepAlreadyPassable ||
            stepPlan.passedCount + stepPlan.remainingAfterCurrent >= stepPlan.requiredToPass);
        const skip = canSafelySkipDrill ? findSkipButtonEl() : null;
        if (skip) {
          const sRes = await executeSkipDrill();
          steps.push(sRes.message);
          continue;
        } else {
          const r = await executeSpeak("all");
          steps.push(`spoke drill: ${r.message || r.error || ""}`);
        }
        const n = await executeAutoNext(9);
        (n.autoReadNotes || []).forEach((x) => notes.push(x));
        continue;
      }

      if (t === "progress_test_choice") {
        return finish({
          needsAgent: true,
          stoppedAt: "progress_test_choice",
          message: "Progress Test detected: autopilot stopped to preserve exam score. Please answer questions manually using 'pick opt-X; next'."
        });
      }

      if (t === "multiple_choice") {
        const sol = await solveMultipleChoice(80);
        steps.push(`solved multiple choice: ${sol.message}`);
        if (sol.success) {
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "selection_gaps") {
        const sol = await solveSelectionGaps();
        if (sol.success) {
          steps.push(`solved selection gaps: ${sol.message}`);
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "categorize_columns") {
        const sol = await solveCategorizeColumns();
        if (sol.success) {
          steps.push(`solved categorize columns: ${sol.message}`);
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "matching_pairs") {
        const sol = await solveMatchingPairs();
        if (sol.success) {
          steps.push(`solved matching pairs: ${sol.message}`);
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "order_dialogue") {
        const sol = await solveOrderDialogue();
        if (sol.success) {
          steps.push(`solved order dialogue: ${sol.message}`);
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "fill_in_the_blanks") {
        const sol = await solveFillInTheBlanks(notes);
        if (sol.success) {
          steps.push(`solved fill in the blanks: ${sol.message}`);
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "writing_essay") {
        const r = await executeEssay("auto");
        steps.push(`essay: ${r.message}`);
        if (r.success) {
          const n = await executeAutoNext(9);
          (n.autoReadNotes || []).forEach((x) => notes.push(x));
          continue;
        }
      }

      if (t === "order_sentence") {
        const isTapSeq = getAllDocs().some((d) =>
          d.querySelector("ef-sequencing-tap-option-task")
        );
        if (isTapSeq) {
          const r = await solveOrderSentence();
          if (r.success) {
            steps.push(`solved order sentence: ${r.message}`);
            const n = await executeAutoNext(9);
            (n.autoReadNotes || []).forEach((x) => notes.push(x));
            continue;
          }
        } else if (
          getAllDocs().some((d) => d.querySelector(".ordered-item-container"))
        ) {
          const r = await executeSequence("auto");
          if (r.success) {
            steps.push(`sequenced: ${r.message}`);
            const n = await executeAutoNext(9);
            (n.autoReadNotes || []).forEach((x) => notes.push(x));
            continue;
          }
        }
      }

      if (isInteractiveExercise(st)) {
        // If this step already has >50% passed activities and a particular solver didn't finish in 1 try,
        // jump directly to Step Summary to complete the step immediately!
        if (
          stepPlan &&
          stepPlan.stepAlreadyPassable &&
          stepPlan.summaryEl &&
          !jumpedToActivities.has(summaryJumpKey)
        ) {
          jumpedToActivities.add(summaryJumpKey);
          const sumEl = resolveElement(stepPlan.summaryEl.id);
          if (sumEl) {
            await simulateClick(sumEl);
            await sleep(350);
            steps.push(`step-planner: step already passable (${stepPlan.passedCount}/${stepPlan.total}), jumping to ${stepPlan.summaryEl.id}`);
            continue;
          }
        }
        return finish({
          needsAgent: true,
          stoppedAt: t,
          message: `Needs your answer: ${t}. Use agentHint.actionTemplate, then run 'autopilot' again (or end the batch with '; auto').`
        });
      }

      if (t === "course_overview") {
        const lRes = await executeLesson("next");
        if (lRes.success) {
          steps.push(`lesson: ${lRes.message}`);
          continue;
        }
        return finish({
          needsAgent: true,
          stoppedAt: "course_overview",
          message: lRes.error || "On course overview. Run 'efekta batch \"lesson next; auto\" --json -c'."
        });
      }

      if (t === "unknown" && !st.canProceed) {
        const isInLessonPlayer =
          window.location.host.includes("lesson-player") ||
          window.location.pathname.includes("/lesson-view") ||
          getAllDocs().some((d) =>
            d.querySelector("ef-lesson-player, ef-activity, .lesson-header, button.next-task-button, .close-button")
          );

        if (isInLessonPlayer) {
          const n = await executeAutoNext(9);
          if ((n.hops || 0) > 0) {
            steps.push(`next: ${n.message}`);
            (n.autoReadNotes || []).forEach((x) => notes.push(x));
            continue;
          }
          // If reading/presentation card didn't unlock Next, advance to the next activity pill in the step!
          if (stepPlan && stepPlan.currentIdx >= 0 && stepPlan.currentIdx + 1 < stepPlan.items.length) {
            const nextAct = stepPlan.items[stepPlan.currentIdx + 1];
            if (nextAct && !jumpedToActivities.has(nextAct.id)) {
              jumpedToActivities.add(nextAct.id);
              const nextActEl = resolveElement(nextAct.id);
              if (nextActEl) {
                await simulateClick(nextActEl);
                await sleep(350);
                steps.push(`step-planner: advanced past locked card to ${nextAct.id}`);
                continue;
              }
            }
          }
          return finish({
            needsAgent: true,
            stoppedAt: "unknown",
            message: "Unknown or transitioning lesson screen - inspect state or retry autopilot."
          });
        }

        if (window.location.pathname.includes("/self-study") || window.location.pathname.includes("/home")) {
          const lRes = await executeLesson("next");
          if (lRes.success) {
            steps.push(`lesson: ${lRes.message}`);
            continue;
          }
        }
        return finish({
          needsAgent: true,
          stoppedAt: "unknown",
          message: "Not inside a lesson (dashboard or unknown page). Run 'efekta lesson next' to start the next lesson."
        });
      }

      const n = await executeAutoNext(9);
      steps.push(`next: ${n.message || n.error || "stopped"}`);
      (n.autoReadNotes || []).forEach((x) => notes.push(x));
      if (t === "video_stage" && (!n.success || (n.hops || 0) === 0)) {
        return finish({
          needsAgent: true,
          stoppedAt: "video_stage",
          message: n.error || "Video stage could not be auto-advanced - inspect agentHint."
        });
      }
    }
    // If budget ended immediately after a long exercise (e.g. avatar dialogue -> "Step passed!"),
    // finish advancing consecutive unlocked passive screens cleanly so no manual extra 'next' is needed!
    const tailSt = inspectState();
    if (
      tailSt.canProceed &&
      !isCheckOrSubmitButton(tailSt) &&
      !tailSt.isProgressTest &&
      !isAvatarContext(tailSt)
    ) {
      const tailNext = await executeAutoNext(4);
      if ((tailNext.hops || 0) > 0) {
        steps.push(`next: ${tailNext.message || "advanced"}`);
        (tailNext.autoReadNotes || []).forEach((x) => notes.push(x));
      }
      const afterTailSt = inspectState();
      if (afterTailSt.exerciseType === "lesson_completed") {
        return finish({
          needsAgent: true,
          stoppedAt: "lesson_completed",
          message: "Lesson completed (all steps passed)! Run 'efekta lesson next --json -c' to start the next lesson."
        });
      }
    }
    return finish({ needsAgent: false, message: "Autopilot step budget reached - run 'autopilot' again to continue." });
  }

  // Turbo Action 12: Autonomous Lesson Selector & Navigator ("lesson")
  // Syntax:
  // - "list" / "ls": Return structured unit & lesson summary with status (available, completed, locked)
  // - "next" / "" / "auto": Automatically find first incomplete available lesson and start it
  // - "resume": Continue currently active/in-progress lesson
  // - "close" / "exit": Close active lesson and return to self-study overview
  // - Spec: "U1L2", "1.2", "L2", "2", "final test", or search keyword ("Ordering a meal", "reservation")
  async function tryClickCloseLessonBtn() {
    const docs = getAllDocs();
    for (const d of docs) {
      const closeBtn = d.querySelector(
        "button.close-button, button[aria-label*='Close lesson'], [data-id*='close-lesson']"
      );
      if (closeBtn && isVisible(closeBtn)) {
        await simulateClick(closeBtn);
        return true;
      }
    }
    return false;
  }

  async function executeLesson(spec = "next") {
    const raw = (spec || "").trim();
    const query = raw.toLowerCase();

    // 0. Handle close / exit via SPA button (tab-level fallback handled by background.js)
    if (query === "close" || query === "exit") {
      const clicked = await tryClickCloseLessonBtn();
      await sleep(500);
      return {
        success: clicked || window.location.pathname.includes("/self-study"),
        closedByButton: clicked,
        message: "Closed lesson, returned to course overview"
      };
    }

    // 1. If currently inside a lesson player and user requested something other than "resume":
    const isInLessonView =
      window.location.pathname.includes("/lesson-view") ||
      getAllDocs().some((d) =>
        d.querySelector("ef-lesson-player, .lesson-header, ef-lesson-overview, ef-activity")
      );

    if (isInLessonView) {
      if (query === "resume") {
        return await executeAutoNext(4);
      }
      // Try SPA exit without tearing down the executing frame via NAVIGATE_TAB
      await tryClickCloseLessonBtn();

      // Wait for SPA navigation back to /gap/ui/self-study
      const waitStart = Date.now();
      while (Date.now() - waitStart < 5000) {
        await sleep(250);
        if (
          window.location.pathname.includes("/self-study") &&
          !window.location.pathname.includes("/lesson-view")
        ) {
          break;
        }
      }
      await sleep(400);
    }

    // 2. If on /gap/ui/home, navigate to /gap/ui/self-study (or resume active lesson directly)
    if (window.location.pathname.includes("/home")) {
      const docs = getAllDocs();
      let resumedDirectly = false;
      for (const doc of docs) {
        if (query === "resume") {
          const continueBtn = Array.from(doc.querySelectorAll("button, a")).find(
            (b) => isVisible(b) && /continue lesson/i.test(cleanText(b))
          );
          if (continueBtn) {
            await simulateClick(continueBtn);
            resumedDirectly = true;
            break;
          }
        }
        const studyLink = Array.from(doc.querySelectorAll("a, button")).find(
          (b) =>
            isVisible(b) &&
            (/^study$/i.test(cleanText(b)) || (b.getAttribute("href") || "").includes("/self-study"))
        );
        if (studyLink) {
          await simulateClick(studyLink);
          break;
        }
      }
      if (resumedDirectly) {
        const navStart = Date.now();
        let mounted = false;
        while (Date.now() - navStart < 6000) {
          await sleep(250);
          if (
            window.location.pathname.includes("/lesson-view") ||
            getAllDocs().some((d) =>
              d.querySelector("ef-lesson-player, .lesson-header, ef-lesson-overview, ef-activity")
            )
          ) {
            mounted = true;
            break;
          }
        }
        if (mounted) {
          await sleep(400);
          await executeAutoNext(4);
        }
        let st = inspectState();
        st = await autoPeekSelectionGapOptions(st);
        return {
          success: true,
          message: "Resumed active lesson from home",
          data: st
        };
      }
      const waitStart = Date.now();
      while (Date.now() - waitStart < 5000) {
        await sleep(250);
        if (window.location.pathname.includes("/self-study")) break;
      }
      await sleep(500);
    }

    // 3. We are on /gap/ui/self-study. Wait up to 8s for unit sections to load past skeleton placeholders.
    let units = [];
    let testCard = null;
    let currentLevel = "";
    const loadStart = Date.now();
    while (Date.now() - loadStart < 8000) {
      const docs = getAllDocs();
      for (const doc of docs) {
        if (!currentLevel) {
          const levelCandidates = doc.querySelectorAll(
            "[data-id='level-view-header'], .sticky button, .sticky h1, .sticky, header button, main > div > div:first-child"
          );
          for (const el of levelCandidates) {
            const txt = cleanText(el);
            const lvlMatch = txt.match(/\blevel\s+\d+\b/i);
            if (lvlMatch) {
              currentLevel = lvlMatch[0].replace(/\s+/g, " ");
              break;
            }
          }
        }

        const sectionEls = Array.from(
          doc.querySelectorAll("div[data-id^='selfStudy-level-view-list-section-unit-']")
        );
        if (sectionEls.length > 0) {
          units = sectionEls.map((sec, sIdx) => {
            const m = (sec.getAttribute("data-id") || "").match(/unit-(\d+)/);
            const unitNum = m ? parseInt(m[1], 10) : sIdx + 1;
            const h2 = sec.querySelector("h2[data-id^='unit-']");
            const unitTitle = h2 ? cleanText(h2) : `Unit ${unitNum}`;

            const cardEls = Array.from(
              sec.querySelectorAll(
                "div[role='link'], div[data-id^='lesson-card-'] > div[role='link']"
              )
            );
            const uniqueCards = [];
            const seen = new Set();
            for (const c of cardEls) {
              const h3 = c.querySelector("h3[data-id$='-title']") || c.querySelector("h3");
              const title = h3 ? cleanText(h3) : c.getAttribute("aria-label") || cleanText(c);
              if (title && !seen.has(title)) {
                seen.add(title);
                uniqueCards.push(c);
              }
            }

            const lessons = uniqueCards.map((linkEl, lIdx) => {
              const h3 = linkEl.querySelector("h3[data-id$='-title']") || linkEl.querySelector("h3");
              const lessonTitle = h3 ? cleanText(h3) : "";
              const aria = linkEl.getAttribute("aria-label") || "";
              const lm =
                aria.match(/Lesson\s*(\d+)/i) ||
                (linkEl.parentElement?.getAttribute("data-id") || "").match(/lesson-card-(\d+)/);
              const lessonNum = lm ? parseInt(lm[1], 10) : lIdx + 1;

              const hasDisabledAttr =
                linkEl.getAttribute("aria-disabled") === "true" ||
                linkEl.classList.contains("cursor-not-allowed");
              const hasLockIcon =
                linkEl.querySelector("svg[data-icon='lock'], [data-testid*='lock'], [aria-label*='locked' i]") !== null;
              const isLocked = hasDisabledAttr || hasLockIcon;

              // On Efekta Catalyst /self-study, completed lessons have an enabled card with a circular checkmark badge (div[class*='rounded-full'] svg)
              const hasCompletedBadge =
                !isLocked &&
                linkEl.querySelector(
                  "[data-icon='check'], .is-passed, .completed, div[class*='rounded-full'] svg"
                ) !== null;

              const isCompleted =
                hasCompletedBadge ||
                (linkEl.innerText || "").includes("100%") ||
                aria.toLowerCase().includes("completed");

              const status = isCompleted ? "completed" : isLocked ? "locked" : "available";
              const code = `U${unitNum}L${lessonNum}`;

              return {
                unit: unitNum,
                lesson: lessonNum,
                code,
                title: lessonTitle || aria.replace(/^Lesson \d+ of \d+, /i, ""),
                status,
                completed: isCompleted,
                locked: isLocked,
                element: linkEl
              };
            });

            return {
              unit: unitNum,
              title: unitTitle,
              lessons
            };
          });

          // Check final test card
          const testEl = doc.querySelector("div[data-id='level-view-test-card']");
          if (testEl) {
            const testBtn = testEl.querySelector("button, a, div[role='button']");
            const testLocked =
              (testEl.innerText || "").toLowerCase().includes("locked") ||
              testBtn?.getAttribute("aria-disabled") === "true";
            testCard = {
              title: "Take the final test",
              code: "TEST",
              status: testLocked ? "locked" : "available",
              element: testBtn || testEl
            };
          }
          break;
        }
      }
      if (units.length > 0) break;
      await sleep(250);
    }

    if (units.length === 0) {
      return {
        success: false,
        error: "Could not find unit or lesson cards on page. Make sure you are on Efekta course page."
      };
    }

    // 4. If target is "list" or "ls": return structured summary
    if (query === "list" || query === "ls") {
      let nextLesson = null;
      for (const u of units) {
        for (const l of u.lessons) {
          if (l.status === "available" && !l.completed) {
            nextLesson = { code: l.code, title: l.title, unit: l.unit, lesson: l.lesson };
            break;
          }
        }
        if (nextLesson) break;
      }
      if (!nextLesson && testCard && testCard.status === "available") {
        nextLesson = { code: "TEST", title: testCard.title };
      }

      const cleanUnits = units.map((u) => ({
        unit: u.unit,
        title: u.title,
        lessons: u.lessons.map((l) => ({
          unit: l.unit,
          lesson: l.lesson,
          code: l.code,
          title: l.title,
          status: l.status,
          completed: l.completed,
          locked: l.locked
        }))
      }));

      return {
        success: true,
        message: `Course status: ${currentLevel || "Current Level"} - Next: ${
          nextLesson ? nextLesson.code + " (" + nextLesson.title + ")" : "All done!"
        }`,
        data: {
          currentLevel,
          nextLesson,
          units: cleanUnits,
          finalTest: testCard
            ? { code: testCard.code, title: testCard.title, status: testCard.status }
            : null
        }
      };
    }

    // 5. Find target lesson
    let target = null;

    if (query === "next" || query === "" || query === "auto") {
      for (const u of units) {
        for (const l of u.lessons) {
          if (l.status === "available" && !l.completed) {
            target = l;
            break;
          }
        }
        if (target) break;
      }
      if (!target && testCard && testCard.status === "available") {
        target = testCard;
      }
    } else if (/^(?:unit|u)?\s*(\d+)\s*(?:[._\-]|lesson|l)\s*(\d+)$/i.test(query)) {
      const m = query.match(/^(?:unit|u)?\s*(\d+)\s*(?:[._\-]|lesson|l)\s*(\d+)$/i);
      const reqU = parseInt(m[1], 10);
      const reqL = parseInt(m[2], 10);
      const u = units.find((x) => x.unit === reqU);
      if (u) {
        target = u.lessons.find((x) => x.lesson === reqL);
      }
    } else if (/^(?:unit|u)\s*(\d+)$/i.test(query)) {
      const reqU = parseInt(query.match(/^(?:unit|u)\s*(\d+)$/i)[1], 10);
      const u = units.find((x) => x.unit === reqU);
      if (u) {
        target = u.lessons.find((x) => x.status === "available" && !x.completed) || u.lessons[0];
      }
    } else if (/^(?:lesson|l)?\s*(\d+)$/i.test(query)) {
      const reqL = parseInt(query.match(/^(?:lesson|l)?\s*(\d+)$/i)[1], 10);
      const activeUnit = units.find((u) => u.lessons.some((l) => l.status === "available")) || units[0];
      if (activeUnit) {
        target = activeUnit.lessons.find((l) => l.lesson === reqL);
      }
    } else if (query.includes("test")) {
      target = testCard;
    } else {
      for (const u of units) {
        for (const l of u.lessons) {
          if (l.title.toLowerCase().includes(query)) {
            target = l;
            break;
          }
        }
        if (target) break;
      }
    }

    if (!target) {
      return {
        success: false,
        error: `Could not find lesson matching "${spec}". Run 'efekta lesson list' to see available lessons.`
      };
    }

    if (target.locked || target.status === "locked") {
      return {
        success: false,
        error: `Lesson ${target.code || ""} (${target.title}) is locked. Complete preceding units first.`
      };
    }

    // 6. Click target lesson card
    const clickTarget = target.element.querySelector("h3") || target.element;
    try {
      clickTarget.scrollIntoView({ behavior: "instant", block: "center" });
    } catch (_) {}
    await sleep(150);
    await simulateClick(clickTarget);

    // 7. Wait for lesson player to mount
    const navStart = Date.now();
    let mounted = false;
    while (Date.now() - navStart < 6000) {
      await sleep(250);
      if (
        window.location.pathname.includes("/lesson-view") ||
        getAllDocs().some((d) =>
          d.querySelector("ef-lesson-player, .lesson-header, ef-lesson-overview, ef-activity")
        )
      ) {
        mounted = true;
        break;
      }
    }

    // 8. Auto-advance through overview/intro screens to land directly on Step 1
    let autoRes = null;
    if (mounted) {
      await sleep(500);
      autoRes = await executeAutoNext(4);
    }

    let st = inspectState();
    st = await autoPeekSelectionGapOptions(st);

    return {
      success: true,
      message: `Started ${target.code || ""}: ${target.title}`,
      lesson: {
        code: target.code,
        title: target.title,
        unit: target.unit,
        lesson: target.lesson
      },
      autoAdvance: autoRes,
      data: st
    };
  }

  async function executeSingleCommand(cmd) {
    const action = (cmd.action || "").toLowerCase();
    switch (action) {
      case "status":
      case "state": {
        let st = inspectState();
        st = await autoPeekSelectionGapOptions(st);
        return { success: true, data: st };
      }
      case "click":
      case "pick": {
        return await executePick(cmd.target || cmd.text);
      }
      case "pair":
      case "match": {
        return await executePair(cmd.target || cmd.text);
      }
      case "sort": {
        return await executeSort(cmd.target || cmd.text);
      }
      case "gaps":
      case "fill": {
        return await executeGaps(cmd.target || cmd.text);
      }
      case "skip": {
        return await executeSkipDrill();
      }
      case "seek": {
        const docs = getAllDocs();
        const count = await fastForwardPassiveMedia(docs);
        return { success: true, message: `Fast-forwarded ${count} media element(s)` };
      }
      case "speak":
      case "say": {
        return await executeSpeak(cmd.target || cmd.text || "");
      }
      case "voice": {
        const sub = (cmd.target || "status").toLowerCase();
        if (sub === "disarm" || sub === "off" || sub === "reset") {
          const r = await callVoiceBridge({ type: "disarm", closeSession: true });
          return { success: true, message: "Microphone disarmed (real mic active)", data: r };
        }
        if (sub === "events" || sub === "log") {
          const r = await callVoiceBridge({ type: "events", limit: 40 });
          return { success: true, data: r };
        }
        const r = await callVoiceBridge({ type: "status" });
        return { success: true, data: r };
      }
      case "next":
      case "ff": {
        return await executeAutoNext(cmd.amount || 9);
      }
      case "dialogue":
      case "avatar": {
        return await executeDialogue(cmd.target || cmd.text || "");
      }
      case "lesson":
      case "unit": {
        return await executeLesson(cmd.target || cmd.text || "next");
      }
      case "auto":
      case "autopilot": {
        return await executeAutopilot(cmd.target || cmd.text || "");
      }
      case "drag": {
        await waitUntilUnlocked(1500);
        const src = resolveElement(cmd.source);
        const dst = resolveElement(cmd.target);
        if (!src || !dst) {
          return {
            success: false,
            error: `Drag source (${cmd.source}: ${!!src}) or target (${cmd.target}: ${!!dst}) not found`
          };
        }
        await simulateDragAndDrop(src, dst);
        return { success: true, message: `Dragged ${cmd.source} -> ${cmd.target}` };
      }
      case "type": {
        await dismissOverlaysIfPresent();
        const el = resolveElement(cmd.target);
        if (!el) return { success: false, error: `Input element not found: ${cmd.target}` };
        await simulateType(el, cmd.text || "", cmd.delayMs || 6);
        return { success: true, message: `Typed "${cmd.text}" into ${cmd.target}` };
      }
      case "press":
      case "key": {
        const key = cmd.text || cmd.target;
        if (!key) return { success: false, error: "No key specified for press" };
        const target = cmd.text ? cmd.target : "";
        await simulateKeyPress(target, key);
        return { success: true, message: `Pressed key ${key}` };
      }
      case "_click_close_lesson": {
        const clicked = await tryClickCloseLessonBtn();
        return { success: clicked, message: clicked ? "Clicked close lesson button" : "Close button not found" };
      }
      case "scroll": {
        const rawAmt = Number(cmd.amount);
        const mag = Number.isFinite(rawAmt) && rawAmt !== 0 ? Math.abs(rawAmt) : 400;
        const dy = cmd.direction === "up" ? -mag : rawAmt < 0 ? rawAmt : mag;
        scrollContainerElements(getAllDocs(), dy);
        return { success: true, message: `Scrolled ${dy}px` };
      }
      case "wait":
      case "sleep": {
        const cond = cmd.target || cmd.delayMs || 200;
        return await waitForCondition(cond, cmd.amount || 15000);
      }
      case "solve_choice": {
        const res = await solveMultipleChoice(cmd.delayMs || 140);
        return { success: res.success, message: res.message, error: res.error, data: res };
      }
      case "solve_gaps": {
        const st = inspectState();
        const res =
          st.exerciseType === "fill_in_the_blanks"
            ? await solveFillInTheBlanks([])
            : await solveSelectionGaps();
        return { success: res.success, message: res.message, error: res.error, data: res };
      }
      case "solve_sort": {
        const res = await solveCategorizeColumns();
        return { success: res.success, message: res.message, error: res.error, data: res };
      }
      case "solve_pair": {
        const res = await solveMatchingPairs();
        return { success: res.success, message: res.message, error: res.error, data: res };
      }
      case "solve_order": {
        const res = await solveOrderDialogue();
        return { success: res.success, message: res.message, error: res.error, data: res };
      }
      case "solve_auto": {
        const res = await solveCurrentExercise();
        return { success: res.success, message: res.message, error: res.error, data: res };
      }
      case "solve_sentence": {
        if (isProgressTest()) {
          return {
            success: false,
            error: "Progress Test detected: trial-and-error solver ('solve sentence') is strictly disabled on formal assessments."
          };
        }
        const isTapSeq = getAllDocs().some((d) =>
          d.querySelector("ef-sequencing-tap-option-task")
        );
        if (isTapSeq) {
          const target = (cmd.target || cmd.text || "").trim();
          if (target && target.toLowerCase() !== "auto") {
            return await executeSequence(target);
          }
          const res = await solveOrderSentence();
          return { success: res.success, message: res.message, error: res.error, data: res };
        }
        const hasOrderedOnly = getAllDocs().some((d) =>
          d.querySelector(".ordered-item-container")
        );
        if (hasOrderedOnly) {
          return await executeSequence(cmd.target || cmd.text || "auto");
        }
        const hasSeqTask = getAllDocs().some((d) =>
          d.querySelector("ef-sequencing-task, ef-sequencing-sort-column-item")
        );
        if (hasSeqTask) {
          const res = await solveOrderDialogue();
          return { success: res.success, message: res.message, error: res.error, data: res };
        }
        const res = await solveSentenceHeuristic();
        return { success: res.success, message: res.message, data: res };
      }
      case "essay":
      case "write": {
        return await executeEssay(cmd.target || cmd.text || "");
      }
      case "sequence": {
        return await executeSequence(cmd.target || cmd.text || "");
      }
      case "skip_speaking": {
        if (isProgressTest()) {
          return {
            success: false,
            error: "Progress Test detected: skipping speaking tasks is disabled on formal assessments."
          };
        }
        const st = inspectState();
        const hasSkipBtn = st.elements.some((e) => e.type === "skip_btn" && !e.disabled);
        if (st.exerciseType === "speaking_practice" || hasSkipBtn) {
          return await executeSkipDrill();
        }
        const res = await solveSpeakingTask();
        return {
          success: res.success,
          message: res.message || "Speaking solver executed",
          data: res
        };
      }
      case "eval": {
        const rawTarget = String(cmd.target || "").trim();
        if (!rawTarget) {
          return { success: false, error: "No CSS selector specified for eval" };
        }
        const lowerTarget = rawTarget.toLowerCase();
        const docs = getAllDocs();

        if (lowerTarget.startsWith("page:") || lowerTarget.startsWith("js:")) {
          return {
            success: false,
            error: "Arbitrary JavaScript eval is disabled; pass a CSS selector, 'info:<sel>', or 'click:<sel>'"
          };
        }

        if (lowerTarget.startsWith("info:")) {
          const sel = rawTarget.slice(5).trim();
          const infos = [];
          for (const doc of docs) {
            let elements = [];
            try {
              elements = Array.from(doc.querySelectorAll(sel));
            } catch (e) {
              return { success: false, error: `Invalid CSS selector: ${sel}` };
            }
            for (const el of elements.slice(0, 10)) {
              const rect = el.getBoundingClientRect();
              const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
              const cs = win.getComputedStyle(el);
              infos.push({
                tag: el.tagName.toLowerCase(),
                id: el.getAttribute("data-efekta-id") || el.id || "",
                className: getClassName(el),
                text: cleanText(el),
                value: el.value !== undefined ? el.value : "",
                parent: el.parentElement ? el.parentElement.tagName.toLowerCase() + " " + getClassName(el.parentElement) : "",
                visible: isVisible(el),
                display: cs.display,
                cursor: cs.cursor,
                pointerEvents: cs.pointerEvents,
                rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
                html: String(el.outerHTML || "").slice(0, 400),
                childrenCount: el.children.length
              });
            }
          }
          return { success: true, data: infos };
        }

        if (lowerTarget.startsWith("click:")) {
          const sel = rawTarget.slice(6).trim();
          for (const doc of docs) {
            let el = null;
            try {
              el = doc.querySelector(sel);
            } catch (e) {
              return { success: false, error: `Invalid CSS selector: ${sel}` };
            }
            if (el) {
              await simulateClick(el);
              return { success: true, message: `Clicked ${sel}`, clicked: true, tag: el.tagName };
            }
          }
          return { success: false, error: `Element not found for click: ${sel}` };
        }

        const selector = rawTarget;
        const nodes = [];
        for (const doc of docs) {
          try {
            nodes.push(...Array.from(doc.querySelectorAll(selector)));
          } catch (e) {
            return { success: false, error: `Invalid CSS selector: ${selector}` };
          }
          const allHosts = doc.querySelectorAll("*");
          for (const host of allHosts) {
            if (host.shadowRoot) {
              try {
                nodes.push(...Array.from(host.shadowRoot.querySelectorAll(selector)));
              } catch (_) {}
            }
          }
        }
        return {
          success: true,
          data: nodes.slice(0, 50).map((n) => ({
            tag: n.tagName.toLowerCase(),
            id: n.getAttribute("data-efekta-id") || n.id || "",
            className: getClassName(n).slice(0, 80),
            text: cleanText(n).slice(0, 200),
            src: n.getAttribute("src") || "",
            href: n.getAttribute("href") || ""
          }))
        };
      }
      default:
        return { success: false, error: `Unknown action: ${action}` };
    }
  }

  const NAV_RESET_ACTIONS = new Set([
    "next",
    "ff",
    "auto",
    "autopilot",
    "dialogue",
    "avatar",
    "essay",
    "write",
    "lesson",
    "unit",
    "skip",
    "skip_speaking"
  ]);

  async function processRequest(request) {
    if (request && typeof request._tabUrl === "string" && request._tabUrl) {
      lastKnownTabUrl = request._tabUrl;
    }

    if (request.action === "batch") {
      const commands = Array.isArray(request.commands) ? request.commands : [];
      if (commands.length === 0) {
        return {
          success: false,
          error: "Batch command list is empty"
        };
      }
      // Take upfront pre-batch snapshot so consecutive same-screen sort/pick/pair commands never suffer from DOM ID shifts
      inspectState();
      batchElementSnapshot.clear();
      batchTextSnapshot.clear();
      for (const [k, v] of elementRegistry.entries()) batchElementSnapshot.set(k, v);
      for (const [k, v] of idToTextMap.entries()) batchTextSnapshot.set(k, v);
      inBatchExecution = true;

      const results = [];
      const autoReadNotes = [];
      let stoppedAt;
      let needsAgent;
      let steps;
      try {
        for (const sub of commands) {
          const subAct = String(sub.action || "").toLowerCase();
          // Clear pre-batch DOM snapshot before any navigational/multi-screen command so new screens never match stale nodes
          if (NAV_RESET_ACTIONS.has(subAct)) {
            inBatchExecution = false;
            batchElementSnapshot.clear();
            batchTextSnapshot.clear();
          }
          const r = await executeSingleCommand(sub);
          if (r.autoReadNotes && r.autoReadNotes.length > 0) {
            for (const n of r.autoReadNotes) {
              if (!autoReadNotes.includes(n)) autoReadNotes.push(n);
            }
          }
          if (r.stoppedAt) stoppedAt = r.stoppedAt;
          if (typeof r.needsAgent === "boolean") needsAgent = r.needsAgent;
          if (Array.isArray(r.steps) && r.steps.length > 0) steps = r.steps;
          results.push({ action: sub.action, target: sub.target, ...r });
          if (stoppedAt === "human_verification_required") break;
          if (!r.success && sub.stopOnError) break;
        }
      } finally {
        inBatchExecution = false;
        batchElementSnapshot.clear();
        batchTextSnapshot.clear();
      }

      let finalState = inspectState();
      finalState = await autoPeekSelectionGapOptions(finalState);
      if (autoReadNotes.length > 0) {
        finalState.autoReadNotes = autoReadNotes;
      }
      const allOk = results.every((r) => r.success);
      const firstErr = results.find((r) => !r.success);
      return {
        success: allOk,
        message: `Executed ${results.length} batch commands`,
        error: allOk ? undefined : (firstErr?.error || firstErr?.message || "Batch command failed"),
        ...(stoppedAt ? { stoppedAt } : {}),
        ...(typeof needsAgent === "boolean" ? { needsAgent } : {}),
        ...(steps ? { steps } : {}),
        results,
        data: finalState
      };
    }

    const result = await executeSingleCommand(request);
    const act = (request.action || "").toLowerCase();
    const isSolverAction = act.startsWith("solve_") || act === "skip_speaking";
    const isNonPageStateAction =
      act === "status" ||
      act === "state" ||
      act === "eval" ||
      act === "voice" ||
      act === "screenshot";
    if (!isNonPageStateAction && (!result.data || isSolverAction)) {
      const hasPageState =
        result.data &&
        typeof result.data === "object" &&
        !Array.isArray(result.data) &&
        typeof result.data.exerciseType === "string";
      if (!hasPageState) {
        let st = inspectState();
        st = await autoPeekSelectionGapOptions(st);
        if (result.autoReadNotes && result.autoReadNotes.length > 0) {
          st.autoReadNotes = result.autoReadNotes;
        }
        // Preserve solver-specific metadata (e.g. matched, sorted, filled, clicked, analysis) alongside PageState
        if (result.data && typeof result.data === "object" && !Array.isArray(result.data)) {
          result.data = Object.assign({}, result.data, st);
        } else {
          result.data = st;
        }
      }
    }
    return result;
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Serialize concurrent commands so shared DOM registry & batch snapshot state can never interleave
    const run = commandQueue.then(
      () => processRequest(request),
      () => processRequest(request)
    );
    commandQueue = run.then(
      () => {},
      () => {}
    );
    run.then(
      (res) => sendResponse(res),
      (err) => {
        inBatchExecution = false;
        batchElementSnapshot.clear();
        batchTextSnapshot.clear();
        sendResponse({
          success: false,
          error: err && err.message ? err.message : String(err)
        });
      }
    );
    return true;
  });
})();
