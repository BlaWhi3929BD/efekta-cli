#!/usr/bin/env node
"use strict";

// Reproducible zero-dep payload/token benchmark running the real extension/content/inspector.js
// against 3 neutral synthetic Efekta lesson DOM fixtures (Full vs Compact -c).

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_DIR = path.join(ROOT_DIR, "extension");
const INSPECTOR_MODULES = [
  "content/core.js",
  "content/dom.js",
  "content/inspector.js"
];

function matchesSimpleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let rem = sel.trim();
  if (!rem) return false;
  if (rem === "*") return true;

  const tagMatch = rem.match(/^([a-zA-Z0-9_-]+)/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
    rem = rem.slice(tagMatch[0].length);
  }
  while (rem.length > 0) {
    if (rem.startsWith(".")) {
      const m = rem.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.contains(m[1])) return false;
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith("#")) {
      const m = rem.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith("[")) {
      const m = rem.match(/^\[([a-zA-Z0-9_-]+)(?:(\^=|\*=|\$=|=)["']?([^"'\]]*)["']?)?\]/);
      if (!m) return false;
      const attrVal = el.getAttribute(m[1]);
      if (attrVal === null) return false;
      if (m[2] === "=" && attrVal !== m[3]) return false;
      if (m[2] === "^=" && !attrVal.startsWith(m[3])) return false;
      if (m[2] === "*=" && !attrVal.includes(m[3])) return false;
      if (m[2] === "$=" && !attrVal.endsWith(m[3])) return false;
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith(":not(")) {
      const endIdx = rem.indexOf(")");
      if (endIdx === -1) return false;
      if (matchesSimpleSelector(el, rem.slice(5, endIdx))) return false;
      rem = rem.slice(endIdx + 1);
    } else {
      return false;
    }
  }
  return true;
}

function splitTopLevelCommas(sel) {
  const out = [];
  let cur = "";
  let bracket = 0;
  let quote = "";
  for (const ch of String(sel || "")) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      bracket++;
      cur += ch;
    } else if (ch === "]") {
      if (bracket > 0) bracket--;
      cur += ch;
    } else if (ch === "," && bracket === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function splitSelectorTokens(part) {
  const out = [];
  let cur = "";
  let bracket = 0;
  let quote = "";
  for (const ch of String(part || "")) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      bracket++;
      cur += ch;
    } else if (ch === "]") {
      if (bracket > 0) bracket--;
      cur += ch;
    } else if (/\s/.test(ch) && bracket === 0) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function matchesSelectorList(el, selector) {
  return splitTopLevelCommas(selector).some((part) => {
    const tokens = splitSelectorTokens(part);
    if (tokens.length === 1) return matchesSimpleSelector(el, tokens[0]);
    if (tokens.length >= 2) {
      if (!matchesSimpleSelector(el, tokens[tokens.length - 1])) return false;
      const ancestorSel = tokens[tokens.length - 2];
      if (ancestorSel === ">") {
        return el.parentElement ? matchesSimpleSelector(el.parentElement, tokens[tokens.length - 3]) : false;
      }
      let p = el.parentElement;
      while (p) {
        if (matchesSimpleSelector(p, ancestorSel)) return true;
        p = p.parentElement;
      }
      return false;
    }
    return false;
  });
}

class FakeTextNode {
  constructor(value, parent) {
    this.nodeType = 3;
    this.nodeValue = String(value);
    this.parentElement = parent;
    this.ownerDocument = parent ? parent.ownerDocument : null;
  }
}

class FakeElement {
  constructor(tag, opts = {}) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.id = opts.id || "";
    this.className = opts.className || "";
    this._attrs = Object.assign({}, opts.attrs || {});
    if (this.id) this._attrs.id = this.id;
    this.type = opts.type || this._attrs.type || "";
    this.children = [];
    this.childNodes = [];
    this.parentElement = null;
    this.ownerDocument = opts.ownerDocument || null;
    this._computedStyle = opts.computedStyle || {
      display: "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
      cursor: opts.cursor || "default"
    };
    this._rect = opts.rect || { left: 10, top: 10, width: 120, height: 36, right: 130, bottom: 46 };
    this.disabled = !!opts.disabled;
    this.value = opts.value || "";
    this.checked = !!opts.checked;
    this.isContentEditable = this._attrs.contenteditable === "true";
    this.scrollTop = 0;
    this.scrollHeight = opts.scrollHeight || 100;
    this.clientHeight = opts.clientHeight || 100;
    if (opts.text) this.appendText(opts.text);
    this.classList = {
      contains: (c) => this.className.split(/\s+/).includes(c),
      add: (...cs) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cs) set.add(c);
        this.className = Array.from(set).join(" ");
      },
      remove: (...cs) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const c of cs) set.delete(c);
        this.className = Array.from(set).join(" ");
      }
    };
  }

  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur.tagName === "BODY" || cur.tagName === "HTML") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get innerText() {
    return this.textContent;
  }

  get textContent() {
    let out = "";
    for (const ch of this.childNodes) {
      out += ch.nodeType === 3 ? ch.nodeValue : ch.textContent;
    }
    return out;
  }

  set ownerDocument(doc) {
    this._doc = doc;
    if (this.childNodes) {
      for (const ch of this.childNodes) ch.ownerDocument = doc;
    }
  }

  get ownerDocument() {
    return this._doc;
  }

  appendText(text) {
    const t = new FakeTextNode(text, this);
    t.ownerDocument = this.ownerDocument;
    this.childNodes.push(t);
    return t;
  }

  appendChild(el) {
    if (el instanceof FakeElement) {
      el.parentElement = this;
      el.ownerDocument = this.ownerDocument;
      this.children.push(el);
      this.childNodes.push(el);
    }
    return el;
  }

  getAttribute(name) {
    if (name === "class") return this.className || null;
    return Object.prototype.hasOwnProperty.call(this._attrs, name) ? String(this._attrs[name]) : null;
  }

  setAttribute(name, val) {
    this._attrs[name] = String(val);
    if (name === "class") this.className = String(val);
  }

  removeAttribute(name) {
    delete this._attrs[name];
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, name);
  }

  getBoundingClientRect() {
    return this._rect;
  }

  matches(selector) {
    return matchesSelectorList(this, selector);
  }

  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelectorList(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (matchesSelectorList(ch, selector)) results.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
  focus() {}
  scrollIntoView() {}
}

