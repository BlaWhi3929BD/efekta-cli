// Efekta Bridge - Content Module: Page state inspector, Progress Test guard, gap peeking & wait conditions
(function () {
  if (window.__efekta_content_active_instance) return;
  const E = window.__efekta;
  if (!E) return;
  const {
    sanitizeUrl,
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
    simulateClick,
    getAllDocs
  } = E;
  const { elementRegistry, idToTextMap } = E.state;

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
    if (E.state.lastKnownTabUrl) {
      try {
        const parsedTab = new URL(E.state.lastKnownTabUrl);
        if (testPathRe.test(parsedTab.pathname || "")) {
          return true;
        }
      } catch (_) {
        if (testPathRe.test(E.state.lastKnownTabUrl)) return true;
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
      const sug = E.suggestImageWordPairs(dragEls);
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
      E.state.lastOpenedGapEl = gapBtn;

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
          E.state.lastOpenedGapEl = null;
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

  Object.assign(E, {
    getMediaStatus,
    extractSpeakingInfo,
    isProgressTest,
    inspectState,
    getVisibleDrawerOptionNodes,
    autoPeekSelectionGapOptions,
    waitForCondition
  });
})();
