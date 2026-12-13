// Efekta Bridge - Content Module: DOM visibility, fast probe, event simulation & element resolution
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    getClassName,
    hasClassToken,
    isCorrectClass,
    isIncorrectClass,
    isDisabledClass,
    sleep,
    callVoiceBridge,
    getHumanizeConfig,
    humanGaussian,
    humanRangeMs,
    humanScaleMs
  } = E;
  const { elementRegistry, idToTextMap, batchElementSnapshot, batchTextSnapshot } = E.state;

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

  // Lightweight zero-mutation DOM probe for hot polling loops (avoids full E.inspectState() layout thrashing)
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

    const hCfg = getHumanizeConfig();
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    try {
      if (hCfg) {
        const preRect = el.getBoundingClientRect();
        const vh = win.innerHeight || 900;
        const vw = win.innerWidth || 1440;
        const outOfView =
          preRect.bottom < 0 || preRect.top > vh || preRect.right < 0 || preRect.left > vw;
        if (outOfView) {
          el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
          await sleep(humanRangeMs(160, 340));
        }
      } else {
        el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
      }
    } catch (_) {}

    const PEvent = win.PointerEvent || PointerEvent;
    const MEvent = win.MouseEvent || MouseEvent;

    const rect = el.getBoundingClientRect();
    let x = rect.left + rect.width / 2;
    let y = rect.top + rect.height / 2;
    const doc = el.ownerDocument || document;
    let hitEl = el;

    if (hCfg && rect.width > 6 && rect.height > 6) {
      const ox = Math.max(-0.26, Math.min(0.26, humanGaussian() * 0.13));
      const oy = Math.max(-0.26, Math.min(0.26, humanGaussian() * 0.13));
      const candX = rect.left + rect.width * (0.5 + ox);
      const candY = rect.top + rect.height * (0.5 + oy);
      let okHit = true;
      try {
        if (typeof doc.elementFromPoint === "function") {
          const topEl = doc.elementFromPoint(candX, candY);
          if (topEl && !(topEl === el || el.contains(topEl) || topEl.contains(el))) {
            okHit = false;
          }
        }
      } catch (_) {}
      if (okHit) {
        x = candX;
        y = candY;
      }
      if (E.state.humanizeStats) {
        E.state.humanizeStats.humanClicks = (E.state.humanizeStats.humanClicks || 0) + 1;
      }
    }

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
    if (hCfg) {
      await sleep(humanRangeMs(18, 55));
    }
    hitEl.dispatchEvent(new PEvent("pointerdown", baseInit));
    hitEl.dispatchEvent(new MEvent("mousedown", baseInit));

    if (typeof hitEl.focus === "function") {
      try {
        hitEl.focus({ preventScroll: true });
      } catch (_) {}
    }

    await sleep(hCfg ? humanRangeMs(hCfg.clickHoldMs[0], hCfg.clickHoldMs[1]) : 20);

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
    const hCfg = getHumanizeConfig();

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
            await sleep(hCfg ? humanRangeMs(180, 420) : 60);
            return true;
          }
        }
      }
    } catch (_) {}

    try {
      const scrollBehavior = hCfg ? "smooth" : "instant";
      sourceEl.scrollIntoView({ behavior: scrollBehavior, block: "center" });
      targetEl.scrollIntoView({ behavior: scrollBehavior, block: "center" });
    } catch (_) {}

    await sleep(hCfg ? humanRangeMs(90, 200) : 10);

    const srcRect = sourceEl.getBoundingClientRect();
    const dstRect = targetEl.getBoundingClientRect();

    const jitterPos = (r) => {
      if (!hCfg || r.width <= 6 || r.height <= 6) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      const ox = Math.max(-0.2, Math.min(0.2, humanGaussian() * 0.1));
      const oy = Math.max(-0.2, Math.min(0.2, humanGaussian() * 0.1));
      return { x: r.left + r.width * (0.5 + ox), y: r.top + r.height * (0.5 + oy) };
    };
    const startPt = jitterPos(srcRect);
    const endPt = jitterPos(dstRect);
    const startX = startPt.x;
    const startY = startPt.y;
    const endX = endPt.x;
    const endY = endPt.y;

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

    await sleep(hCfg ? humanRangeMs(55, 130) : 40);

    const steps = hCfg ? 14 + Math.floor(Math.random() * 9) : 12;
    // Slight quadratic Bezier arc for natural hand motion under --humanize
    const dx = endX - startX;
    const dy = endY - startY;
    const dist = Math.hypot(dx, dy) || 1;
    const arcSign = Math.random() < 0.5 ? -1 : 1;
    const arcMag = hCfg ? Math.min(55, Math.max(12, dist * 0.12)) * (0.6 + Math.random() * 0.8) : 0;
    const ctrlX = (startX + endX) / 2 + (-dy / dist) * arcMag * arcSign;
    const ctrlY = (startY + endY) / 2 + (dx / dist) * arcMag * arcSign;
    if (hCfg && E.state.humanizeStats) {
      E.state.humanizeStats.bezierDrags = (E.state.humanizeStats.bezierDrags || 0) + 1;
    }

    for (let i = 1; i <= steps; i++) {
      const rawT = i / steps;
      const t = hCfg
        ? rawT < 0.5
          ? 2 * rawT * rawT
          : 1 - Math.pow(-2 * rawT + 2, 2) / 2
        : rawT;
      const omt = 1 - t;
      const curX = hCfg
        ? omt * omt * startX + 2 * omt * t * ctrlX + t * t * endX
        : startX + dx * rawT;
      const curY = hCfg
        ? omt * omt * startY + 2 * omt * t * ctrlY + t * t * endY
        : startY + dy * rawT;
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
      await sleep(hCfg ? humanRangeMs(16, 38) : 25);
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

  const QWERTY_NEIGHBORS = {
    a: "sqw", b: "vgn", c: "xdfv", d: "sfcxe", e: "wrsd", f: "dgrcv", g: "fhtvb",
    h: "gjybn", i: "ujko", j: "hkunm", k: "jlim", l: "kop", m: "njk", n: "bhjm",
    o: "iklp", p: "ol", q: "wa", r: "etdf", s: "awedxz", t: "ryfg", u: "yhji",
    v: "cfgb", w: "qase", x: "zsdc", y: "tugh", z: "asx"
  };

  function humanCharDelayMs(ch, hCfg) {
    if (ch === "\n") return humanRangeMs(hCfg.typeParaMs[0], hCfg.typeParaMs[1]);
    if (/[.,!?;:]/.test(ch)) return humanRangeMs(hCfg.typePunctMs[0], hCfg.typePunctMs[1]);
    if (ch === " ") return humanRangeMs(hCfg.typeCharMs[0] * 1.4, hCfg.typeCharMs[1] * 1.7);
    return humanRangeMs(hCfg.typeCharMs[0], hCfg.typeCharMs[1]);
  }

  // Simulate text typing compatible with React/Angular and contenteditable blanks.
  // Fast-paths long essay inputs (>50 chars) in <50ms in Turbo mode; types character-by-character under --humanize!
  async function simulateType(el, text, delayMs = 6) {
    if (!el) return false;
    const hCfg = getHumanizeConfig();
    await dismissOverlaysIfPresent();
    await simulateClick(el);
    try {
      el.focus();
    } catch (_) {}

    const str = String(text || "");
    const isContentEditable =
      el.isContentEditable || el.getAttribute("contenteditable") === "true";

    const typeSingleChar = (curText, ch, inputType = "insertText") => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", { key: ch, bubbles: true, cancelable: true })
      );
      el.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType,
          data: inputType === "insertText" ? ch : null
        })
      );
      if (isContentEditable) {
        el.textContent = curText;
      } else {
        setNativeValue(el, curText);
      }
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType,
          data: inputType === "insertText" ? ch : null
        })
      );
      el.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
    };

    if (isContentEditable) {
      el.textContent = "";
      el.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })
      );
      if (!hCfg && str.length > 35) {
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
        let current = "";
        for (let idx = 0; idx < str.length; idx++) {
          const ch = str[idx];
          if (
            hCfg &&
            str.length > 6 &&
            idx > 0 &&
            idx < str.length - 1 &&
            QWERTY_NEIGHBORS[ch] &&
            Math.random() < hCfg.typoProb
          ) {
            const neigh = QWERTY_NEIGHBORS[ch];
            const wrongCh = neigh[Math.floor(Math.random() * neigh.length)];
            typeSingleChar(current + wrongCh, wrongCh, "insertText");
            await sleep(humanRangeMs(110, 230));
            typeSingleChar(current, "Backspace", "deleteContentBackward");
            await sleep(humanRangeMs(55, 125));
            if (E.state.humanizeStats) {
              E.state.humanizeStats.typosFixed = (E.state.humanizeStats.typosFixed || 0) + 1;
            }
          }
          current += ch;
          typeSingleChar(current, ch, "insertText");
          if (hCfg) {
            if (E.state.humanizeStats) {
              E.state.humanizeStats.typedChars = (E.state.humanizeStats.typedChars || 0) + 1;
            }
            const d = humanCharDelayMs(ch, hCfg);
            if (d > 0) await sleep(d);
          } else if (delayMs > 0) {
            await sleep(delayMs);
          }
        }
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    setNativeValue(el, "");
    el.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })
    );

    if (!hCfg && str.length > 50) {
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
    for (let idx = 0; idx < str.length; idx++) {
      const ch = str[idx];
      if (
        hCfg &&
        str.length > 6 &&
        idx > 0 &&
        idx < str.length - 1 &&
        QWERTY_NEIGHBORS[ch] &&
        Math.random() < hCfg.typoProb
      ) {
        const neigh = QWERTY_NEIGHBORS[ch];
        const wrongCh = neigh[Math.floor(Math.random() * neigh.length)];
        typeSingleChar(current + wrongCh, wrongCh, "insertText");
        await sleep(humanRangeMs(110, 230));
        typeSingleChar(current, "Backspace", "deleteContentBackward");
        await sleep(humanRangeMs(55, 125));
        if (E.state.humanizeStats) {
          E.state.humanizeStats.typosFixed = (E.state.humanizeStats.typosFixed || 0) + 1;
        }
      }
      current += ch;
      typeSingleChar(current, ch, "insertText");
      if (hCfg) {
        if (E.state.humanizeStats) {
          E.state.humanizeStats.typedChars = (E.state.humanizeStats.typedChars || 0) + 1;
        }
        const d = humanCharDelayMs(ch, hCfg);
        if (d > 0) await sleep(d);
      } else if (stepDelay > 0) {
        await sleep(stepDelay);
      }
    }
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));
    if (hCfg && str.length > 50) {
      try {
        const efId = el.getAttribute("data-efekta-id") || "";
        await callVoiceBridge({
          type: "triggerZoneInput",
          efId
        });
      } catch (_) {}
      await sleep(humanScaleMs(80));
    }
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
      if (E.state.inBatchExecution && batchElementSnapshot.has(target)) {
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
          (E.state.inBatchExecution && batchTextSnapshot.get(target)) || idToTextMap.get(target);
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
    E.inspectState();
    return findOnce(true);
  }

  // Extract visible media status (Video & Audio)

  Object.assign(E, {
    NEXT_BTN_TEXT_RE,
    CHECK_SUBMIT_RE,
    isVisible,
    cleanText,
    probeFastStatus,
    waitUntilUnlocked,
    dismissOverlaysIfPresent,
    simulateClick,
    simulateDragAndDrop,
    setNativeValue,
    simulateType,
    simulateKeyPress,
    getAllDocs,
    findInteractiveByText,
    resolveElement
  });
})();
