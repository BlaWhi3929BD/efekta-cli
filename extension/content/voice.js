// Efekta Bridge - Content Module: Speaking practice, reference/TTS voice injection & skip drill
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    getClassName,
    isCorrectClass,
    sleep,
    callVoiceBridge,
    isVisible,
    cleanText,
    probeFastStatus,
    waitUntilUnlocked,
    dismissOverlaysIfPresent,
    simulateClick,
    getAllDocs,
    resolveElement,
    getMediaStatus,
    extractSpeakingInfo,
    isProgressTest,
    inspectState,
    waitForCondition,
    executeAutoNext,
    getHumanizeConfig,
    humanPause
  } = E;
  const { elementRegistry, idToTextMap } = E.state;

  async function speakSinglePhrase(customSpec = "", options = {}) {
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
      // If Efekta already unlocked tap-to-answer mode, clicking the option may immediately unlock Next!
      const tapFast = probeFastStatus();
      if (tapFast.canAdvance || isCorrectClass(chosenOptionEl)) {
        const tapSt = inspectState();
        if (tapSt.canProceed) {
          log.push(`Tap-to-answer unlocked progression immediately via "${chosenOptionText}".`);
          return {
            success: true,
            accepted: true,
            rejected: false,
            via: "tap",
            message: `Selected "${chosenOptionText}" via tap-to-answer mode!`,
            spokenText: chosenOptionText,
            source: "tap",
            canProceed: true,
            log
          };
        }
      }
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

      // Strategy 2: Synthesize clean English speech via Go Daemon (with offline fallback tone when permitted by dialogue solver)
      if (!preparedClip && !options.forceFallbackTone) {
        log.push(`Synthesizing English TTS for: "${targetPhrase}"`);
        const ttsResp = await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { type: "SYNTH_TTS_B64", text: targetPhrase, lang: "en" },
            (r) => resolve(r || { ok: false, error: "No response from background TTS" })
          );
        });
        if (ttsResp && ttsResp.ok && ttsResp.b64) {
          const dec = await callVoiceBridge(
            { type: "prepareAudio", b64: ttsResp.b64, source: "tts" },
            5000
          );
          if (dec && dec.ok) {
            preparedClip = dec;
            log.push(`Prepared English TTS audio (${dec.durationMs}ms)`);
          } else if (!options.allowFallbackTone) {
            return {
              success: false,
              error: `Failed to decode TTS audio: ${(dec && dec.error) || "decode error"}`,
              log
            };
          } else {
            log.push(`TTS decode failed (${(dec && dec.error) || "decode error"}); falling back to offline speech-band clip`);
          }
        } else if (!options.allowFallbackTone) {
          return {
            success: false,
            error: `Failed to prepare speech audio: ${(ttsResp && ttsResp.error) || "TTS unavailable"}`,
            log
          };
        } else {
          log.push(`Daemon TTS unavailable (${(ttsResp && ttsResp.error) || "TTS unavailable"}); falling back to offline speech-band clip`);
        }
      }

      if (!preparedClip && (options.allowFallbackTone || options.forceFallbackTone)) {
        const toneDurSec = Number(options.fallbackDurationSec) || (options.forceFallbackTone ? 0.95 : 1.2);
        const tone = await callVoiceBridge({ type: "prepareTone", durationSec: toneDurSec }, 3000);
        if (!tone || !tone.ok) {
          return {
            success: false,
            error: `Failed to prepare fallback audio: ${(tone && tone.error) || "Web Audio unavailable"}`,
            log
          };
        }
        preparedClip = tone;
        log.push(`Prepared offline speech-band noise audio (${tone.durationMs}ms)`);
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

      const initialAria = (micEl.getAttribute("aria-label") || "").toLowerCase();
      const isReplayState = initialAria.includes("try again") || !!micEl.querySelector("ef-svg-replay");

      const isFastNoise = preparedClip.source === "fallback-tone";
      const clipDurMs = Math.max(isFastNoise ? 750 : 1200, Number(preparedClip.durationMs) || 2200);
      const leadMs = isFastNoise ? 140 : 220;
      const tailMs = isFastNoise ? 750 : 1300;

      // Arm one-shot microphone stream injection BEFORE clicking mic (handles replay buttons that immediately start recording!)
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
      if (isReplayState) {
        await sleep(240);
        const vCheck = await callVoiceBridge({ type: "status" });
        const curAria = (micEl.getAttribute("aria-label") || "").toLowerCase();
        const curCls = getClassName(micEl).toLowerCase();
        const startedByReplayClick =
          !!(vCheck && vCheck.session) ||
          curAria.includes("recording") ||
          curCls.includes("recording") ||
          !!micEl.querySelector(".recording, ef-svg-stop");
        if (!startedByReplayClick) {
          log.push("Replay click reset mic to ready; clicking once more to start recording...");
          const secondClick = await callVoiceBridge({ type: "click", selector: micSelector });
          if (!secondClick || !secondClick.ok) {
            await simulateClick(micEl);
          }
        }
      }
      log.push(`Started speaking (${preparedClip.source}, ${clipDurMs}ms)...`);

      // Wait while phrase plays into Efekta's audio stream
      const minPlayMs = clipDurMs + leadMs;
      const recordWaitMs = Math.min(minPlayMs + 1200, 15000);
      const recStart = Date.now();
      let stoppedAutomatically = false;
      let sawRunningCtx = false;
      let sawSuspendedCtx = false;
      while (Date.now() - recStart < recordWaitMs) {
        await sleep(150);
        const vStat = await callVoiceBridge({ type: "status" });
        if (vStat && vStat.session) {
          if (vStat.session.ctxState === "running") sawRunningCtx = true;
          else if (vStat.session.ctxState === "suspended") sawSuspendedCtx = true;
        }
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

      // Wait up to 6.5s for Efekta ASR grading to complete (or tap-mode unlock / replay state)
      const gradeStart = Date.now();
      let wasRejected = false;
      while (Date.now() - gradeStart < 6500) {
        await sleep(160);
        let isWaiting = false;
        let isCorrect = false;
        let isIncorrect = false;
        let hasReplayOrDisabledMic = false;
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
          const mBtn = doc.querySelector("button.audio-recorder-btn, [data-qa='audio-record-or-play']");
          if (!mBtn || !isVisible(mBtn) || mBtn.disabled || mBtn.getAttribute("aria-disabled") === "true") {
            hasReplayOrDisabledMic = true;
          } else if (
            mBtn.querySelector("ef-svg-replay") ||
            /try again/i.test(mBtn.getAttribute("aria-label") || "")
          ) {
            hasReplayOrDisabledMic = true;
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
              micRecorded: true,
              message: `Spoke "${targetPhrase}" (${preparedClip.source}) and passed!`,
              spokenText: targetPhrase,
              source: preparedClip.source,
              canProceed: true,
              log
            };
          }
          if (isIncorrect || hasReplayOrDisabledMic) {
            wasRejected = true;
            break;
          }
          if (Date.now() - gradeStart >= 1000) {
            break;
          }
        }
      }

      const endSt = inspectState();
      const audioContextSuspended =
        !sawRunningCtx && sawSuspendedCtx && !stoppedAutomatically && !wasRejected && !endSt.canProceed;
      if (audioContextSuspended) {
        log.push("AudioContext stayed suspended (browser Autoplay Policy requires a user click in the Efekta tab or Audio autoplay permission).");
      }
      return {
        success: true,
        accepted: !!endSt.canProceed,
        rejected: wasRejected,
        micRecorded: true,
        audioContextSuspended,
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
      await humanPause("drill_between");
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

  async function executeSkipDrill() {
    if (isProgressTest()) {
      return {
        success: false,
        error: "Progress Test detected: skipping speaking tasks is disabled on formal assessments."
      };
    }
    let skipped = 0;
    const t0 = Date.now();
    const maxSkipMs = getHumanizeConfig() ? 45000 : 15000;
    for (let guard = 0; guard < 20 && Date.now() - t0 < maxSkipMs; guard++) {
      await dismissOverlaysIfPresent();
      await waitUntilUnlocked(1000);
      const st = inspectState();
      if (st.exerciseType !== "speaking_practice") break;
      const skipBtnMeta = st.elements.find((e) => e.type === "skip_btn" && !e.disabled);
      if (!skipBtnMeta) break;
      const skipEl = resolveElement(skipBtnMeta.id);
      if (!skipEl) break;
      if (skipped > 0) {
        await humanPause("drill_between");
      } else {
        await humanPause("pre_action", st.prompt || "");
      }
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

  Object.assign(E, {
    speakSinglePhrase,
    executeSpeak,
    executeSkipDrill,
    solveSpeakingTask
  });
})();
