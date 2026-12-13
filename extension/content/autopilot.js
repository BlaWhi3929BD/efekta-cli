// Efekta Bridge - Content Module: Full autonomous lesson progression (autopilot)
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    sleep,
    simulateClick,
    getAllDocs,
    resolveElement,
    inspectState,
    isInteractiveExercise,
    executeAutoNext,
    executeSpeak,
    executeSkipDrill,
    isCheckOrSubmitButton,
    solveMultipleChoice,
    solveSelectionGaps,
    solveCategorizeColumns,
    solveMatchingPairs,
    solveOrderDialogue,
    solveFillInTheBlanks,
    executeSequence,
    solveOrderSentence,
    analyzeStepActivities,
    isAvatarContext,
    findSkipButtonEl,
    executeDialogue,
    executeEssay,
    parseHumanizeSpec,
    humanPause
  } = E;

  async function executeAutopilot(spec = "") {
    const tokens = String(spec || "").split(/\s+/).filter(Boolean);
    const speakDrills = tokens.some((t) => /^speak$/i.test(t));
    const maxSteps = Number(tokens.find((t) => /^\d+$/.test(t))) || 40;
    const humanizeCfg = parseHumanizeSpec(spec);
    const steps = [];
    const notes = [];
    const jumpedToActivities = new Set();
    let lastStepPassedCount = 0;
    let lastStepTotal = 0;
    let lastSig = "";
    let same = 0;
    let emptyWaits = 0;
    const t0 = Date.now();
    const timeBudgetMs = humanizeCfg ? humanizeCfg.chunkBudgetMs : 150000;

    const finish = (extra) => ({
      success: true,
      steps,
      autoReadNotes: notes,
      ...(humanizeCfg ? { humanize: humanizeCfg.level } : {}),
      ...extra
    });

    const prevHumanize = E.state.humanize;
    const prevDeadline = E.state.humanizeDeadline;
    if (humanizeCfg) {
      E.state.humanize = humanizeCfg;
      E.state.humanizeDeadline = t0 + timeBudgetMs;
      E.state.humanizeStats = {
        level: humanizeCfg.level,
        pauses: 0,
        totalPauseMs: 0,
        smoothScrolls: 0,
        typedChars: 0,
        typosFixed: 0,
        shuffles: 0,
        bezierDrags: 0,
        humanClicks: 0
      };
    }

    try {
      for (let i = 0; i < maxSteps && Date.now() - t0 < timeBudgetMs; i++) {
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
          await humanPause("step_skip");
          await simulateClick(sumEl);
          await sleep(350);
          steps.push(`step-planner: step already passable (${stepPlan.passedCount}/${stepPlan.total}), skipping directly to ${stepPlan.summaryEl.id}`);
          continue;
        }
      }

      if (isAvatarContext(st)) {
        // Under --humanize, if >55% of chunk budget is already spent and we made progress, yield cleanly so the next
        // chunk gets a full fresh budget for the entire multi-turn avatar dialogue!
        if (humanizeCfg && steps.length > 0 && Date.now() - t0 > timeBudgetMs * 0.55) {
          return finish({
            needsAgent: false,
            message: "Autopilot chunk budget reached before avatar dialogue - continuing next chunk."
          });
        }
        const remainingDialogueMs = humanizeCfg
          ? Math.max(45000, timeBudgetMs + 65000 - (Date.now() - t0))
          : Math.max(20000, 260000 - (Date.now() - t0));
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
        // Under --humanize, typing a 150+ word essay char-by-char can take 1-2 minutes; if >50% of this chunk's
        // budget is already spent and we made progress, hand off cleanly to a fresh chunk so we never hit timeout!
        if (humanizeCfg && steps.length > 0 && Date.now() - t0 > timeBudgetMs * 0.5) {
          return finish({
            needsAgent: false,
            message: "Autopilot chunk budget reached before writing essay - continuing next chunk."
          });
        }
        const r = await executeEssay("auto");
        steps.push(`essay: ${r.message || r.error || "failed"}`);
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
        const lRes = await E.executeLesson("next");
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
          const lRes = await E.executeLesson("next");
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
    } finally {
      E.state.humanize = prevHumanize;
      E.state.humanizeDeadline = prevDeadline;
    }
  }

  // Turbo Action 12: Autonomous Lesson Selector & Navigator ("lesson")
  // Syntax:
  // - "list" / "ls": Return structured unit & lesson summary with status (available, completed, locked)
  // - "next" / "" / "auto": Automatically find first incomplete available lesson and start it
  // - "resume": Continue currently active/in-progress lesson
  // - "close" / "exit": Close active lesson and return to self-study overview
  // - Spec: "U1L2", "1.2", "L2", "2", "final test", or search keyword ("Ordering a meal", "reservation")

  Object.assign(E, {
    executeAutopilot
  });
})();