function createInspectorHarness(title, url = "https://study.better.efekta.com/lesson/player") {
  const doc = {
    title,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    createElement(tag) {
      return new FakeElement(tag, { ownerDocument: doc });
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    elementFromPoint() {
      return null;
    },
    createTreeWalker(root, whatToShow, filter) {
      const flat = [];
      const traverse = (n) => {
        for (const ch of n.childNodes || []) {
          if (ch.nodeType === 1 && (whatToShow & 1)) flat.push(ch);
          if (ch.nodeType === 3 && (whatToShow & 4)) flat.push(ch);
          if (ch.nodeType === 1) traverse(ch);
        }
      };
      traverse(root);
      let idx = 0;
      return {
        nextNode() {
          while (idx < flat.length) {
            const candidate = flat[idx++];
            if (!filter || !filter.acceptNode) return candidate;
            const decision = filter.acceptNode(candidate);
            if (decision === 1) return candidate;
          }
          return null;
        }
      };
    }
  };

  doc.documentElement = new FakeElement("html", { ownerDocument: doc });
  doc.head = new FakeElement("head", { ownerDocument: doc });
  doc.body = new FakeElement("body", { ownerDocument: doc });
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const parsedUrl = new URL(url);
  const win = {
    location: {
      href: parsedUrl.href,
      pathname: parsedUrl.pathname,
      host: parsedUrl.host
    },
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle(el) {
      return (
        (el && el._computedStyle) || {
          display: "block",
          visibility: "visible",
          opacity: "1",
          pointerEvents: "auto",
          cursor: "default"
        }
      );
    },
    scrollBy() {},
    addEventListener() {},
    removeEventListener() {}
  };
  win.top = win;
  win.window = win;
  doc.defaultView = win;

  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
    }
  }
  class CustomEventPolyfill extends EventPolyfill {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init.detail;
    }
  }

  const sandbox = {
    window: win,
    document: doc,
    location: win.location,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    CSS: { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
    CustomEvent: CustomEventPolyfill,
    Event: EventPolyfill,
    MouseEvent: EventPolyfill,
    PointerEvent: EventPolyfill,
    KeyboardEvent: EventPolyfill,
    InputEvent: EventPolyfill,
    FocusEvent: EventPolyfill,
    URL,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };
  win.document = doc;
  win.Event = EventPolyfill;

  const ctx = vm.createContext(sandbox);
  for (const rel of INSPECTOR_MODULES) {
    const src = fs.readFileSync(path.join(EXT_DIR, rel), "utf8");
    vm.runInContext(src, ctx, { filename: rel });
  }

  return { doc, win, el: (tag, opts) => new FakeElement(tag, Object.assign({ ownerDocument: doc }, opts)) };
}

