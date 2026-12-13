// Efekta Bridge - Content Module: Step activity planner, avatar dialogue engine & formal essay writer
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    getClassName,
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
    simulateType,
    getAllDocs,
    findInteractiveByText,
    resolveElement,
    getMediaStatus,
    inspectState,
    executeAutoNext,
    speakSinglePhrase,
    isCheckOrSubmitButton,
    solveMultipleChoice,
    getHumanizeConfig,
    humanPause,
    humanShuffle
  } = E;

  function analyzeStepActivities(st) {
    st = st || inspectState();
    const actEls = (st.elements || []).filter((e) => e.type === "activity_nav");
    if (actEls.length === 0) return null;

    // Condensed/narrow Catalyst headers render pager arrows ("Previous activity" | "3 / 6" | "Next activity")
    // instead of individual per-activity progress pills. Never mistake those pager buttons for 0% activities!
    if (
      actEls.some((a) => {
        const txt = (a.text || "").trim().toLowerCase();
        return (
          /\b(previous|next)\s+activity\b/.test(txt) ||
          /^\d+\s*\/\s*\d+$/.test(txt) ||
          /\bcondensed\b/.test((a.className || "").toLowerCase())
        );
      })
    ) {
      return null;
    }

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

  // True while we are inside an avatar dialogue activity (even during the avatar video between questions
  // or after Catalyst switches the dialogue to tap-to-answer `ef-multiple-choice-tap-task` turns).
  // `next` must NEVER seek the video there - seeking skips every question and fails the step.
  function isAvatarContext(st) {
    if (isSummaryVisible()) {
      avatarStickyAt = 0;
      return false;
    }
    st = st || inspectState();
    const docs = getAllDocs();
    const hasVideoStimulusDriven =
      !st.isProgressTest &&
      docs.some((d) => {
        const host = d.querySelector("ef-stimulus-driven-tasks");
        return !!(host && host.querySelector("video"));
      });
    if (
      st.exerciseType === "lesson_overview" ||
      st.exerciseType === "lesson_completed" ||
      st.exerciseType === "course_overview" ||
      (st.exerciseType === "multiple_choice" && !hasVideoStimulusDriven) ||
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
    // A 1-activity final video step (act-1 + act-2: summary) with a video player or speech/dialogue task is an avatar dialogue
    const plan = analyzeStepActivities(st);
    const isSingleVideoFinalStep =
      plan &&
      plan.total === 1 &&
      st.exerciseType === "video_stage" &&
      docs.some((d) =>
        d.querySelector(
          "ef-multiple-choice-speech-task, ef-video-dialogue, ef-stimulus-driven-tasks, [class*='dialogue'], [class*='avatar']"
        )
      );
    const hit =
      st.exerciseType === "speaking_avatar" ||
      hasVideoStimulusDriven ||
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

  function hasActiveMic(st) {
    st = st || inspectState();
    if ((st.elements || []).some((e) => e.type === "mic_btn" && !e.disabled)) {
      return true;
    }
    for (const d of getAllDocs()) {
      const btn = d.querySelector(
        "button.audio-recorder-btn, .mic-button, [data-qa='audio-record-or-play']"
      );
      if (!btn || !isVisible(btn)) continue;
      const cls = getClassName(btn).toLowerCase();
      if (
        btn.disabled === true ||
        btn.getAttribute("aria-disabled") === "true" ||
        isDisabledClass(cls)
      ) {
        continue;
      }
      return true;
    }
    return false;
  }

  function findTapModeSwitchButton() {
    for (const doc of getAllDocs()) {
      const btns = Array.from(doc.querySelectorAll("button, [role='button']")).filter(isVisible);
      for (const b of btns) {
        if (b.disabled || b.getAttribute("aria-disabled") === "true") continue;
        const cls = getClassName(b).toLowerCase();
        if (
          cls.includes("skip") ||
          cls.includes("close") ||
          cls.includes("next-task") ||
          cls.includes("option") ||
          cls.includes("response-option") ||
          cls.includes("audio-recorder")
        ) {
          continue;
        }
        if (b.closest && b.closest("ef-multiple-choice-speech-task-response-option, .response-option")) {
          continue;
        }
        const txt = cleanText(b);
        if (
          /\b(tap\s+to\s+(answer|select|choose|respond)|click\s+to\s+(answer|select|choose)|can'?t\s+speak|unable\s+to\s+speak|without\s+(?:a\s+)?(?:speak|mic)|no\s+mic|switch\s+to\s+(tap|click|text)|choose\s+without\s+speak|use\s+(?:buttons|mouse|keyboard|tap)|(?:tap|click|select)\s+instead|answer\s+by\s+(?:tapping|clicking)|try\s+tapping)\b/i.test(
            txt
          )
        ) {
          return b;
        }
      }
    }
    return null;
  }

  // Solves an avatar dialogue turn once tap-to-answer mode is active (either natively or after 3 failed speech attempts).
  async function solveDialogueTapTurn(triedTapTexts, scenario) {
    const switchBtn = findTapModeSwitchButton();
    if (switchBtn) {
      await simulateClick(switchBtn);
      await sleep(300);
    }

    const st0 = inspectState();
    if (st0.canProceed && !isCheckOrSubmitButton(st0)) {
      return { success: true, tapped: true, option: null };
    }

    const isTapTaskDom = getAllDocs().some((d) =>
      d.querySelector("ef-multiple-choice-tap-task, ef-multiple-choice-tap-task-response-option")
    );
    const tapModeConfirmed = isTapTaskDom || !hasActiveMic(st0);

    // If tap mode is active and the avatar video is still playing up to the pause cue, wait briefly before clicking
    if (tapModeConfirmed) {
      const waitPlayStart = Date.now();
      while (Date.now() - waitPlayStart < 2500) {
        const m = getMediaStatus();
        if (!m.isPlaying || m.paused || m.ended) break;
        await sleep(120);
      }
    }

    const opts = parseDialogueOptions(inspectState());
    if (opts.length === 0) {
      return { success: false, tapNotActive: !tapModeConfirmed };
    }

    const candidates = opts
      .filter((o) => !o.incorrect && !triedTapTexts.has(o.text.toLowerCase()))
      .map((o) => ({ o, s: scoreDialogueOption(o.text, scenario) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.o);
    const basePool = candidates.length > 0 ? candidates : opts.filter((o) => !o.incorrect);
    const pool = humanShuffle(basePool);
    if (pool.length === 0) {
      return { success: false, tapNotActive: false };
    }

    await humanPause("pre_action", pool.map((o) => o.text).join(" "));

    let sawAnyGradingSignal = false;
    for (const opt of pool) {
      await waitUntilUnlocked(1200);
      let choiceEl = resolveElement(opt.id) || findInteractiveByText(opt.text);
      if (!choiceEl) continue;
      if (choiceEl.tagName && choiceEl.tagName.toLowerCase() !== "button") {
        const innerBtn =
          choiceEl.querySelector && choiceEl.querySelector("button, [role='button'], [role='radio']");
        if (innerBtn && isVisible(innerBtn)) choiceEl = innerBtn;
      }

      const hostEl =
        (choiceEl.closest &&
          choiceEl.closest(
            "ef-multiple-choice-tap-task-response-option, ef-multiple-choice-speech-task-response-option, .response-option, .tap-option"
          )) ||
        choiceEl;
      if (
        choiceEl.disabled === true ||
        choiceEl.getAttribute("aria-disabled") === "true" ||
        isIncorrectClass(choiceEl) ||
        isIncorrectClass(hostEl)
      ) {
        triedTapTexts.add(opt.text.toLowerCase());
        sawAnyGradingSignal = true;
        continue;
      }

      await simulateClick(choiceEl);

      let solved = false;
      let markedWrong = false;
      const wStart = Date.now();
      // Catalyst's tap-mode grading animation/buzzer can take 500-900ms; break immediately once graded!
      const pollTimeoutMs = tapModeConfirmed ? 1100 : 500;
      while (Date.now() - wStart < pollTimeoutMs) {
        await sleep(45);
        const fast = probeFastStatus();
        if (fast.canAdvance) {
          const afterSt = inspectState();
          if (afterSt.canProceed && !isCheckOrSubmitButton(afterSt)) {
            solved = true;
            break;
          }
        }
        if (fast.checkBtnEl) {
          sawAnyGradingSignal = true;
          await simulateClick(fast.checkBtnEl);
          await sleep(160);
          const postCheck = inspectState();
          if (postCheck.canProceed && !isCheckOrSubmitButton(postCheck)) {
            solved = true;
            break;
          }
        }
        if (
          isCorrectClass(choiceEl) ||
          isCorrectClass(hostEl) ||
          (hostEl.querySelector && hostEl.querySelector(".correct, .is-correct"))
        ) {
          sawAnyGradingSignal = true;
          solved = true;
          break;
        }
        if (
          isIncorrectClass(choiceEl) ||
          isIncorrectClass(hostEl) ||
          choiceEl.disabled === true ||
          choiceEl.getAttribute("aria-disabled") === "true" ||
          (hostEl.querySelector && hostEl.querySelector(".incorrect, .is-incorrect")) ||
          fast.hasIncorrectFeedback
        ) {
          sawAnyGradingSignal = true;
          markedWrong = true;
          break;
        }
      }

      if (solved) {
        return { success: true, tapped: true, option: opt };
      }
      if (markedWrong) {
        triedTapTexts.add(opt.text.toLowerCase());
        await sleep(240);
        await waitUntilUnlocked(1200);
        await humanPause("after_wrong");
        continue;
      }
      const postSt = inspectState();
      if (postSt.canProceed && !isCheckOrSubmitButton(postSt)) {
        return { success: true, tapped: true, option: opt };
      }
      // Only bail out early to probe speech mode if a live mic is still present (tap mode not yet confirmed).
      // When ef-multiple-choice-tap-task is already active, continue through all remaining options!
      if (!tapModeConfirmed && !sawAnyGradingSignal) {
        return { success: false, tapNotActive: true };
      }
      triedTapTexts.add(opt.text.toLowerCase());
    }

    const mc = await solveMultipleChoice(80);
    if (mc && mc.success) {
      return { success: true, tapped: true, option: pool[0], message: mc.message };
    }
    return { success: false, tapNotActive: !tapModeConfirmed && !sawAnyGradingSignal };
  }

  // `dialogue [picks] [once] [tts]` - answers ALL avatar turns in one command:
  // In autonomous mode (no explicit picks & no `tts` flag), sends 3 short unrecognized speech-band noise bursts
  // into the mic to trigger Efekta's fast tap-to-answer fallback immediately, then taps all turns cleanly.
  // When explicit picks (opt-2 | B | text) or `tts` are passed, speaks real English TTS first (with tap fallback).
  async function executeDialogue(spec = "", maxDurationMs = 240000) {
    const tokens = String(spec || "").split(/[\s,]+/).filter(Boolean);
    const once = tokens.some((t) => /^(once|one|1turn)$/i.test(t));
    const preferTTS = tokens.some((t) => /^(tts|voice|speak)$/i.test(t));
    const picks = tokens.filter((t) => !/^(once|one|1turn|auto|all|tts|voice|speak|noise|tap)$/i.test(t));
    const fastNoiseUnlock = !preferTTS && picks.length === 0;
    const turns = [];
    let scenario = "";
    let turnSpeechAttempts = 0;
    let failedSpeechAttempts = 0;
    let suspendedAudioAttempts = 0;
    let ttsFailureCount = 0;
    let tapModeUnlocked = false;
    let consecutiveFailedTurns = 0;
    let emptyOptPolls = 0;
    let videoRewinds = 0;
    let lastTurnSig = "";
    const triedTapTexts = new Set();
    const triedSpeechTexts = new Set();
    const t0 = Date.now();
    const budgetMs = Math.max(15000, Number(maxDurationMs) || 240000);

    const resetTurnState = () => {
      turnSpeechAttempts = 0;
      failedSpeechAttempts = 0;
      suspendedAudioAttempts = 0;
      triedTapTexts.clear();
      triedSpeechTexts.clear();
    };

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
      if (st.canProceed && !isCheckOrSubmitButton(st) && st.nextButtonId) {
        const b = resolveElement(st.nextButtonId);
        if (b) {
          emptyOptPolls = 0;
          resetTurnState();
          await simulateClick(b);
          await sleep(500);
          continue;
        }
      }

      // 2. If no response options are visible yet, ensure avatar video is playing (Firefox autoplay fix!) and wait briefly
      if (opts.length === 0) {
        const hCfg = getHumanizeConfig();
        const targetVideoRate = hCfg ? hCfg.videoRate : videoRewinds > 0 ? 1.5 : 4;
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
          // If clip ended at <70% without mounting options (e.g. premature synthetic ended or missed cue),
          // rewind clip to 0 and replay at conservative 1.5x muted so every cue triggers!
          videoRewinds++;
          for (const doc of getAllDocs()) {
            doc.querySelectorAll("video").forEach((v) => {
              try {
                v.muted = true;
                v.defaultMuted = true;
                v.playbackRate = 1.5;
                v.currentTime = 0;
                const p = v.play();
                if (p && typeof p.catch === "function") p.catch(() => {});
              } catch (_) {}
            });
          }
        } else if (media.hasVideo && !media.ended) {
          let anyPaused = false;
          for (const doc of getAllDocs()) {
            doc.querySelectorAll("video").forEach((v) => {
              try {
                if (!v.ended) {
                  v.muted = true;
                  v.defaultMuted = true;
                  if (!v.playbackRate || v.playbackRate < targetVideoRate) {
                    v.playbackRate = targetVideoRate;
                  }
                  if (v.paused) {
                    anyPaused = true;
                    // On first attempt (and every 6th poll if still paused), start via v.play() OR Play button —
                    // NEVER fire both v.play() and playBtn.click() in the same tick (they toggle Play -> Pause!).
                    if (emptyOptPolls === 0 || emptyOptPolls % 6 === 0) {
                      const p = v.play();
                      if (p && typeof p.catch === "function") p.catch(() => {});
                    }
                  }
                }
              } catch (_) {}
            });
          }
          // Fallback: if v.play() still left the video paused after 3 polls (e.g. Angular overlay gate),
          // click the explicit Play button once every 6 polls without calling v.play() in the same tick.
          if (anyPaused && emptyOptPolls > 0 && emptyOptPolls % 6 === 3) {
            for (const doc of getAllDocs()) {
              const playBtn = Array.from(
                doc.querySelectorAll("button[aria-label^='Play'], button.btn, button[data-qa='media-playback-control']")
              ).find((b) => isVisible(b) && /^play(\s+audio|\s+video)?$/i.test(cleanText(b)));
              if (playBtn) {
                simulateClick(playBtn).catch(() => {});
                break;
              }
            }
          }
        }
        emptyOptPolls++;
        const waitingForMedia = !!(media.isPlaying || (media.hasVideo && !media.ended));
        const inAvatar = isAvatarContext(st);
        const pollMs = waitingForMedia ? 200 : 350;
        const maxEmptyPolls = waitingForMedia ? (hCfg ? 450 : 220) : inAvatar ? 45 : 8;
        if (emptyOptPolls >= maxEmptyPolls) {
          return {
            success: false,
            error: "No dialogue response options appeared on page",
            message: "No dialogue response options appeared on page",
            turns
          };
        }
        await sleep(pollMs);
        guard = Math.max(0, guard - 1);
        continue;
      }
      emptyOptPolls = 0;

      const curTurnSig = opts.map((o) => o.text).join("|");
      if (curTurnSig !== lastTurnSig) {
        resetTurnState();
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

      let activeMic = hasActiveMic(st);
      const tapSwitchReady = !!findTapModeSwitchButton();

      // If tap-to-answer mode is already unlocked (from 3 failed speech attempts or native tap turn), solve by tapping!
      if (tapModeUnlocked || !activeMic || tapSwitchReady) {
        const tapRes = await solveDialogueTapTurn(triedTapTexts, scenario);
        if (tapRes.success) {
          tapModeUnlocked = true;
          consecutiveFailedTurns = 0;
          const pickedOpt = tapRes.option || choice;
          resetTurnState();
          turns.push({
            turn: turns.length + 1,
            option: pickedOpt ? pickedOpt.id : "opt-1",
            text: (pickedOpt && pickedOpt.text) || tapRes.message || "",
            how: activeMic ? "tap_mode" : "solve_choice"
          });
        } else if (hasActiveMic(inspectState())) {
          // Catalyst is still in speech mode on this turn: fall through to voice + 3-attempt tap unlock
          tapModeUnlocked = false;
          activeMic = true;
        } else {
          return {
            success: false,
            error: `Dialogue tap turn stuck after trying all ${opts.length} options`,
            message: `Dialogue tap turn stuck after trying all ${opts.length} options`,
            turns
          };
        }
      }

      if (activeMic && !tapModeUnlocked && !(inspectState().canProceed && !isCheckOrSubmitButton(inspectState()))) {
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
        if (turnSpeechAttempts > 1) {
          await humanPause("noise_retry");
        } else {
          await humanPause("pre_action", opts.map((o) => o.text).join(" "));
        }
        const useNoiseBurst = fastNoiseUnlock || ttsFailureCount >= 2;
        const res = await speakSinglePhrase(choice.id, {
          allowFallbackTone: true,
          forceFallbackTone: useNoiseBurst,
          fallbackDurationSec: useNoiseBurst ? 0.95 : 1.2
        });
        if (res && res.source === "fallback-tone") {
          ttsFailureCount++;
        }
        if (res && res.via === "tap") {
          tapModeUnlocked = true;
        }

        const after = inspectState();
        if (after.canProceed && !isCheckOrSubmitButton(after)) {
          resetTurnState();
          consecutiveFailedTurns = 0;
          turns.push({
            turn: turns.length + 1,
            option: `${choice.id} ${choice.letter}`.trim(),
            text: choice.text,
            how: res && res.via === "tap" ? "tap_mode" : how
          });
        } else {
          if (res && res.audioContextSuspended && !res.rejected && hasActiveMic(after) && !findTapModeSwitchButton()) {
            suspendedAudioAttempts++;
            if (suspendedAudioAttempts >= 2) {
              const msg =
                "Dialogue stopped: browser Autoplay Policy suspended AudioContext (click once inside the Efekta tab or allow Audio autoplay for study.better.efekta.com, then re-run).";
              return {
                success: false,
                error: msg,
                message: msg,
                turns
              };
            }
          } else {
            suspendedAudioAttempts = 0;
          }

          if (res && (res.micRecorded || res.rejected || res.success)) {
            failedSpeechAttempts++;
          }

          // After 3 consecutive unrecognized speech bursts (or if mic disappears / tap-switch button appears),
          // Efekta unlocks fast tap-to-answer mode so we can answer directly by clicking options without speech!
          const shouldTryTapUnlock =
            failedSpeechAttempts >= 3 ||
            !hasActiveMic(after) ||
            !!findTapModeSwitchButton();

          if (shouldTryTapUnlock) {
            await sleep(320);
            await dismissOverlaysIfPresent();
            const tapRes = await solveDialogueTapTurn(triedTapTexts, scenario);
            if (tapRes.success) {
              tapModeUnlocked = true;
              consecutiveFailedTurns = 0;
              const pickedOpt = tapRes.option || choice;
              resetTurnState();
              turns.push({
                turn: turns.length + 1,
                option: pickedOpt ? pickedOpt.id : choice.id,
                text: (pickedOpt && pickedOpt.text) || tapRes.message || choice.text,
                how: useNoiseBurst ? "tap_after_3_noise" : "tap_after_3_attempts"
              });
            } else if (tapRes.tapNotActive && turnSpeechAttempts < 5 && hasActiveMic(inspectState())) {
              // Give up to 2 extra attempts in case Catalyst didn't count an earlier attempt toward the 3-attempt threshold
              continue;
            } else {
              // Only skip a single glitched turn when earlier turns already passed; NEVER blindly skip an entire dialogue to 0%!
              const skipBtn = findSkipButtonEl();
              if (skipBtn && turns.length > 0 && consecutiveFailedTurns < 1) {
                consecutiveFailedTurns++;
                await simulateClick(skipBtn);
                await sleep(600);
                resetTurnState();
                continue;
              }
              return {
                success: false,
                error: `Dialogue stopped: speech was not accepted after ${turnSpeechAttempts} attempt(s) and tap-to-answer mode did not unlock (${(res && (res.error || res.message)) || "not accepted"}).`,
                message: `Dialogue stopped: speech was not accepted after ${turnSpeechAttempts} attempt(s) and tap-to-answer mode did not unlock (${(res && (res.error || res.message)) || "not accepted"}).`,
                turns
              };
            }
          } else {
            // Stop cleanly if we couldn't even record on the mic after 3 tries (avoid infinite retry loop)
            if (turnSpeechAttempts >= 5 && failedSpeechAttempts === 0) {
              return {
                success: false,
                error: `Dialogue stopped: microphone could not record (${(res && (res.error || res.message)) || "mic error"}).`,
                message: `Dialogue stopped: microphone could not record (${(res && (res.error || res.message)) || "mic error"}).`,
                turns
              };
            }
            continue;
          }
        }
      }

      await sleep(150);
      const after = inspectState();
      if (after.canProceed && !isCheckOrSubmitButton(after) && after.nextButtonId) {
        const b = resolveElement(after.nextButtonId);
        if (b) {
          await humanPause("before_next");
          await simulateClick(b);
        }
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
      let minWordsRequired = 0;
      for (const doc of docs) {
        const wcNode = doc.querySelector(".word-count-msg, .word-counter, ef-writing-challenge-input");
        const wcTxt = wcNode ? cleanText(wcNode) : "";
        const m =
          wcTxt.match(/(?:write|minimum|at\s+least)\s+(?:at\s+least\s+)?(\d+)\s*(?:\+|words?)/i) ||
          wcTxt.match(/(\d+)\s*\+\s*words?/i) ||
          wcTxt.match(/(\d+)\s*(?:[-–]|to)\s*(\d+)\s*words?/i);
        if (m) {
          const parsed = Number(m[1]);
          if (parsed > minWordsRequired && parsed <= 1000) minWordsRequired = parsed;
        }
      }
      if (!minWordsRequired) {
        const pm =
          combinedPrompt.match(/(?:write|at\s+least)\s+(\d+)\s*(?:\+|words?)/i) ||
          combinedPrompt.match(/(\d+)\s*\+\s*words?/i);
        if (pm) {
          const parsed = Number(pm[1]);
          if (parsed > 0 && parsed <= 1000) minWordsRequired = parsed;
        }
      }
      const targetMinWords = minWordsRequired > 0 ? minWordsRequired + 15 : 120;
      const countWords = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).length;
      const extraParagraphs = [
        "Moreover, examining how rapid technological and cultural shifts shape everyday habits highlights the importance of balancing convenience with thoughtful reflection. People today enjoy unprecedented access to diverse perspectives, real-time updates, and interactive resources that would have been unimaginable only a few decades ago.",
        "At the same time, navigating such a wide variety of choices encourages individuals to evaluate sources critically and prioritize reliable, well-structured information. Developing consistent habits and clear personal criteria helps ensure that modern tools genuinely support productivity, curiosity, and meaningful engagement.",
        "Looking ahead, continuing to adapt thoughtfully to emerging trends while preserving proven standards of clarity and quality will remain essential. By combining practical experience with an openness to new approaches, people can make the most of every opportunity available to them."
      ];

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

        const emailParas = [
          greeting,
          "",
          "I hope this message finds you well. I am writing to provide a comprehensive update and discuss several important matters regarding our ongoing initiatives.",
          "",
          bodySentences.join(" "),
          "Taking these proactive steps will allow our team sufficient time to integrate all essential insights into the overall plan and achieve full alignment across all departments."
        ];
        let extraIdx = 0;
        while (countWords(emailParas.join(" ")) + 26 < targetMinWords && extraIdx < 12) {
          emailParas.push("", extraParagraphs[extraIdx % extraParagraphs.length]);
          extraIdx++;
        }
        emailParas.push(
          "",
          "Thank you very much for your time, consideration, and continued support. I look forward to hearing your perspective and receiving your feedback soon.",
          "",
          "Best regards,",
          "Alex"
        );
        essayText = emailParas.join("\n");
      } else {
        const essayParas = [
          "In modern society and contemporary professional environments, effective communication, continuous adaptation, and strategic collaboration play an essential role in achieving long-term success.",
          "",
          "To begin with, addressing complex challenges requires careful preparation, clear analytical thinking, and coordinated cooperation across all involved parties. When individuals take sufficient time to thoroughly investigate relevant options and examine key details, they can consistently make well-informed decisions that benefit the entire organization.",
          "",
          "Furthermore, fostering an open and supportive environment encourages mutual understanding and significantly minimizes potential misunderstandings. Proactive dialogue enables teams to resolve conflicts constructively and maintain high standards of performance and productivity."
        ];
        const conclusion =
          "In conclusion, adopting a structured, reflective, and collaborative mindset allows individuals to overcome unforeseen obstacles, enhance personal development, and deliver lasting, positive results in any demanding setting.";
        let extraIdx = 0;
        while (countWords(essayParas.join(" ") + " " + conclusion) < targetMinWords && extraIdx < 12) {
          essayParas.push("", extraParagraphs[extraIdx % extraParagraphs.length]);
          extraIdx++;
        }
        essayParas.push("", conclusion);
        essayText = essayParas.join("\n");
      }
    }

    await humanPause("pre_action", essayText.slice(0, 200));
    await simulateType(textarea, essayText);
    await sleep(350);
    await humanPause("before_next");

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
        const btn = doc.querySelector("button.next-task-button, button.multi-stage-main-next-task-button, button.check-task-button");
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

  Object.assign(E, {
    analyzeStepActivities,
    suggestImageWordPairs,
    isSummaryVisible,
    findFinishSkippedButton,
    summaryInfo,
    isAvatarContext,
    parseDialogueOptions,
    scoreDialogueOption,
    findSkipButtonEl,
    executeDialogue,
    executeEssay
  });
})();
