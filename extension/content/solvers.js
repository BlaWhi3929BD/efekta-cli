// Efekta Bridge - Content Module: Autonomous regular-lesson exercise solvers (guarded against Progress Tests)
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
    isVisible,
    cleanText,
    probeFastStatus,
    waitUntilUnlocked,
    dismissOverlaysIfPresent,
    simulateClick,
    simulateDragAndDrop,
    simulateType,
    getAllDocs,
    findInteractiveByText,
    resolveElement,
    isProgressTest,
    inspectState,
    getVisibleDrawerOptionNodes,
    executePair,
    executeSkipDrill,
    getHumanizeConfig,
    humanPause,
    humanShuffle
  } = E;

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

    const orderedCandidates = humanShuffle(candidates);
    await humanPause(
      "pre_action",
      `${initialState.prompt || ""} ${(initialState.contextText || []).join(" ")} ${orderedCandidates.map((c) => c.text).join(" ")}`
    );

    const clicked = [];
    for (const { meta, domEl, text } of orderedCandidates) {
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
          await humanPause("after_wrong");
          break;
        }
        if (sawOutcome) {
          if (!probeFastStatus().hasCheckBtn) {
            await humanPause("between_items");
          }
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

    const getGapHost = (el) =>
      (el && el.closest && el.closest("ef-gapfill-item, ef-selection-gap")) || null;

    const isHostCorrect = (host) =>
      !!(
        host &&
        (isCorrectClass(host) ||
          (host.querySelector && host.querySelector(".correct, .is-correct")))
      );

    const isHostIncorrect = (host) =>
      !!(
        host &&
        (isIncorrectClass(host) ||
          (host.querySelector && host.querySelector(".incorrect, .is-incorrect")))
      );

    const isGapCorrect = (el, host = null) => {
      const h = host || getGapHost(el);
      if (h) {
        if (!h.isConnected) return true;
        if (isHostCorrect(h)) return true;
        if (el && el.isConnected && isCorrectClass(el)) return true;
        return false;
      }
      return (
        !el ||
        !el.isConnected ||
        !isVisible(el) ||
        isCorrectClass(el) ||
        !!(el.parentElement && isCorrectClass(el.parentElement)) ||
        !!(el.closest && el.closest(".correct, .is-correct"))
      );
    };

    const isGapIncorrect = (el, host = null) => {
      const h = host || getGapHost(el);
      return !!(
        (h && isHostIncorrect(h)) ||
        (el &&
          (isIncorrectClass(el) ||
            (el.parentElement && isIncorrectClass(el.parentElement)) ||
            (el.closest && el.closest(".incorrect, .is-incorrect"))))
      );
    };

    const isGapUnfilled = (btn) => {
      if (!btn || !btn.isConnected || !isVisible(btn)) return false;
      const t = cleanText(btn).toLowerCase();
      const cls = getClassName(btn).toLowerCase();
      return !t || /^blank(\s+\d+\s+of\s+\d+)?$/i.test(t) || /^[_.\s-]+$/.test(t) || cls.includes("empty");
    };

    const isGapSelected = (btn, host = null) => {
      const h = host || getGapHost(btn);
      return !!(
        (h && (hasClassToken(h, "selected") || hasClassToken(h, "active") || hasClassToken(h, "open"))) ||
        (btn &&
          (hasClassToken(btn, "selected") ||
            hasClassToken(btn, "active") ||
            hasClassToken(btn, "open") ||
            btn.getAttribute("aria-expanded") === "true"))
      );
    };

    const getGapButtons = () => {
      const list = [];
      for (const doc of docs) {
        list.push(
          ...Array.from(doc.querySelectorAll("button.selection-gap-button")).filter((b) => {
            if (!isVisible(b)) return false;
            return !isGapCorrect(b);
          })
        );
      }
      return list;
    };

    const getPendingUnresolvedHosts = () => {
      const list = [];
      for (const doc of docs) {
        for (const h of Array.from(doc.querySelectorAll("ef-gapfill-item, ef-selection-gap"))) {
          if (!isVisible(h) || isHostCorrect(h)) continue;
          const btn = h.querySelector && h.querySelector("button.selection-gap-button");
          if (!btn || !isVisible(btn)) list.push(h);
        }
      }
      return list;
    };

    // Wait for Catalyst's .incorrect shake/release animation on selection gaps and shared-pool drawer options to finish
    const waitSelectionGapSettle = async (maxMs = 2000, waitHost = null) => {
      const start = Date.now();
      while (Date.now() - start < maxMs) {
        let busy = false;
        for (const doc of docs) {
          const nodes = Array.from(
            doc.querySelectorAll(
              "ef-gapfill-item.incorrect, ef-gapfill-item.is-incorrect, button.selection-gap-button.incorrect, button.selection-gap-button.is-incorrect, ef-selection-gap.incorrect, ef-selection-gap.is-incorrect, .drawer-option.incorrect, .drawer-option.is-incorrect, .locked, .item-disabled"
            )
          );
          if (nodes.some(isVisible)) {
            busy = true;
            break;
          }
        }
        // If Catalyst temporarily unmounted button.selection-gap-button inside an ef-gapfill-item while animating
        // a wrong word, wait until the host either marks .correct or re-mounts its button!
        if (!busy && waitHost && waitHost.isConnected && !isHostCorrect(waitHost)) {
          const reBtn = waitHost.querySelector && waitHost.querySelector("button.selection-gap-button");
          if (!reBtn || !isVisible(reBtn)) {
            busy = true;
          }
        }
        if (!busy) break;
        await sleep(45);
      }
    };

    let activeGapBtn = null;
    let activeGapHost = null;
    const initGapSt = inspectState();
    await humanPause("pre_action", `${initGapSt.prompt || ""} ${(initGapSt.contextText || []).join(" ")}`);

    for (let guard = 0; guard < 60; guard++) {
      await waitSelectionGapSettle(2000, activeGapHost);
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) break;

      let gaps = getGapButtons();
      // If a gap host is still mid-animation (button temporarily unmounted without .correct), wait for it to settle!
      if (gaps.length === 0 && getPendingUnresolvedHosts().length > 0) {
        const animWaitStart = Date.now();
        while (Date.now() - animWaitStart < 2000 && gaps.length === 0) {
          await sleep(60);
          gaps = getGapButtons();
          if (getPendingUnresolvedHosts().length === 0) break;
        }
      }
      if (gaps.length === 0) break;

      // If all remaining gaps are filled (deferred-check mode) and Check/Submit is enabled, submit before touching gaps
      const unfilledGaps = gaps.filter(isGapUnfilled);
      if (unfilledGaps.length === 0) {
        const fastChk = probeFastStatus(docs);
        if (fastChk.checkBtnEl) {
          await simulateClick(fastChk.checkBtnEl);
          await sleep(160);
          await waitSelectionGapSettle(2000);
          activeGapBtn = null;
          activeGapHost = null;
          E.state.lastOpenedGapEl = null;
          continue;
        }
      }

      // Stay on activeGapHost / activeGapBtn until it is verified solved or deferred-placed — never jump ahead before Catalyst grades it!
      let gapBtn = null;
      if (activeGapHost && activeGapHost.isConnected && !isHostCorrect(activeGapHost)) {
        const hostBtn =
          activeGapHost.querySelector && activeGapHost.querySelector("button.selection-gap-button");
        if (hostBtn && isVisible(hostBtn) && !isGapCorrect(hostBtn, activeGapHost) && isGapUnfilled(hostBtn)) {
          gapBtn = hostBtn;
        }
      }
      if (
        !gapBtn &&
        activeGapBtn &&
        activeGapBtn.isConnected &&
        isVisible(activeGapBtn) &&
        !isGapCorrect(activeGapBtn) &&
        isGapUnfilled(activeGapBtn)
      ) {
        gapBtn = activeGapBtn;
      }
      if (!gapBtn) {
        gapBtn = unfilledGaps[0] || gaps[0];
      }

      const gapHost = getGapHost(gapBtn);
      // Key tried-word history by stable <ef-gapfill-item> host so Catalyst replacing button.selection-gap-button
      // after a wrong answer NEVER wipes out which words were already tried for this gap!
      const gapTrackKey = gapHost || gapBtn;
      if (!triedByGap.has(gapTrackKey)) triedByGap.set(gapTrackKey, new Set());
      const triedSet = triedByGap.get(gapTrackKey);

      // Open drawer specifically for gapBtn WITHOUT toggling off an already-selected <ef-gapfill-item>!
      // Catalyst auto-selects the gap host (class="selected") after a wrong word bounces back or a prior gap
      // completes; clicking an already-selected button.selection-gap-button toggles selection OFF!
      let opts = getVisibleDrawerOptionNodes(docs);
      const alreadySelected = isGapSelected(gapBtn, gapHost);
      const hasSelectedSiblingHost =
        !alreadySelected &&
        gapHost &&
        docs.some((d) =>
          Array.from(d.querySelectorAll("ef-gapfill-item.selected, ef-selection-gap.selected")).some(
            (el) => el !== gapHost && isVisible(el)
          )
        );
      if (alreadySelected && opts.length > 0) {
        E.state.lastOpenedGapEl = gapBtn;
      } else if (opts.length === 0 || hasSelectedSiblingHost || (!alreadySelected && E.state.lastOpenedGapEl !== gapBtn) || (gapHost && !alreadySelected)) {
        const prevNodes = new Set(opts);
        await simulateClick(gapBtn);
        E.state.lastOpenedGapEl = gapBtn;
        const wStart = Date.now();
        while (Date.now() - wStart < 550) {
          await sleep(35);
          opts = getVisibleDrawerOptionNodes(docs);
          if (
            opts.length > 0 &&
            (isGapSelected(gapBtn, gapHost) ||
              prevNodes.size === 0 ||
              opts.some((o) => !prevNodes.has(o)) ||
              Date.now() - wStart >= 200)
          ) {
            break;
          }
        }
        if (opts.length === 0) {
          await simulateClick(gapBtn);
          E.state.lastOpenedGapEl = gapBtn;
          const rStart = Date.now();
          while (Date.now() - rStart < 450) {
            await sleep(35);
            opts = getVisibleDrawerOptionNodes(docs);
            if (opts.length > 0) break;
          }
        }
      }

      const getUntriedEnabled = (list) =>
        list.filter((o) => {
          if (isDisabledClass(o) || isIncorrectClass(o)) return false;
          const t = cleanText(o).toLowerCase();
          return t && !triedSet.has(t);
        });

      opts = getVisibleDrawerOptionNodes(docs);
      let candidates = getUntriedEnabled(opts);

      // Shared-pool guard: if untried words exist in the drawer but are momentarily .disabled/.incorrect
      // (still releasing from another gap's rejection animation), wait up to 1400ms instead of re-picking a wrong word!
      if (
        candidates.length === 0 &&
        opts.some((o) => {
          const t = cleanText(o).toLowerCase();
          return t && !triedSet.has(t) && (isDisabledClass(o) || isIncorrectClass(o));
        })
      ) {
        const poolWaitStart = Date.now();
        while (Date.now() - poolWaitStart < 1400) {
          await sleep(50);
          opts = getVisibleDrawerOptionNodes(docs);
          candidates = getUntriedEnabled(opts);
          if (candidates.length > 0) break;
        }
      }

      // If untried words are still disabled because another non-correct gap is holding them in a shared pool,
      // clear that other filled gap (or click its selected word) so its word returns to the pool before retrying!
      if (candidates.length === 0) {
        const otherFilledGap = gaps.find((g) => g !== gapBtn && !isGapUnfilled(g));
        if (otherFilledGap) {
          await simulateClick(otherFilledGap);
          E.state.lastOpenedGapEl = otherFilledGap;
          await sleep(160);
          const deselectedOpt = getVisibleDrawerOptionNodes(docs).find((o) =>
            hasClassToken(o, "deselected") || hasClassToken(o, "selected")
          );
          if (deselectedOpt && isVisible(deselectedOpt)) {
            await simulateClick(deselectedOpt);
            await sleep(160);
          }
          activeGapBtn = gapBtn;
          activeGapHost = gapHost;
          E.state.lastOpenedGapEl = null;
          continue;
        }
      }

      const enabledOpts = opts.filter((o) => !isDisabledClass(o) && !isIncorrectClass(o));
      if (candidates.length === 0 && enabledOpts.length > 0 && triedSet.size > 0) {
        triedSet.clear();
        candidates = getUntriedEnabled(opts);
      }

      const pickPool = candidates.length > 0 ? humanShuffle(candidates) : humanShuffle(enabledOpts);
      const opt = pickPool[0] || null;
      if (!opt) break;

      const wordText = cleanText(opt);
      triedSet.add(wordText.toLowerCase());
      await simulateClick(opt);

      // Wait for Catalyst's grading outcome BEFORE ever moving to another gap!
      const cStart = Date.now();
      let gapSolved = false;
      let wasWrong = false;
      let wordPlaced = false;
      let placedAt = 0;

      while (Date.now() - cStart < 2200) {
        await sleep(35);
        const fast = probeFastStatus(docs);
        if (isGapCorrect(gapBtn, gapHost) || isCorrectClass(opt)) {
          gapSolved = true;
          break;
        }
        if (isGapIncorrect(gapBtn, gapHost) || isIncorrectClass(opt)) {
          wasWrong = true;
          break;
        }
        if (fast.canAdvance) {
          gapSolved = true;
          break;
        }
        if (gapHost && gapHost.isConnected && (!gapBtn.isConnected || !isVisible(gapBtn))) {
          // Catalyst unmounted button.selection-gap-button inside <ef-gapfill-item> while grading this choice!
          // If a brand-new unfilled button re-mounts inside the same host, the choice was rejected (wrong).
          // Otherwise keep waiting inside this loop for .correct / .incorrect / remount instead of treating
          // the temporary unmount as solved!
          const remountedBtn =
            gapHost.querySelector && gapHost.querySelector("button.selection-gap-button");
          if (remountedBtn && remountedBtn !== gapBtn && isVisible(remountedBtn) && isGapUnfilled(remountedBtn)) {
            wasWrong = true;
            break;
          }
          continue;
        }
        const curGapText = cleanText(gapBtn).toLowerCase();
        if (curGapText === wordText.toLowerCase() || !isGapUnfilled(gapBtn)) {
          if (!wordPlaced) {
            wordPlaced = true;
            placedAt = Date.now();
          }
          if (fast.hasCheckBtn && Date.now() - placedAt >= 250) {
            break;
          }
          // Give Catalyst >= 650ms after placement to flash .incorrect on delayed instant-grading gaps
          if (Date.now() - placedAt >= 650) {
            break;
          }
        } else if (wordPlaced && isGapUnfilled(gapBtn)) {
          // Word was briefly shown in gapBtn and popped back out -> rejected!
          wasWrong = true;
          break;
        }
      }

      if (gapSolved) {
        filled.push(wordText);
        activeGapBtn = null;
        activeGapHost = null;
        E.state.lastOpenedGapEl = null;
        await sleep(100);
        await humanPause("between_items");
        continue;
      }

      if (wasWrong) {
        await waitSelectionGapSettle(2000, gapHost);
        await sleep(120);
        await humanPause("after_wrong");
        // Stay on this exact gapHost/gapBtn and force fresh drawer open on next iteration
        activeGapBtn =
          (gapHost && gapHost.querySelector && gapHost.querySelector("button.selection-gap-button")) || gapBtn;
        activeGapHost = gapHost;
        E.state.lastOpenedGapEl = null;
        continue;
      }

      if (wordPlaced) {
        filled.push(wordText);
        activeGapBtn = null;
        activeGapHost = null;
        E.state.lastOpenedGapEl = null;
        await humanPause("between_items");
        continue;
      }

      // Click produced no state change (e.g. gap wasn't selected or UI was briefly locked):
      // DO NOT poison triedSet with an untested word; reset drawer tracking and retry cleanly!
      triedSet.delete(wordText.toLowerCase());
      activeGapBtn =
        (gapHost && gapHost.querySelector && gapHost.querySelector("button.selection-gap-button")) || gapBtn;
      activeGapHost = gapHost;
      E.state.lastOpenedGapEl = null;
      await sleep(140);
    }

    await waitSelectionGapSettle(1600);
    const endSt = inspectState();
    return {
      success: endSt.canProceed || (getGapButtons().length === 0 && getPendingUnresolvedHosts().length === 0),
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
    await humanPause("pre_action", (inspectState().prompt || ""));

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

      const candidateSlots = humanShuffle(slotEls.filter((s) => !triedSlots.has(s.text || s.id)));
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
        await sleep(getHumanizeConfig() ? 180 : 85);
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
          await humanPause("between_items");
          break;
        }
        if (wasWrong) {
          await sleep(260);
          await waitUntilUnlocked(2400);
          await humanPause("after_wrong");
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
    await humanPause("pre_action", (inspectState().prompt || ""));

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
        const pool = humanShuffle(candidates.length > 0 ? candidates : activeItems);

        for (const rightMeta of pool) {
          triedPairs.add(`${leftMeta.text}||${rightMeta.text}`);
          const rightEl = resolveElement(rightMeta.id);
          if (!rightEl || isCardDone(leftEl) || isCardCoolingDown(leftEl)) break;

          await simulateClick(leftEl);
          await sleep(getHumanizeConfig() ? 180 : 85);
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
            await humanPause("between_items");
            break;
          }
          if (wasWrong) {
            await sleep(260);
            await waitUntilUnlocked(2400);
            await humanPause("after_wrong");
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

      const sug = E.suggestImageWordPairs(activeCards);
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
      const pool = humanShuffle(others.length > 0 ? others : activeCards.slice(1));

      for (const secondMeta of pool) {
        triedPairs.add(`${firstMeta.text}||${secondMeta.text}`);
        triedPairs.add(`${secondMeta.text}||${firstMeta.text}`);
        const secondEl = resolveElement(secondMeta.id);
        if (!secondEl || isCardDone(firstEl) || isCardCoolingDown(firstEl)) break;

        await simulateClick(firstEl);
        await sleep(getHumanizeConfig() ? 180 : 85);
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
          await humanPause("between_items");
          break;
        }
        if (wasWrong) {
          await sleep(260);
          await waitUntilUnlocked(2400);
          await humanPause("after_wrong");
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

    const countLocked = () => getSortItems().filter((el) => !isItemUnlocked(el)).length;

    const clickCheckBtn = async () => {
      const btn = findCheckBtn();
      if (!btn || btn.disabled) return false;
      const beforeLocked = countLocked();
      await simulateClick(btn);
      const wStart = Date.now();
      while (Date.now() - wStart < 450) {
        await sleep(50);
        const curBtn = findCheckBtn();
        if (countLocked() > beforeLocked || !curBtn || curBtn.disabled) {
          break;
        }
        const stNow = inspectState();
        if (stNow.canProceed && !isCheckOrSubmitButton(stNow)) {
          return true;
        }
      }
      await sleep(160);
      await waitUntilUnlocked(1200);
      return true;
    };

    // Ensure data-efekta-id attributes are assigned before any cdkSort drag
    const initOrdSt = inspectState();
    await humanPause("pre_action", `${initOrdSt.prompt || ""} ${(initOrdSt.contextText || []).join(" ")}`);

    // Initial check: if Check is disabled before any drag, drag the last two UNLOCKED items to enable Check
    let checkedInit = await clickCheckBtn();
    if (!checkedInit) {
      inspectState();
      const initItems = getSortItems();
      const initUnlocked = [];
      for (let idx = 0; idx < initItems.length; idx++) {
        if (isItemUnlocked(initItems[idx])) initUnlocked.push(idx);
      }
      if (initUnlocked.length >= 2 && !(inspectState().canProceed && !isCheckOrSubmitButton(inspectState()))) {
        const srcIdx = initUnlocked[initUnlocked.length - 1];
        const dstIdx = initUnlocked[initUnlocked.length - 2];
        await simulateDragAndDrop(initItems[srcIdx], initItems[dstIdx]);
        await sleep(180);
        await clickCheckBtn();
      }
    }

    let moves = 0;
    let consecutiveNoMove = 0;
    const exhaustedPositions = new Set();

    for (let round = 0; round < 36; round++) {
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

      const unlockedIndices = [];
      for (let idx = 0; idx < items.length; idx++) {
        if (isItemUnlocked(items[idx])) unlockedIndices.push(idx);
      }
      if (unlockedIndices.length <= 1) {
        await clickCheckBtn();
        break;
      }

      // Select the first unlocked position that still has untried unlocked candidates below it.
      // Never fall back to endlessly swapping items[0] <-> items[1] once all candidates at posIdx were tried!
      let targetPosIdx = -1;
      let candIdx = -1;
      for (const posIdx of unlockedIndices) {
        if (exhaustedPositions.has(posIdx)) continue;
        if (!triedByPos.has(posIdx)) triedByPos.set(posIdx, new Set());
        const triedAtPos = triedByPos.get(posIdx);
        const curTopText = cleanText(items[posIdx]).toLowerCase();
        if (curTopText) triedAtPos.add(curTopText);

        for (const k of unlockedIndices) {
          if (k <= posIdx) continue;
          const kText = cleanText(items[k]).toLowerCase();
          if (kText && !triedAtPos.has(kText)) {
            targetPosIdx = posIdx;
            candIdx = k;
            break;
          }
        }
        if (candIdx !== -1) break;
        exhaustedPositions.add(posIdx);
      }
      if (targetPosIdx === -1 || candIdx === -1) break;

      const candText = cleanText(items[candIdx]).toLowerCase();
      let movedIntoTarget = false;

      // Drag candidate into targetPosIdx and VERIFY it actually landed there before marking it tried!
      for (let dragTry = 0; dragTry < 2; dragTry++) {
        inspectState();
        const curItems = getSortItems();
        let liveCandIdx = candIdx;
        if (!curItems[liveCandIdx] || cleanText(curItems[liveCandIdx]).toLowerCase() !== candText) {
          liveCandIdx = curItems.findIndex(
            (el, i) => i > targetPosIdx && isItemUnlocked(el) && cleanText(el).toLowerCase() === candText
          );
        }
        if (liveCandIdx === -1 || !curItems[targetPosIdx]) break;
        const lockedBetweenBefore = [];
        for (let m = targetPosIdx + 1; m < liveCandIdx; m++) {
          if (!isItemUnlocked(curItems[m])) {
            lockedBetweenBefore.push([m, cleanText(curItems[m]).toLowerCase()]);
          }
        }
        await simulateDragAndDrop(curItems[liveCandIdx], curItems[targetPosIdx]);
        moves++;
        await sleep(140);

        const afterItems = getSortItems();
        if (
          afterItems[targetPosIdx] &&
          cleanText(afterItems[targetPosIdx]).toLowerCase() === candText
        ) {
          // If a non-pinned drag implementation shifted a locked item in between, restore it via exact transposition
          const lockedShifted = lockedBetweenBefore.some(
            ([m, txt]) => !afterItems[m] || cleanText(afterItems[m]).toLowerCase() !== txt
          );
          if (lockedShifted && afterItems[targetPosIdx + 1] && afterItems[liveCandIdx]) {
            inspectState();
            const curItems2 = getSortItems();
            if (curItems2[targetPosIdx + 1] && curItems2[liveCandIdx]) {
              await simulateDragAndDrop(curItems2[targetPosIdx + 1], curItems2[liveCandIdx]);
              moves++;
              await sleep(120);
            }
          }
          movedIntoTarget = true;
          break;
        }
        // Drag may have been swallowed during Catalyst post-Check animation; wait and retry once
        await sleep(280);
        await waitUntilUnlocked(1200);
      }

      if (!movedIntoTarget) {
        consecutiveNoMove++;
        if (consecutiveNoMove >= 3) break;
        continue;
      }
      consecutiveNoMove = 0;

      const prevLocked = countLocked();
      await humanPause("between_items");
      const checked = await clickCheckBtn();
      if (checked) {
        if (candText) triedByPos.get(targetPosIdx).add(candText);
        if (countLocked() > prevLocked) {
          exhaustedPositions.clear();
        }
        await humanPause("after_wrong");
      }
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
    await humanPause("pre_action", (inspectState().prompt || ""));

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
          await humanPause("between_items");
          break;
        }
        await sleep(140);
        await humanPause("after_wrong");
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
        return await E.executeEssay("auto");
      case "speaking_practice":
        return await executeSkipDrill();
      case "speaking_avatar":
        return await E.executeDialogue("");
      default:
        return { success: false, error: `No autonomous solver available for exerciseType: ${st.exerciseType}` };
    }
  }

  // Step-level Activity Planner: inspects act-1..act-N in ef-activity-navigator to determine
  // how many activities are passed vs required (> 50%), and which incomplete activity to target next.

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
      const exactTarget = String(token || "").replace(/\\/g, "").trim();
      const matchBtn =
        poolButtons.find((b) => b.getAttribute("data-efekta-id") === token) ||
        (exactTarget && poolButtons.find((b) => cleanText(b) === exactTarget)) ||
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
      while (Date.now() - seqWaitStart < 3500) {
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
  // After Check, Catalyst flashes green (.correct / .is-correct) on EVERY token in its true position,
  // then permanently locks only the contiguous correct prefix and returns the mismatched suffix to the pool.
  // We observe the green/red flash via MutationObserver + fast poll, pin known green positions across rounds,
  // and fill remaining unpinned slots with untried candidates for near-O(N) convergence!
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
      const containers = Array.from(doc.querySelectorAll("ef-sequencing-tap-option-task")).filter(isVisible);
      // Prefer a visible container that currently holds pool buttons (avoids grabbing a fading-out previous question!)
      const activeContainer =
        containers.find((c) => {
          const ul = c.querySelector(".unordered-item-container, ul");
          return ul && Array.from(ul.querySelectorAll("button.item, button")).some(isVisible);
        }) ||
        containers[containers.length - 1] ||
        doc.querySelector("ef-sequencing-tap-option-task");
      if (activeContainer) {
        orderedList = activeContainer.querySelector(".ordered-item-container, ol");
        unorderedList = activeContainer.querySelector(".unordered-item-container, ul");
        break;
      }
    }
    if (!orderedList || !unorderedList) {
      return { success: false, message: "No tap-sequencing container found" };
    }

    // Preserve case in token keys so capitalized/lowercase twins ("The" vs "the", "In" vs "in") stay distinct!
    const tokenKey = (s) => String(s || "").replace(/\\/g, "").replace(/['’`"]/g, "'").trim();
    const getPoolBtns = () =>
      Array.from(unorderedList.querySelectorAll("button.item, button")).filter(isVisible);
    const getOrderedItems = () =>
      Array.from(orderedList.children || []).filter((li) => isVisible(li) && cleanText(li));
    const getUnassessedOrderedBtns = () =>
      Array.from(orderedList.querySelectorAll("button.item, button")).filter((b) => {
        if (!isVisible(b) || b.disabled) return false;
        return !isCorrectClass(b) && !(b.parentElement && isCorrectClass(b.parentElement));
      });
    const getLockedPrefixLen = () => {
      const lis = getOrderedItems();
      return lis.filter((li) => {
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

    const knownByPos = new Map(); // absPos -> normalized key confirmed green on a previous Check
    const triedByPos = new Map(); // absPos -> Set of normalized keys already known wrong at absPos
    const recentPlans = new Set();
    let rounds = 0;
    await humanPause("pre_action", getPoolBtns().map((b) => cleanText(b)).join(" "));

    const markTriedAt = (absPos, key) => {
      if (!key) return;
      if (!triedByPos.has(absPos)) triedByPos.set(absPos, new Set());
      triedByPos.get(absPos).add(key);
    };

    // Capture green (.correct/.is-correct) and red (.incorrect/.is-incorrect) tokens while all expectedTotalLen
    // items are still mounted in orderedList during Catalyst's post-Check flash (ignoring mid-removal shifts).
    const scanOrderedFeedback = (expectedTotalLen, minPos = 0) => {
      const lis = getOrderedItems();
      if (expectedTotalLen > 0 && lis.length !== expectedTotalLen) return;
      for (let idx = minPos; idx < lis.length; idx++) {
        const li = lis[idx];
        const key = tokenKey(cleanText(li));
        if (!key) continue;
        const btn = li.querySelector && li.querySelector("button.item, button");
        const markedCorrect =
          isCorrectClass(li) ||
          (btn && isCorrectClass(btn)) ||
          !!(li.querySelector && li.querySelector(".is-correct, .correct"));
        const markedIncorrect =
          isIncorrectClass(li) ||
          (btn && isIncorrectClass(btn)) ||
          !!(li.querySelector && li.querySelector(".is-incorrect, .incorrect"));
        if (markedCorrect && !markedIncorrect) {
          knownByPos.set(idx, key);
        } else if (markedIncorrect) {
          markTriedAt(idx, key);
          if (knownByPos.get(idx) === key) {
            knownByPos.delete(idx);
          }
        }
      }
    };

    const runCheckAndObserve = async (checkBtn, expectedTotalLen, prefixBefore) => {
      let obs = null;
      try {
        const MO =
          (orderedList.ownerDocument &&
            orderedList.ownerDocument.defaultView &&
            orderedList.ownerDocument.defaultView.MutationObserver) ||
          (typeof MutationObserver === "function" ? MutationObserver : null);
        if (MO) {
          obs = new MO(() => {
            try {
              scanOrderedFeedback(expectedTotalLen, prefixBefore);
            } catch (_) {}
          });
          obs.observe(orderedList, {
            attributes: true,
            attributeFilter: ["class"],
            childList: true,
            subtree: true
          });
        }
      } catch (_) {}

      try {
        await simulateClick(checkBtn);
        rounds++;
        scanOrderedFeedback(expectedTotalLen, prefixBefore);

        const wStart = Date.now();
        while (Date.now() - wStart < 4500) {
          await sleep(25);
          scanOrderedFeedback(expectedTotalLen, prefixBefore);
          if (probeFastStatus(docs).canAdvance) {
            return true;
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
        return false;
      } finally {
        if (obs) {
          try {
            obs.disconnect();
          } catch (_) {}
        }
      }
    };

    for (let guard = 0; guard < 32; guard++) {
      const st = inspectState();
      if (st.canProceed && !isCheckOrSubmitButton(st)) {
        return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
      }

      let pool = getPoolBtns();
      if (pool.length === 0) {
        const ck = findCheckBtn();
        if (ck && !ck.disabled) {
          const preLen = getLockedPrefixLen();
          const totalNow = getOrderedItems().length;
          const solvedNow = await runCheckAndObserve(ck, totalNow, preLen);
          if (solvedNow) {
            return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
          }
          pool = getPoolBtns();
        } else {
          // Wait up to 2.5s if tokens are still animating back into the pool or a new question is mounting
          const waitPoolStart = Date.now();
          while (Date.now() - waitPoolStart < 2500) {
            await sleep(50);
            if (probeFastStatus(docs).canAdvance) {
              return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
            }
            pool = getPoolBtns();
            if (pool.length > 0) break;
          }
        }
        if (pool.length === 0) break;
      }

      const prefixLen = getLockedPrefixLen();
      const totalSlots = pool.length;
      const lastAbsPos = prefixLen + totalSlots - 1;

      const remaining = pool.map((el, idx) => {
        const text = cleanText(el);
        const key = tokenKey(text);
        const isTerminalPunct = /[.?!…]+["'”’)]*$/.test(text);
        const isCapNonEnd = /^[A-Z]/.test(text) && !isTerminalPunct;
        const isFirstPerson = /^I(?:'[a-z]+)?$/.test(text);
        return { text, key, isTerminalPunct, isCapNonEnd, isFirstPerson, idx };
      });

      // Step 1: Pin every token previously confirmed green at its exact absPos
      const plan = new Array(totalSlots).fill(null);
      for (let offset = 0; offset < totalSlots; offset++) {
        const absPos = prefixLen + offset;
        if (!knownByPos.has(absPos)) continue;
        const wantKey = knownByPos.get(absPos);
        const rIdx = remaining.findIndex((t) => t.key === wantKey);
        if (rIdx !== -1) {
          plan[offset] = remaining.splice(rIdx, 1)[0];
        } else {
          knownByPos.delete(absPos);
        }
      }

      // Step 2: Fill unpinned slots with untried candidates (derangement across all unpinned slots!)
      const unpinnedOffsets = [];
      for (let offset = 0; offset < totalSlots; offset++) {
        if (!plan[offset]) unpinnedOffsets.push(offset);
      }

      for (let uIdx = 0; uIdx < unpinnedOffsets.length; uIdx++) {
        const offset = unpinnedOffsets[uIdx];
        const absPos = prefixLen + offset;
        const isLastSlot = absPos === lastAbsPos;
        if (!triedByPos.has(absPos)) triedByPos.set(absPos, new Set());
        const triedAtPos = triedByPos.get(absPos);

        if (uIdx === 0 && remaining.every((t) => triedAtPos.has(t.key))) {
          triedAtPos.clear();
        }

        const ranked = remaining.map((t, rIdx) => {
          let rank = 0;
          if (triedAtPos.has(t.key)) rank += 100;
          if (absPos === 0 && t.isCapNonEnd) rank -= t.isFirstPerson ? 10 : 20;
          if (isLastSlot) {
            if (t.isTerminalPunct) rank -= 25;
          } else if (remaining.length > 1 && t.isTerminalPunct) {
            rank += 20;
          }
          return { t, rIdx, rank };
        });
        ranked.sort((a, b) => a.rank - b.rank || a.t.idx - b.t.idx);
        const chosen = ranked[0];
        plan[offset] = remaining.splice(chosen.rIdx, 1)[0];
        if (uIdx === 0) {
          markTriedAt(absPos, chosen.t.key);
        }
      }

      // Safety valve: if an identical full sequence would repeat because of a stale pinned entry, clear knownByPos & rebuild
      const planSig = `${prefixLen}|${plan.map((t) => t.key).join("|")}`;
      if (recentPlans.has(planSig) && knownByPos.size > 0) {
        knownByPos.clear();
        recentPlans.clear();
        continue;
      }
      recentPlans.add(planSig);

      // Re-query unordered pool on each tap so Angular @for / CDK DOM replacement never skips stale nodes
      const countOrderedBtns = () => orderedList.querySelectorAll("button.item, button").length;
      for (const tok of plan) {
        if (!tok) continue;
        await waitUntilUnlocked(600);
        const curPool = getPoolBtns();
        if (curPool.length === 0) break;
        const btn =
          curPool.find((b) => cleanText(b) === tok.text) ||
          curPool.find((b) => tokenKey(cleanText(b)) === tok.key) ||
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
        await humanPause("between_tokens");
      }
      for (let extra = 0; extra < 12; extra++) {
        const leftPool = getPoolBtns();
        if (leftPool.length === 0) break;
        await waitUntilUnlocked(600);
        await simulateClick(leftPool[0]);
        await sleep(65);
        await humanPause("between_tokens");
      }

      const chkStart = Date.now();
      let checkBtn = findCheckBtn();
      while (checkBtn && checkBtn.disabled && Date.now() - chkStart < 450) {
        await sleep(35);
        checkBtn = findCheckBtn();
      }
      if (!checkBtn || checkBtn.disabled) break;

      await humanPause("before_next");
      const expectedTotalLen = prefixLen + totalSlots;
      const solvedNow = await runCheckAndObserve(checkBtn, expectedTotalLen, prefixLen);
      if (solvedNow) {
        return { success: true, message: `Auto-sequenced sentence in ${rounds} round(s)`, rounds };
      }
      await humanPause("after_wrong");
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

  Object.assign(E, {
    isCheckOrSubmitButton,
    solveMultipleChoice,
    solveSentenceHeuristic,
    solveSelectionGaps,
    solveCategorizeColumns,
    solveMatchingPairs,
    solveOrderDialogue,
    solveFillInTheBlanks,
    executeSequence,
    solveOrderSentence,
    solveCurrentExercise
  });
})();
