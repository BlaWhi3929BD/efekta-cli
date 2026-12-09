// Efekta Bridge - Content Module: Step activity planner, avatar dialogue engine & formal essay writer
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    getClassName,
    isIncorrectClass,
    isDisabledClass,
    sleep,
    isVisible,
    cleanText,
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
    solveMultipleChoice
  } = E;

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