function addLessonChrome(h, { title, instruction, activityCount, activeIdx, hasSkip = false }) {
  const header = h.el("header", {
    className: "lesson-header",
    rect: { left: 0, top: 0, width: 1280, height: 56, right: 1280, bottom: 56 }
  });
  header.appendChild(
    h.el("button", {
      className: "icon-btn help-btn",
      attrs: { "aria-label": "Lesson menu" },
      text: "Menu",
      rect: { left: 16, top: 12, width: 64, height: 32, right: 80, bottom: 44 }
    })
  );
  header.appendChild(
    h.el("h1", {
      className: "header-title",
      text: title,
      rect: { left: 96, top: 14, width: 320, height: 28, right: 416, bottom: 42 }
    })
  );

  const nav = h.el("ef-activity-navigator", {
    className: "activity-navigator",
    rect: { left: 440, top: 12, width: 420, height: 32, right: 860, bottom: 44 }
  });
  for (let i = 1; i <= activityCount; i++) {
    const isActive = i === activeIdx;
    const label =
      i < activeIdx
        ? `Activity ${i} of ${activityCount}, completed 100%`
        : i === activeIdx
          ? `Activity ${i} of ${activityCount}, 0%`
          : i === activityCount
            ? "Step summary"
            : `Activity ${i} of ${activityCount}, 0%`;
    nav.appendChild(
      h.el("button", {
        className: isActive ? "wp active selected" : i < activeIdx ? "wp completed" : "wp",
        attrs: {
          "aria-label": label,
          "aria-selected": isActive ? "true" : "false"
        },
        text: i === activityCount ? "Summary" : `${i < activeIdx ? "100%" : "0%"}`,
        rect: { left: 440 + (i - 1) * 58, top: 14, width: 52, height: 28, right: 492 + (i - 1) * 58, bottom: 42 }
      })
    );
  }
  header.appendChild(nav);

  header.appendChild(
    h.el("button", {
      className: "icon-btn hint-toggle",
      attrs: { "aria-label": "Show grammar tip" },
      text: "Tip",
      rect: { left: 1080, top: 12, width: 52, height: 32, right: 1132, bottom: 44 }
    })
  );
  header.appendChild(
    h.el("button", {
      className: "icon-btn audio-settings",
      attrs: { "aria-label": "Audio settings" },
      text: "Audio",
      rect: { left: 1140, top: 12, width: 64, height: 32, right: 1204, bottom: 44 }
    })
  );
  header.appendChild(
    h.el("button", {
      className: "icon-btn close-lesson-btn",
      attrs: { "aria-label": "Exit lesson" },
      text: "Exit",
      rect: { left: 1212, top: 12, width: 52, height: 32, right: 1264, bottom: 44 }
    })
  );
  h.doc.body.appendChild(header);

  const inst = h.el("ef-instructions", {
    className: "task-instruction",
    rect: { left: 120, top: 76, width: 920, height: 40, right: 1040, bottom: 116 }
  });
  inst.appendChild(h.el("h2", { className: "question-title", text: instruction }));
  h.doc.body.appendChild(inst);

  const footer = h.el("footer", {
    className: "lesson-footer",
    rect: { left: 0, top: 720, width: 1280, height: 64, right: 1280, bottom: 784 }
  });
  if (hasSkip) {
    footer.appendChild(
      h.el("button", {
        className: "skip-task-button",
        text: "Skip",
        rect: { left: 960, top: 734, width: 90, height: 36, right: 1050, bottom: 770 }
      })
    );
  }
  footer.appendChild(
    h.el("button", {
      className: "next-task-button primary",
      text: "Check",
      disabled: true,
      rect: { left: 1080, top: 734, width: 140, height: 36, right: 1220, bottom: 770 }
    })
  );
  h.doc.body.appendChild(footer);
}

