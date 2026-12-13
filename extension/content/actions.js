// Efekta Bridge - Content Module: Core turbo actions (pick, pair, sort, gaps, scroll, media, auto-next)
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    getClassName,
    isCorrectClass,
    sleep,
    isVisible,
    cleanText,
    probeFastStatus,
    waitUntilUnlocked,
    dismissOverlaysIfPresent,
    simulateClick,
    simulateType,
    getAllDocs,
    findInteractiveByText,
    resolveElement,
    inspectState,
    getHumanizeConfig,
    humanRangeMs,
    humanPause
  } = E;
  const { idToTextMap, batchTextSnapshot } = E.state;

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
    if (!E.state.inBatchExecution) inspectState();
    const snapshots = targets.map((t) => ({
      target: t,
      el: resolveElement(t),
      text: (E.state.inBatchExecution && batchTextSnapshot.get(t)) || idToTextMap.get(t) || t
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
    if (!E.state.inBatchExecution) inspectState();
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
          (E.state.inBatchExecution && batchTextSnapshot.get(leftKey)) ||
          idToTextMap.get(leftKey) ||
          (leftEl ? cleanText(leftEl) : leftKey),
        rightText:
          (E.state.inBatchExecution && batchTextSnapshot.get(rightKey)) ||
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
    if (!E.state.inBatchExecution) inspectState();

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
        (E.state.inBatchExecution && batchTextSnapshot.get(slotKey)) ||
        idToTextMap.get(slotKey) ||
        (slotEl ? cleanText(slotEl) : slotKey);
      const items = itemKeys.map((k) => {
        const el = resolveElement(k);
        return {
          key: k,
          el,
          text:
            (E.state.inBatchExecution && batchTextSnapshot.get(k)) ||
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
          (gapBtn === E.state.lastOpenedGapEl ||
            gapCls.includes("selected") ||
            gapCls.includes("active") ||
            gapCls.includes("open") ||
            gapBtn.getAttribute("aria-expanded") === "true" ||
            !!(gapBtn.closest && gapBtn.closest(".selected, .active, .open")));

        if (!isGapAlreadySelected && gapBtn) {
          // Wait briefly if a previous slot's drawer is still animating out so we never read stale options!
          if (drawerOpts.length > 0 && E.state.lastOpenedGapEl && E.state.lastOpenedGapEl !== gapBtn) {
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
          E.state.lastOpenedGapEl = gapBtn;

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
          E.state.lastOpenedGapEl = gapBtn;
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
        E.state.lastOpenedGapEl = null;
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
        const subSolve = await E.solveSelectionGaps();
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
      if (E.isSummaryVisible()) {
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

  // Humanized reading scroll: scrolls in 2-5 smooth chunks with natural reading pauses instead of instant jump to bottom
  async function scrollReadingHumanized(docs) {
    const hCfg = getHumanizeConfig();
    if (!hCfg) return scrollContainerElements(docs, null);
    let scrolledAny = false;
    const selector =
      ".task-area, [cdkscrollable], .tasks-scroll-internal, .scrollable-panel, [class*='scrollable'], .content, .reading-activity__content, .task-wp";
    const stepCount =
      hCfg.scrollSteps[0] +
      Math.floor(Math.random() * Math.max(1, hCfg.scrollSteps[1] - hCfg.scrollSteps[0] + 1));

    const targets = [];
    for (const doc of docs || getAllDocs()) {
      const scrollables = Array.from(doc.querySelectorAll(selector));
      const rootScroller = doc.scrollingElement || doc.documentElement;
      if (rootScroller && !scrollables.includes(rootScroller)) scrollables.push(rootScroller);
      if (doc.body && !scrollables.includes(doc.body)) scrollables.push(doc.body);
      for (const el of scrollables) {
        if (el.scrollHeight > el.clientHeight + 20) targets.push(el);
      }
    }

    for (let s = 1; s <= stepCount; s++) {
      const frac = s / stepCount;
      for (const el of targets) {
        const targetTop = Math.floor((el.scrollHeight - el.clientHeight) * frac);
        if (typeof el.scrollTo === "function") {
          try {
            el.scrollTo({ top: targetTop, behavior: "smooth" });
          } catch (_) {
            el.scrollTop = targetTop;
          }
        } else {
          el.scrollTop = targetTop;
        }
        el.dispatchEvent(new Event("scroll", { bubbles: true }));
        scrolledAny = true;
      }
      if (scrolledAny) {
        if (E.state.humanizeStats) {
          E.state.humanizeStats.smoothScrolls = (E.state.humanizeStats.smoothScrolls || 0) + 1;
        }
        await sleep(humanRangeMs(hCfg.scrollPauseMs[0], hCfg.scrollPauseMs[1]));
      }
    }
    if (!scrolledAny) {
      return scrollContainerElements(docs, null);
    }
    return true;
  }

  // Click Angular's overlay Play controls on passive intro/reading media cards (unlocks video_stage in ~100ms)
  async function clickPassiveMediaControls(docs) {
    const hCfg = getHumanizeConfig();
    let clickedAny = false;
    for (const doc of docs || getAllDocs()) {
      const mediaBtns = Array.from(
        doc.querySelectorAll(
          ".audio-btn, button[aria-label^='Play audio'], button[aria-label^='Play video'], button[data-qa='media-playback-control']"
        )
      ).filter((b) => isVisible(b) && !b.disabled);
      for (const b of mediaBtns) {
        if (hCfg && clickedAny && probeFastStatus(docs).canProceed) {
          break;
        }
        await simulateClick(b);
        await sleep(hCfg ? humanRangeMs(900, 2100) : 80);
        clickedAny = true;
      }
    }
    return clickedAny;
  }

  // Fast-forward passive video/audio cleanly under Firefox & Chrome autoplay policies by muting before play(),
  // waiting for network Range buffering if remote src is present, with direct duration + timeupdate/ended fallback.
  // Under --humanize, plays naturally at hCfg.videoRate (1.0x-1.5x) without seeking straight to duration!
  async function fastForwardPassiveMedia(docs) {
    docs = docs || getAllDocs();
    const hCfg = getHumanizeConfig();
    let count = 0;
    let hasRemoteSrc = false;
    let maxDurSec = 0;
    for (const doc of docs) {
      for (const v of Array.from(doc.querySelectorAll("video, audio"))) {
        try {
          if (isFinite(v.duration) && v.duration > 0 && !v.ended) {
            if (v.currentSrc || v.getAttribute("src") || (v.querySelector && v.querySelector("source[src]"))) {
              hasRemoteSrc = true;
            }
            if (v.duration > maxDurSec) maxDurSec = v.duration;
            v.muted = true;
            v.defaultMuted = true;
            if (hCfg) {
              v.playbackRate = hCfg.videoRate || 1.25;
            } else {
              v.currentTime = Math.max(0, v.duration - 0.35);
            }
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

    if (hCfg) {
      const rate = hCfg.videoRate || 1.25;
      const naturalMs = Math.min(115000, Math.round((maxDurSec / rate) * 1000) + 5000);
      const scale = Number.isFinite(Number(E.state.humanizeTimeScale)) ? Number(E.state.humanizeTimeScale) : 1;
      const maxWaitMs = Math.max(250, Math.round(naturalMs * scale));
      const waitStart = Date.now();
      while (Date.now() - waitStart < maxWaitMs) {
        if (E.state.humanizeDeadline > 0 && Date.now() >= E.state.humanizeDeadline) break;
        await sleep(Math.min(250, Math.max(20, Math.round(250 * scale))));
        if (probeFastStatus(docs).canProceed) return count;
        const allEnded = docs.every((doc) =>
          Array.from(doc.querySelectorAll("video, audio")).every((v) => !isFinite(v.duration) || v.duration <= 0 || v.ended)
        );
        if (allEnded) return count;
      }
      // Only fall back to synthetic ended if playback stayed stuck (e.g. headless/mock DOM without real media clock)
      for (const doc of docs) {
        for (const v of Array.from(doc.querySelectorAll("video, audio"))) {
          try {
            if (isFinite(v.duration) && v.duration > 0 && !v.ended && (v.paused || v.currentTime <= 0.05)) {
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
      if (step > 0 && getHumanizeConfig() && E.state.humanizeDeadline > 0 && Date.now() >= E.state.humanizeDeadline) {
        break;
      }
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
      if (E.isAvatarContext(st) && !E.isSummaryVisible() && !(step === 0 && st.canProceed && st.exerciseType !== "speaking_avatar")) {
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
        const didScroll = getHumanizeConfig()
          ? await scrollReadingHumanized(docs)
          : scrollContainerElements(docs, null);
        if (didScroll) {
          await sleep(180);
          st = inspectState();
        }
      }

      // Under --humanize, dwell naturally to read passive/presentation cards and pause before clicking Next
      if (getHumanizeConfig() && !clickedTarget && !isInteractiveTask && st.exerciseType !== "lesson_overview") {
        const readableText = `${st.prompt || ""} ${(st.contextText || []).join(" ")}`.trim();
        if (st.exerciseType === "passive_screen" && readableText.length > 0) {
          await humanPause("read", readableText);
        }
        if (/step passed|well done|congratulations/i.test(readableText)) {
          await humanPause("micro_break");
        }
      }

      // Priority 1: Active Next / Start next step / Continue / Back to lesson overview button
      if (!clickedTarget && st.canProceed && st.nextButtonId) {
        const btn = resolveElement(st.nextButtonId);
        if (btn) {
          await humanPause("before_next");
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
        const plan = E.analyzeStepActivities(st);
        if (plan && plan.stepAlreadyPassable && plan.summaryEl) {
          const sumDom = resolveElement(plan.summaryEl.id);
          if (sumDom) {
            await simulateClick(sumDom);
            clickedTarget = plan.summaryEl.id;
          }
        }
      }

      // Priority 5: Presentation/reading cards with audio/video buttons locking Next
      if (!clickedTarget && !st.canProceed && !isInteractiveTask) {
        const docs = getAllDocs();
        let unlockedMedia = await clickPassiveMediaControls(docs);
        const mediaSeeked = await fastForwardPassiveMedia(docs);
        if (mediaSeeked > 0) unlockedMedia = true;
        if (unlockedMedia) {
          // Catalyst presentation cards with in-memory audio clips (button.audio-btn) often unlock Next
          // 1-3 seconds after clicking the Play audio buttons rather than within 220ms.
          const waitStart = Date.now();
          while (Date.now() - waitStart < 3500) {
            await sleep(120);
            if (probeFastStatus().canProceed) break;
          }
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

  Object.assign(E, {
    executePick,
    executePair,
    executeSort,
    executeGaps,
    isInteractiveExercise,
    scrollContainerElements,
    clickPassiveMediaControls,
    fastForwardPassiveMedia,
    executeAutoNext
  });
})();
