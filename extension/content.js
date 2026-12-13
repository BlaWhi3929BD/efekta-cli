// Efekta Bridge - Content Script Entrypoint & Command Router (Turbo Engine v3.0 + Voice Engine v3.0)
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  window.__efekta_content_active_instance = true;

  const {
    getClassName,
    callVoiceBridge,
    isVisible,
    cleanText,
    waitUntilUnlocked,
    dismissOverlaysIfPresent,
    simulateClick,
    simulateDragAndDrop,
    simulateType,
    simulateKeyPress,
    getAllDocs,
    resolveElement,
    isProgressTest,
    inspectState,
    autoPeekSelectionGapOptions,
    waitForCondition,
    executePick,
    executePair,
    executeSort,
    executeGaps,
    scrollContainerElements,
    fastForwardPassiveMedia,
    executeAutoNext,
    executeSpeak,
    executeSkipDrill,
    solveSpeakingTask,
    solveMultipleChoice,
    solveSentenceHeuristic,
    solveSelectionGaps,
    solveCategorizeColumns,
    solveMatchingPairs,
    solveOrderDialogue,
    solveFillInTheBlanks,
    executeSequence,
    solveOrderSentence,
    solveCurrentExercise,
    executeDialogue,
    executeEssay,
    executeAutopilot,
    tryClickCloseLessonBtn,
    executeLesson
  } = E;
  const { elementRegistry, idToTextMap, batchElementSnapshot, batchTextSnapshot } = E.state;
  let commandQueue = Promise.resolve();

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
      E.state.lastKnownTabUrl = request._tabUrl;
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
      E.state.inBatchExecution = true;

      const results = [];
      const autoReadNotes = [];
      let stoppedAt;
      let needsAgent;
      let steps;
      let humanize;
      try {
        for (const sub of commands) {
          const subAct = String(sub.action || "").toLowerCase();
          // Clear pre-batch DOM snapshot before any navigational/multi-screen command so new screens never match stale nodes
          if (NAV_RESET_ACTIONS.has(subAct)) {
            E.state.inBatchExecution = false;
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
          if (r.humanize) humanize = r.humanize;
          results.push({ action: sub.action, target: sub.target, ...r });
          if (stoppedAt === "human_verification_required") break;
          if (!r.success && sub.stopOnError) break;
        }
      } finally {
        E.state.inBatchExecution = false;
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
        ...(humanize ? { humanize } : {}),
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
        E.state.inBatchExecution = false;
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