function buildMultipleChoiceFixture() {
  const h = createInspectorHarness("Reading Comprehension - Multiple Choice");
  addLessonChrome(h, {
    title: "Unit 2: Work and Travel",
    instruction: "Choose the best answer based on the notice.",
    activityCount: 6,
    activeIdx: 2
  });

  const stim = h.el("ef-stimulus", {
    className: "stimulus-panel",
    rect: { left: 120, top: 132, width: 480, height: 360, right: 600, bottom: 492 }
  });
  stim.appendChild(
    h.el("p", {
      className: "passage",
      text: "Attention commuters: Platform 3 will close for scheduled signal upgrades from Friday evening until Sunday at noon. Express trains will depart from Platform 5 instead."
    })
  );
  stim.appendChild(
    h.el("p", {
      className: "passage",
      text: "Please allow ten extra minutes for connections during peak hours and check the digital boards before boarding."
    })
  );
  stim.appendChild(
    h.el("button", {
      className: "transcript-toggle-btn",
      text: "Show transcript",
      rect: { left: 120, top: 440, width: 140, height: 32, right: 260, bottom: 472 }
    })
  );
  h.doc.body.appendChild(stim);

  const qWrap = h.el("div", {
    className: "question-options",
    rect: { left: 640, top: 132, width: 520, height: 340, right: 1160, bottom: 472 }
  });
  qWrap.appendChild(
    h.el("p", {
      className: "question-text",
      text: "Why are express trains moving to Platform 5 this weekend?"
    })
  );
  const choices = [
    "Because Platform 3 is undergoing scheduled signal upgrades.",
    "Because ticket offices on Platform 3 are permanently closed.",
    "Because commuter trains no longer run on Friday evenings.",
    "Because digital boards on Platform 5 require passenger testing."
  ];
  choices.forEach((text, i) => {
    const optWrap = h.el("ef-multiple-choice-tap-task-response-option", {
      className: "response-option-wrapper",
      rect: { left: 640, top: 196 + i * 62, width: 500, height: 50, right: 1140, bottom: 246 + i * 62 }
    });
    optWrap.appendChild(
      h.el("button", {
        className: "option-button choice-option",
        attrs: { role: "radio", "aria-checked": "false" },
        text,
        rect: { left: 640, top: 196 + i * 62, width: 500, height: 50, right: 1140, bottom: 246 + i * 62 }
      })
    );
    qWrap.appendChild(optWrap);
  });
  h.doc.body.appendChild(qWrap);
  return { name: "multiple_choice", expectedType: "multiple_choice", h };
}

function buildSelectionGapsFixture() {
  const h = createInspectorHarness("Vocabulary Practice - Selection Gaps");
  addLessonChrome(h, {
    title: "Unit 3: Planning a Project",
    instruction: "Complete the email using the words from the drawer.",
    activityCount: 6,
    activeIdx: 3
  });

  const task = h.el("ef-selection-gap-task", {
    className: "selection-gap-task",
    rect: { left: 120, top: 132, width: 1020, height: 320, right: 1140, bottom: 452 }
  });

  const lines = [
    ["Before we launch the mobile app, we should ", " to confirm that every screen works on small phones."],
    ["The design team will share a revised ", " by Tuesday afternoon so developers can review spacing."],
    ["Please keep your ", " brief during the morning check-in so everyone has time to speak."],
    ["If a blocker appears early, flag it in the shared ", " rather than waiting for Friday's meeting."],
    ["Once testing finishes, we will schedule a short ", " with customer support to walk through updates."]
  ];
  lines.forEach(([before, after], i) => {
    const p = h.el("p", {
      className: "gap-sentence",
      rect: { left: 120, top: 140 + i * 52, width: 980, height: 38, right: 1100, bottom: 178 + i * 52 }
    });
    p.appendText(before);
    p.appendChild(
      h.el("button", {
        className: "selection-gap-button",
        attrs: { "aria-label": `Gap ${i + 1}` },
        text: "",
        rect: { left: 420, top: 142 + i * 52, width: 110, height: 32, right: 530, bottom: 174 + i * 52 }
      })
    );
    p.appendText(after);
    task.appendChild(p);
  });
  h.doc.body.appendChild(task);

  const drawer = h.el("div", {
    className: "drawer-options",
    rect: { left: 120, top: 488, width: 1020, height: 84, right: 1140, bottom: 572 }
  });
  ["prototype", "layout", "updates", "tracker", "briefing"].forEach((word, i) => {
    drawer.appendChild(
      h.el("div", {
        className: "drawer-option",
        attrs: { role: "option" },
        text: word,
        rect: { left: 140 + i * 165, top: 508, width: 140, height: 40, right: 280 + i * 165, bottom: 548 }
      })
    );
  });
  h.doc.body.appendChild(drawer);
  return { name: "selection_gaps", expectedType: "selection_gaps", h };
}

function buildFillInTheBlanksFixture() {
  const h = createInspectorHarness("Word Families - Fill in the Blanks");
  addLessonChrome(h, {
    title: "Unit 4: Word Formation",
    instruction: "Type the missing noun form for each verb in the table.",
    activityCount: 6,
    activeIdx: 4
  });

  const task = h.el("ef-gapfill-task", {
    className: "gapfill-task",
    rect: { left: 160, top: 132, width: 920, height: 500, right: 1080, bottom: 632 }
  });
  const table = h.el("table", {
    className: "word-family-table",
    rect: { left: 160, top: 140, width: 880, height: 460, right: 1040, bottom: 600 }
  });

  const thead = h.el("thead");
  const headRow = h.el("tr", {
    rect: { left: 160, top: 140, width: 880, height: 42, right: 1040, bottom: 182 }
  });
  headRow.appendChild(
    h.el("th", {
      text: "Verb",
      rect: { left: 160, top: 140, width: 440, height: 42, right: 600, bottom: 182 }
    })
  );
  headRow.appendChild(
    h.el("th", {
      text: "Noun",
      rect: { left: 600, top: 140, width: 440, height: 42, right: 1040, bottom: 182 }
    })
  );
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = h.el("tbody");
  const verbs = [
    "decide",
    "explain",
    "improve",
    "prepare",
    "confirm",
    "compare",
    "deliver",
    "discuss"
  ];
  verbs.forEach((verb, i) => {
    const top = 184 + i * 50;
    const tr = h.el("tr", {
      rect: { left: 160, top, width: 880, height: 48, right: 1040, bottom: top + 48 }
    });
    tr.appendChild(
      h.el("td", {
        text: verb,
        rect: { left: 160, top, width: 440, height: 48, right: 600, bottom: top + 48 }
      })
    );
    const td = h.el("td", {
      rect: { left: 600, top, width: 440, height: 48, right: 1040, bottom: top + 48 }
    });
    const gapItem = h.el("ef-gapfill-item", {
      rect: { left: 620, top: top + 8, width: 260, height: 32, right: 880, bottom: top + 40 }
    });
    gapItem.appendChild(
      h.el("input", {
        className: "gap-input",
        type: "text",
        attrs: { type: "text", placeholder: "Type noun" },
        rect: { left: 620, top: top + 8, width: 240, height: 32, right: 860, bottom: top + 40 }
      })
    );
    td.appendChild(gapItem);
    tr.appendChild(td);
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  task.appendChild(table);
  h.doc.body.appendChild(task);
  return { name: "fill_in_the_blanks", expectedType: "fill_in_the_blanks", h };
}

function stripElements(value) {
  if (Array.isArray(value)) {
    return value.map(stripElements);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "elements") continue;
      out[k] = stripElements(v);
    }
    return out;
  }
  return value;
}

function measureScenario({ name, expectedType, h }) {
  const state = h.win.__efekta.inspectState();
  if (state.exerciseType !== expectedType) {
    throw new Error(
      `Fixture "${name}" classified as "${state.exerciseType}", expected "${expectedType}".`
    );
  }
  const fullPayload = { success: true, data: state };
  const compactPayload = stripElements(fullPayload);

  const fullJson = JSON.stringify(fullPayload);
  const compactJson = JSON.stringify(compactPayload);
  const fullBytes = Buffer.byteLength(fullJson, "utf8");
  const compactBytes = Buffer.byteLength(compactJson, "utf8");
  const fullTokens = Math.ceil(fullBytes / 4);
  const compactTokens = Math.ceil(compactBytes / 4);
  const savedBytesPct = ((fullBytes - compactBytes) / fullBytes) * 100;
  const savedTokensPct = ((fullTokens - compactTokens) / fullTokens) * 100;

  return {
    scenario: name,
    exerciseType: state.exerciseType,
    elementsCount: state.elementsCount,
    fullBytes,
    compactBytes,
    savedBytesPct: Number(savedBytesPct.toFixed(1)),
    fullTokensEst: fullTokens,
    compactTokensEst: compactTokens,
    savedTokensPct: Number(savedTokensPct.toFixed(1))
  };
}

function run() {
  const asJson = process.argv.includes("--json");
  const rows = [
    measureScenario(buildMultipleChoiceFixture()),
    measureScenario(buildSelectionGapsFixture()),
    measureScenario(buildFillInTheBlanksFixture())
  ];

  const totalFullBytes = rows.reduce((acc, r) => acc + r.fullBytes, 0);
  const totalCompactBytes = rows.reduce((acc, r) => acc + r.compactBytes, 0);
  const totalFullTokens = rows.reduce((acc, r) => acc + r.fullTokensEst, 0);
  const totalCompactTokens = rows.reduce((acc, r) => acc + r.compactTokensEst, 0);
  const total = {
    scenario: "TOTAL",
    elementsCount: rows.reduce((acc, r) => acc + r.elementsCount, 0),
    fullBytes: totalFullBytes,
    compactBytes: totalCompactBytes,
    savedBytesPct: Number((((totalFullBytes - totalCompactBytes) / totalFullBytes) * 100).toFixed(1)),
    fullTokensEst: totalFullTokens,
    compactTokensEst: totalCompactTokens,
    savedTokensPct: Number((((totalFullTokens - totalCompactTokens) / totalFullTokens) * 100).toFixed(1))
  };

  if (asJson) {
    console.log(JSON.stringify({ estimator: "ceil(utf8Bytes / 4)", scenarios: rows, total }, null, 2));
    return;
  }

  const padL = (s, n) => String(s).padEnd(n);
  const padR = (s, n) => String(s).padStart(n);
  console.log("Efekta CLI Payload & Token Benchmark (Full vs Compact -c)");
  console.log("Estimator: Math.ceil(utf8Bytes / 4) | Recursive strip of \"elements\" (matches pkg/protocol.CompactResponse)\n");
  console.log(
    `${padL("Scenario", 20)} ${padR("Els", 4)} ${padR("Full B", 8)} ${padR("Comp B", 8)} ${padR("Byte Δ", 8)} ${padR("Full tok", 9)} ${padR("Comp tok", 9)} ${padR("Tok Δ", 8)}`
  );
  console.log("-".repeat(81));
  for (const r of [...rows, total]) {
    const line = r.scenario === "TOTAL" ? "-".repeat(81) + "\n" : "";
    console.log(
      `${line}${padL(r.scenario, 20)} ${padR(r.elementsCount, 4)} ${padR(r.fullBytes, 8)} ${padR(r.compactBytes, 8)} ${padR("-" + r.savedBytesPct.toFixed(1) + "%", 8)} ${padR(r.fullTokensEst, 9)} ${padR(r.compactTokensEst, 9)} ${padR("-" + r.savedTokensPct.toFixed(1) + "%", 8)}`
    );
  }
}

run();
