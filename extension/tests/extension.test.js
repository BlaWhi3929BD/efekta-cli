"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXT_DIR = path.resolve(__dirname, "..");
const MANIFEST_JSON = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_DIR, "background.js"), "utf8");
const CONTENT_SCRIPT_LIST = MANIFEST_JSON.content_scripts.find(
  (cs) => Array.isArray(cs.js) && cs.js.includes("content.js")
).js;
const CONTENT_SCRIPTS = CONTENT_SCRIPT_LIST.map((relPath) => ({
  relPath,
  src: fs.readFileSync(path.join(EXT_DIR, relPath), "utf8")
}));
const INJECTED_SRC = fs.readFileSync(path.join(EXT_DIR, "injected.js"), "utf8");

function matchesSimpleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const s = sel.trim();
  if (!s) return false;
  if (s === "*") return true;

  // Support basic compound parts: tag, .class, #id, [attr], [attr='v'], [attr^='v'], [attr*='v'], [attr$='v']
  let rem = s;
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
      if (m[2] === "=") {
        if (attrVal !== m[3]) return false;
      } else if (m[2] === "^=") {
        if (!attrVal.startsWith(m[3])) return false;
      } else if (m[2] === "*=") {
        if (!attrVal.includes(m[3])) return false;
      } else if (m[2] === "$=") {
        if (!attrVal.endsWith(m[3])) return false;
      }
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith(":not(")) {
      const endIdx = rem.indexOf(")");
      if (endIdx === -1) return false;
      const inner = rem.slice(5, endIdx);
      if (matchesSimpleSelector(el, inner)) return false;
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
  const parts = splitTopLevelCommas(selector);
  return parts.some((part) => {
    const tokens = splitSelectorTokens(part);
    if (tokens.length === 1) return matchesSimpleSelector(el, tokens[0]);
    if (tokens.length >= 2) {
      if (!matchesSimpleSelector(el, tokens[tokens.length - 1])) return false;
      let p = el.parentElement;
      const ancestorSel = tokens[tokens.length - 2];
      if (ancestorSel === ">") {
        return el.parentElement ? matchesSimpleSelector(el.parentElement, tokens[tokens.length - 3]) : false;
      }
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
    this.value = opts.value;
    this.scrollTop = 0;
    this.scrollHeight = opts.scrollHeight || 100;
    this.clientHeight = opts.clientHeight || 100;
    this._onclick = opts.onclick || null;
    this._listeners = new Map();
    if (opts.text) {
      this.appendText(opts.text);
    }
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

  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement.childNodes = this.parentElement.childNodes.filter((c) => c !== this);
      this.parentElement = null;
    }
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

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    if (this._listeners.has(type)) this._listeners.get(type).delete(fn);
  }

  dispatchEvent(ev) {
    const set = this._listeners.get(ev.type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
    return true;
  }

  click() {
    if (this._onclick) this._onclick(this);
  }

  focus() {}
  scrollIntoView() {}
}

function loadContentHarness(url = "https://learn.better.efekta.com/gap/ui/self-study/lesson-view") {
  const listeners = new Map();
  const runtimeSent = [];
  let messageHandler = null;
  const windowScrolls = [];

  const doc = {
    title: "Efekta Lesson",
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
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
  doc.defaultView = null;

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
    scrollBy(opts) {
      windowScrolls.push(opts && opts.top);
    },
    addEventListener() {},
    removeEventListener() {}
  };
  win.top = win;
  win.window = win;
  doc.defaultView = win;

  class CustomEventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  class EventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
    }
  }

  let speakTtsCalls = 0;
  let onMessageHook = null;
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
    setTimeout,
    clearTimeout,
    Date,
    Math,
    chrome: {
      runtime: {
        getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage(msg, cb) {
          runtimeSent.push(msg);
          if (onMessageHook) {
            const custom = onMessageHook(msg);
            if (custom !== undefined) {
              if (cb) cb(custom);
              return;
            }
          }
          if (msg && msg.type === "SYNTH_TTS_B64") {
            speakTtsCalls++;
            if (cb) cb({ ok: true, b64: "QQ==", mime: "audio/mpeg", source: "tts" });
            return;
          }
          if (cb) cb({ ok: true });
        },
        onMessage: {
          addListener(fn) {
            messageHandler = fn;
          }
        }
      }
    }
  };
  win.document = doc;
  win.Event = EventPolyfill;

  const ctx = vm.createContext(sandbox);
  for (const mod of CONTENT_SCRIPTS) {
    vm.runInContext(mod.src, ctx, { filename: mod.relPath });
  }

  function dispatchCommand(req) {
    return new Promise((resolve) => {
      messageHandler(req, {}, resolve);
    });
  }

  return {
    doc,
    win,
    FakeElement,
    runtimeSent,
    windowScrolls,
    getSpeakTtsCalls: () => speakTtsCalls,
    setRuntimeHook(fn) {
      onMessageHook = fn;
    },
    dispatchCommand
  };
}

test("scroll up scrolls upward instead of ignoring direction when amount=400", async () => {
  const h = loadContentHarness();
  const panel = new h.FakeElement("div", {
    className: "scrollable-panel",
    scrollHeight: 1200,
    clientHeight: 400
  });
  panel.scrollTop = 600;
  h.doc.body.appendChild(panel);

  const upRes = await h.dispatchCommand({ action: "scroll", direction: "up", amount: 400 });
  assert.equal(upRes.success, true);
  assert.equal(panel.scrollTop, 200);
  assert.equal(h.windowScrolls[0], -400);

  const downRes = await h.dispatchCommand({ action: "scroll", direction: "down", amount: 250 });
  assert.equal(downRes.success, true);
  assert.equal(panel.scrollTop, 450);
  assert.equal(h.windowScrolls[1], 250);

  const negRes = await h.dispatchCommand({ action: "scroll", direction: "down", amount: -150 });
  assert.equal(negRes.success, true);
  assert.equal(panel.scrollTop, 300);
  assert.equal(h.windowScrolls[2], -150);
});

test("skip_speaking skips pronunciation drill instead of speaking via TTS", async () => {
  const h = loadContentHarness();
  let skipClicks = 0;

  const task = new h.FakeElement("ef-speaking-practice-task");
  const targetSpan = new h.FakeElement("span", { className: "target" });
  const ol = new h.FakeElement("ol");
  const li = new h.FakeElement("li");
  li.appendChild(new h.FakeElement("label", { className: "word", text: "Hello world" }));
  ol.appendChild(li);
  targetSpan.appendChild(ol);
  task.appendChild(targetSpan);

  const micBtn = new h.FakeElement("button", { className: "audio-recorder-btn", text: "Record" });
  task.appendChild(micBtn);

  const skipBtn = new h.FakeElement("button", {
    className: "skip-button",
    text: "Skip",
    onclick() {
      skipClicks++;
      task.remove();
    }
  });
  task.appendChild(skipBtn);
  h.doc.body.appendChild(task);

  const res = await h.dispatchCommand({ action: "skip_speaking" });
  assert.equal(res.success, true);
  assert.equal(skipClicks, 1);
  assert.equal(h.getSpeakTtsCalls(), 0);
  assert.match(res.message, /Skipped 1 pronunciation drill/);
});

test("contextText walker filters hidden elements without throwing ReferenceError on doc", async () => {
  const h = loadContentHarness();
  const p = new h.FakeElement("p");
  const visibleSpan = new h.FakeElement("span", {
    text: "Visible question sentence.",
    computedStyle: { display: "inline", visibility: "visible", opacity: "1" }
  });
  const hiddenSpan = new h.FakeElement("span", {
    text: "SECRET_HIDDEN_TEXT",
    computedStyle: { display: "none", visibility: "visible", opacity: "1" }
  });
  const invisibleOpacity = new h.FakeElement("span", {
    text: "OPACITY_ZERO_TEXT",
    computedStyle: { display: "inline", visibility: "visible", opacity: "0" }
  });
  p.appendChild(visibleSpan);
  p.appendChild(hiddenSpan);
  p.appendChild(invisibleOpacity);
  h.doc.body.appendChild(p);

  const res = await h.dispatchCommand({ action: "status" });
  assert.equal(res.success, true);
  const ctx = (res.data && res.data.contextText) || [];
  assert.ok(ctx.some((line) => line.includes("Visible question sentence.")));
  assert.equal(ctx.some((line) => line.includes("SECRET_HIDDEN_TEXT")), false);
  assert.equal(ctx.some((line) => line.includes("OPACITY_ZERO_TEXT")), false);
});

test("autopilot treats order_dialogue as interactive and recognizes draggable matching_pairs", async () => {
  const h = loadContentHarness();
  const seq = new h.FakeElement("ef-sequencing-task");
  seq.appendChild(
    new h.FakeElement("div", {
      className: "cdk-drag",
      attrs: { draggable: "true" },
      text: "Hello there, how can I help?"
    })
  );
  seq.appendChild(
    new h.FakeElement("div", {
      className: "cdk-drag",
      attrs: { draggable: "true" },
      text: "I would like to book a room."
    })
  );
  h.doc.body.appendChild(seq);

  const res = await h.dispatchCommand({ action: "autopilot", target: "2" });
  assert.equal(res.success, true);
  assert.equal(res.needsAgent, true);
  assert.equal(res.stoppedAt, "order_dialogue");
});

test("executeLesson does not emit NAVIGATE_TAB while closing inside lesson view", async () => {
  const h = loadContentHarness("https://learn.better.efekta.com/gap/ui/self-study/lesson-view");
  let closeClicked = false;

  const unitSection = new h.FakeElement("div", {
    attrs: { "data-id": "selfStudy-level-view-list-section-unit-1" }
  });
  unitSection.appendChild(new h.FakeElement("h2", { attrs: { "data-id": "unit-1" }, text: "Unit 1" }));
  const card = new h.FakeElement("div", { attrs: { role: "link", "aria-label": "Lesson 1 of 4, Greetings" } });
  card.appendChild(new h.FakeElement("h3", { attrs: { "data-id": "u1l1-title" }, text: "Greetings" }));
  unitSection.appendChild(card);

  const player = new h.FakeElement("ef-lesson-player");
  const closeBtn = new h.FakeElement("button", {
    className: "close-button",
    text: "Close",
    onclick() {
      closeClicked = true;
      player.remove();
      h.win.location.pathname = "/gap/ui/self-study";
      h.doc.body.appendChild(unitSection);
    }
  });
  player.appendChild(closeBtn);
  h.doc.body.appendChild(player);

  const res = await h.dispatchCommand({ action: "lesson", target: "close" });
  assert.equal(res.success, true);
  assert.equal(closeClicked, true);
  assert.equal(h.runtimeSent.some((m) => m && m.type === "NAVIGATE_TAB"), false);
});

test("eval rejects arbitrary page:/js: JavaScript execution", async () => {
  const h = loadContentHarness();
  const res = await h.dispatchCommand({ action: "eval", target: "js: return 1 + 1;" });
  assert.equal(res.success, false);
  assert.match(res.error, /disabled/i);

  const resPage = await h.dispatchCommand({ action: "eval", target: "page: alert(1)" });
  assert.equal(resPage.success, false);
  assert.match(resPage.error, /disabled/i);
});

test("executeSpeak('all') continues beyond phrase 4 on 6-phrase drills", async () => {
  const h = loadContentHarness();
  let phraseIdx = 1;
  const totalPhrases = 6;
  const spokenHistory = [];

  const task = new h.FakeElement("ef-speaking-practice-task");
  const targetSpan = new h.FakeElement("span", { className: "target" });
  const ol = new h.FakeElement("ol");
  const wordLabel = new h.FakeElement("label", { className: "word", text: "Phrase 1" });
  ol.appendChild(new h.FakeElement("li")).appendChild(wordLabel);
  targetSpan.appendChild(ol);
  task.appendChild(targetSpan);

  const progressEl = new h.FakeElement("span", { className: "question-options-heading", text: "1 / 6" });
  task.appendChild(progressEl);
  const micBtn = new h.FakeElement("button", { className: "audio-recorder-btn speech-action-control", text: "Record" });
  task.appendChild(micBtn);
  const nextBtn = new h.FakeElement("button", {
    className: "next-task-button",
    text: "Next",
    disabled: true,
    onclick() {
      if (phraseIdx < totalPhrases) {
        phraseIdx++;
        wordLabel.childNodes[0].nodeValue = `Phrase ${phraseIdx}`;
        progressEl.childNodes[0].nodeValue = `${phraseIdx} / ${totalPhrases}`;
        micBtn.classList.remove("correct");
        nextBtn.disabled = true;
      }
    }
  });
  task.appendChild(nextBtn);
  h.doc.body.appendChild(task);

  // Wire bridge listener inside the same harness to emulate injected.js completing voice injection
  h.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    const reply = { reqId: req.reqId, ok: true };
    if (req.type === "prepareAudio") {
      reply.durationMs = 50;
      reply.source = "tts";
    } else if (req.type === "arm") {
      reply.id = phraseIdx;
    } else if (req.type === "click") {
      spokenHistory.push(wordLabel.textContent);
      micBtn.classList.add("correct");
      nextBtn.disabled = false;
    } else if (req.type === "status") {
      reply.session = { id: phraseIdx, stoppedByPage: true, playEndedAt: Date.now() };
    }
    h.doc.dispatchEvent({ type: "efekta:out", detail: JSON.stringify(reply) });
  });

  const res = await h.dispatchCommand({ action: "speak", target: "all" });
  assert.equal(res.success, true);
  assert.equal(spokenHistory.length, 6);
  assert.deepEqual(spokenHistory, [
    "Phrase 1",
    "Phrase 2",
    "Phrase 3",
    "Phrase 4",
    "Phrase 5",
    "Phrase 6"
  ]);
});

test("Voice Engine injected.js closes AudioContext and stops tracks cleanly on disarm", async () => {
  const docListeners = new Map();
  const closedCtxCount = { closed: 0, tracksStopped: 0 };

  class FakeAudioContext {
    constructor() {
      this.sampleRate = 48000;
      this.state = "running";
      this.currentTime = 0;
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      closedCtxCount.closed++;
      return Promise.resolve();
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 1.5, sampleRate: 48000 });
    }
    createMediaStreamDestination() {
      return {
        stream: {
          getTracks: () => [
            {
              stop() {
                closedCtxCount.tracksStopped++;
              }
            }
          ],
          getAudioTracks: () => [{}]
        }
      };
    }
    createBufferSource() {
      return {
        connect() {},
        start() {}
      };
    }
    createGain() {
      return { gain: { value: 1 }, connect() {} };
    }
  }

  const fakeDoc = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
    querySelectorAll: () => [],
    querySelector: () => null
  };

  const fakeWin = {
    location: { href: "https://learn.better.efekta.com/" },
    AudioContext: FakeAudioContext,
    OfflineAudioContext: FakeAudioContext,
    addEventListener() {},
    fetch: () => Promise.reject(new Error("no network in unit test"))
  };
  fakeWin.window = fakeWin;

  const sandbox = {
    window: fakeWin,
    document: fakeDoc,
    location: fakeWin.location,
    navigator: {
      mediaDevices: {
        getUserMedia: () => Promise.resolve({ getTracks: () => [] })
      }
    },
    URL: {
      createObjectURL: () => "blob:test",
      revokeObjectURL() {}
    },
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    XMLHttpRequest: undefined,
    HTMLMediaElement: undefined,
    AudioBufferSourceNode: undefined,
    MediaRecorder: undefined,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    WeakMap,
    WeakSet,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };

  vm.runInNewContext(INJECTED_SRC, sandbox, { filename: "injected.js" });

  function sendBridge(msg) {
    return new Promise((resolve) => {
      const reqId = `req-${Math.random()}`;
      const onOut = (ev) => {
        const d = JSON.parse(ev.detail);
        if (d.reqId === reqId) {
          docListeners.get("efekta:out").delete(onOut);
          resolve(d);
        }
      };
      fakeDoc.addEventListener("efekta:out", onOut);
      fakeDoc.dispatchEvent({
        type: "efekta:in",
        detail: JSON.stringify(Object.assign({}, msg, { reqId }))
      });
    });
  }

  const prepRes = await sendBridge({ type: "prepareAudio", b64: "QQ==", source: "tts" });
  assert.equal(prepRes.ok, true);

  const armRes = await sendBridge({ type: "arm", leadMs: 50, tailMs: 500, timeoutMs: 5000 });
  assert.equal(armRes.ok, true);

  // Simulate Efekta calling getUserMedia while armed
  await fakeWin.window === fakeWin;
  await sandbox.navigator.mediaDevices.getUserMedia({ audio: true });

  // Disarm must close the AudioContext and stop synthetic stream tracks immediately
  const disarmRes = await sendBridge({ type: "disarm" });
  assert.equal(disarmRes.ok, true);
  assert.equal(closedCtxCount.closed, 1);
  assert.equal(closedCtxCount.tracksStopped, 1);

  // eval message type must no longer be supported in injected.js
  const evalRes = await sendBridge({ type: "eval", code: "return 42" });
  assert.equal(evalRes.ok, false);
  assert.match(evalRes.error, /Unknown voice bridge message/);
});

test("Voice Engine injected.js tracks MediaRecorder.stop, isolates own nodes, cleans prior session on re-arm, and validates cdkSort IDs", async () => {
  const docListeners = new Map();
  let closedCtxs = 0;

  class FakeAudioBufferSourceNode {
    constructor() {
      this.buffer = null;
    }
    addEventListener() {}
    connect() {}
    start() {}
  }

  class FakeAudioContext {
    constructor() {
      this.sampleRate = 48000;
      this.state = "running";
      this.currentTime = 0;
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      closedCtxs++;
      return Promise.resolve();
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 1.2, sampleRate: 48000 });
    }
    createMediaStreamDestination() {
      return {
        stream: {
          getTracks: () => [{ stop() {} }],
          getAudioTracks: () => [{ stop() {} }]
        }
      };
    }
    createMediaStreamSource() {
      return { connect() {} };
    }
    createBufferSource() {
      return new FakeAudioBufferSourceNode();
    }
    createGain() {
      return { gain: { value: 1 }, connect() {} };
    }
  }

  class FakeMediaRecorder {
    constructor(stream) {
      this.stream = stream;
      this.state = "inactive";
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
    }
  }

  const fakeDoc = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev.type);
      if (set) for (const fn of Array.from(set)) fn(ev);
      return true;
    },
    querySelectorAll: () => [
      { getAttribute: () => "item-1", focus() {} },
      { getAttribute: () => "item-2", focus() {} }
    ],
    querySelector: () => null
  };

  const fakeWin = {
    location: { href: "https://learn.better.efekta.com/" },
    AudioContext: FakeAudioContext,
    OfflineAudioContext: FakeAudioContext,
    AudioBufferSourceNode: FakeAudioBufferSourceNode,
    MediaRecorder: FakeMediaRecorder,
    addEventListener() {},
    fetch: () => Promise.reject(new Error("no network"))
  };
  fakeWin.window = fakeWin;

  const sandbox = {
    window: fakeWin,
    document: fakeDoc,
    location: fakeWin.location,
    navigator: {
      mediaDevices: {
        getUserMedia: () => Promise.resolve({ getTracks: () => [], getAudioTracks: () => [{}] })
      }
    },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    XMLHttpRequest: undefined,
    HTMLMediaElement: undefined,
    AudioBufferSourceNode: FakeAudioBufferSourceNode,
    MediaRecorder: FakeMediaRecorder,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    WeakMap,
    WeakSet,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };

  vm.runInNewContext(INJECTED_SRC, sandbox, { filename: "injected.js" });

  function sendBridge(msg) {
    return new Promise((resolve) => {
      const reqId = `req-${Math.random()}`;
      const onOut = (ev) => {
        const d = JSON.parse(ev.detail);
        if (d.reqId === reqId) {
          docListeners.get("efekta:out").delete(onOut);
          resolve(d);
        }
      };
      fakeDoc.addEventListener("efekta:out", onOut);
      fakeDoc.dispatchEvent({
        type: "efekta:in",
        detail: JSON.stringify(Object.assign({}, msg, { reqId }))
      });
    });
  }

  await sendBridge({ type: "prepareAudio", b64: "QQ==", source: "tts" });
  await sendBridge({ type: "arm", leadMs: 20, tailMs: 200, timeoutMs: 5000 });

  const stream = await sandbox.navigator.mediaDevices.getUserMedia({ audio: true });
  const ctx = new fakeWin.AudioContext();
  ctx.createMediaStreamSource(stream);

  // Own injected pageSrc must NOT pollute lastAudioPlayback
  const st1 = await sendBridge({ type: "status" });
  assert.equal(st1.lastAudioPlayback, null);

  // MediaRecorder.stop() must mark session.stoppedByPage = true
  const rec = new fakeWin.MediaRecorder(stream);
  rec.start();
  rec.stop();
  const st2 = await sendBridge({ type: "status" });
  assert.equal(st2.session.stoppedByPage, true);

  // Re-arming without disarm must clean up the previous session's AudioContext
  await sendBridge({ type: "arm", leadMs: 20, tailMs: 200, timeoutMs: 5000 });
  assert.equal(closedCtxs, 1);

  // cdkSort with missing srcId must NOT silently swap items[0] and items[1]
  const sortRes = await sendBridge({ type: "cdkSort", srcId: "item-99", dstId: "item-2" });
  assert.equal(sortRes.ok, true);
  assert.equal(sortRes.result, false);

  await sendBridge({ type: "disarm" });
});

function loadBackgroundHarness(opts = {}) {
  const tabs = opts.tabs || [];
  let onMessageListener = null;
  let onRemovedListener = null;
  const sentMessages = [];
  const fetchCalls = [];
  let injectCount = 0;

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      FakeWebSocket.lastInstance = this;
    }
    send(data) {
      if (this.readyState !== FakeWebSocket.OPEN) {
        throw new Error("WebSocket is not open");
      }
      const parsed = JSON.parse(data);
      this.sent.push(parsed);
      if (opts.onWsSend) opts.onWsSend(parsed, this);
    }
    close() {
      this.readyState = FakeWebSocket.CLOSED;
      if (this.onclose) this.onclose();
    }
  }
  FakeWebSocket.CONNECTING = 0;
  FakeWebSocket.OPEN = 1;
  FakeWebSocket.CLOSING = 2;
  FakeWebSocket.CLOSED = 3;

  const sandbox = {
    URL,
    Uint8Array,
    Map,
    Set,
    Promise,
    Date,
    AbortController,
    console: { log() {} },
    navigator: { userAgent: "TestBrowser/1.0" },
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    WebSocket: FakeWebSocket,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (opts.onFetch) return await opts.onFetch(url, init);
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? "audio/mpeg" : "") },
        arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer
      };
    },
    chrome: {
      runtime: {
        lastError: null,
        onMessage: {
          addListener(fn) {
            onMessageListener = fn;
          }
        }
      },
      tabs: {
        query: async () => tabs,
        get: async (id) => tabs.find((t) => t.id === id) || null,
        update: async () => ({}),
        sendMessage(tabId, req, options, cb) {
          sentMessages.push({ tabId, req, options });
          const reply = opts.onSendMessage ? opts.onSendMessage(tabId, req, options, injectCount) : { success: true };
          cb(reply);
        },
        onUpdated: { addListener() {} },
        onRemoved: {
          addListener(fn) {
            onRemovedListener = fn;
          }
        }
      },
      scripting: {
        executeScript: async () => {
          injectCount++;
        }
      },
      webNavigation: {
        getAllFrames(details, cb) {
          cb(opts.getFrames ? opts.getFrames(injectCount) : [{ frameId: 0, url: "https://learn.better.efekta.com/" }]);
        }
      },
      alarms: {
        create() {},
        onAlarm: { addListener() {} }
      }
    }
  };

  vm.runInNewContext(BACKGROUND_SRC, sandbox, { filename: "background.js" });

  return {
    sandbox,
    FakeWebSocket,
    sentMessages,
    fetchCalls,
    getInjectCount: () => injectCount,
    triggerRemoved: (tabId) => onRemovedListener && onRemovedListener(tabId),
    sendRuntimeMessage(msg, sender = {}) {
      return new Promise((resolve) => {
        const ret = onMessageListener(msg, sender, resolve);
        if (ret !== true) {
          // Synchronous response already called or ignored
          setTimeout(() => resolve(undefined), 10);
        }
      });
    }
  };
}

test("background.js findEfektaTab rejects spoofed query/HTTP URLs and routes to real Efekta tab", async () => {
  const h = loadBackgroundHarness({
    tabs: [
      { id: 1, active: true, url: "https://evil.com/?q=learn.better.efekta.com" },
      { id: 2, active: false, url: "http://learn.better.efekta.com/insecure" },
      { id: 3, active: false, url: "https://learn.better.efekta.com/gap/ui/self-study" }
    ]
  });

  const res = await h.sendRuntimeMessage({ type: "POPUP_GET_STATUS" });
  assert.equal(res.hasEfektaTab, true);
  assert.equal(res.tabUrl, "https://learn.better.efekta.com/gap/ui/self-study");
});

test("background.js sendMessageToTabWithRetry executes pass 1 after reinjecting on empty top frame", async () => {
  const h = loadBackgroundHarness({
    tabs: [{ id: 10, active: true, url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view" }],
    getFrames: (injectCount) =>
      injectCount > 0
        ? [
            { frameId: 0, url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view" },
            { frameId: 7, url: "https://study.better.efekta.com/lesson-player/1" }
          ]
        : [{ frameId: 0, url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view" }],
    onSendMessage: (tabId, req, options) => {
      if (options.frameId === 0) {
        return { success: true, data: { elementsCount: 0, exerciseType: "unknown" } };
      }
      if (options.frameId === 7) {
        return { success: true, data: { elementsCount: 4, exerciseType: "multiple_choice" } };
      }
      return { success: false, error: "unexpected frame" };
    }
  });

  const ws = h.FakeWebSocket.lastInstance;
  await ws.onmessage({ data: JSON.stringify({ id: "req-1", action: "status" }) });
  assert.ok(h.getInjectCount() >= 1);
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].success, true);
  assert.equal(ws.sent[0].data.exerciseType, "multiple_choice");
});

test("background.js FETCH_AUDIO_B64 blocks private/non-audio/oversized fetches and omits credentials", async () => {
  const h = loadBackgroundHarness({
    onFetch: async (url) => {
      if (url.includes("json-endpoint")) {
        return {
          ok: true,
          status: 200,
          url,
          headers: { get: (k) => (k.toLowerCase() === "content-type" ? "application/json" : "") },
          arrayBuffer: async () => Uint8Array.from([123, 125]).buffer
        };
      }
      if (url.includes("huge.mp3")) {
        return {
          ok: true,
          status: 200,
          url,
          headers: {
            get: (k) =>
              k.toLowerCase() === "content-type"
                ? "audio/mpeg"
                : k.toLowerCase() === "content-length"
                ? String(9 * 1024 * 1024)
                : ""
          },
          arrayBuffer: async () => new ArrayBuffer(0)
        };
      }
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? "audio/mpeg" : "") },
        arrayBuffer: async () => Uint8Array.from([65, 66, 67]).buffer
      };
    }
  });

  const rHttp = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "http://cdn.efekta.com/a.mp3" });
  assert.equal(rHttp.ok, false);

  const rPriv = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "https://127.0.0.1/secret.mp3" });
  assert.equal(rPriv.ok, false);

  const rJson = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "https://cdn.efekta.com/json-endpoint" });
  assert.equal(rJson.ok, false);
  assert.match(rJson.error, /non-audio/i);

  const rHuge = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "https://cdn.efekta.com/huge.mp3" });
  assert.equal(rHuge.ok, false);
  assert.match(rHuge.error, /8MB/i);

  const rGood = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "https://cdn.efekta.com/good.mp3" });
  assert.equal(rGood.ok, true);
  assert.equal(rGood.b64, "QUJD");
  const goodFetch = h.fetchCalls.find((c) => c.url === "https://cdn.efekta.com/good.mp3");
  assert.equal(goodFetch.init.credentials, "omit");
});

test("Progress Test stops autopilot on non-MC tasks and never skips on Next or guesses gaps", async () => {
  // 1. Tap-sequencing inside Progress Test must stop autopilot
  const h1 = loadContentHarness();
  const testHeader = new h1.FakeElement("ef-test-header", { text: "Progress Test" });
  const seq = new h1.FakeElement("ef-sequencing-tap-option-task");
  const ol = new h1.FakeElement("ol", { className: "ordered-item-container" });
  const ul = new h1.FakeElement("ul", { className: "unordered-item-container" });
  ul.appendChild(new h1.FakeElement("button", { className: "item", text: "Hello" }));
  ul.appendChild(new h1.FakeElement("button", { className: "item", text: "world." }));
  seq.appendChild(ol);
  seq.appendChild(ul);
  h1.doc.body.appendChild(testHeader);
  h1.doc.body.appendChild(seq);

  const autoRes = await h1.dispatchCommand({ action: "autopilot", target: "3" });
  assert.equal(autoRes.success, true);
  assert.equal(autoRes.needsAgent, true);
  assert.match(autoRes.message, /Progress Test/i);

  // 2. Progress Test choice with enabled Next button must still stop executeAutoNext after advancing to it
  const h2 = loadContentHarness();
  h2.doc.body.appendChild(new h2.FakeElement("ef-test-header", { text: "Progress Test" }));
  let qNum = 1;
  const q1Opt = new h2.FakeElement("button", { className: "option-button not-assessed", text: "Option A" });
  const q2Opt = new h2.FakeElement("button", { className: "option-button not-assessed", text: "Option B" });
  const nextBtn = new h2.FakeElement("button", {
    className: "next-task-button",
    text: "Next",
    onclick() {
      qNum++;
    }
  });
  h2.doc.body.appendChild(q1Opt);
  h2.doc.body.appendChild(q2Opt);
  h2.doc.body.appendChild(nextBtn);

  const nextRes = await h2.dispatchCommand({ action: "next" });
  assert.equal(nextRes.success, true);
  assert.equal(qNum, 2, "must click Next once to reach Q2 and STOP, never skipping Q2+!");
});

test("solveMultipleChoice clicks Check button instead of exiting early when wrong option enables Check", async () => {
  const h = loadContentHarness();
  let selectedOpt = null;
  let checkedCount = 0;

  const feedbackEl = new h.FakeElement("div", { className: "feedback", text: "" });
  const checkBtn = new h.FakeElement("button", {
    className: "next-task-button",
    text: "Check",
    disabled: true,
    onclick() {
      checkedCount++;
      if (selectedOpt === "wrong") {
        opt1.classList.add("incorrect");
        feedbackEl.className = "feedback incorrect";
        feedbackEl.childNodes = [];
        feedbackEl.appendText("Try again");
      } else if (selectedOpt === "right") {
        opt2.classList.add("correct");
        feedbackEl.className = "feedback correct";
        feedbackEl.childNodes = [];
        feedbackEl.appendText("Well done!");
        checkBtn.childNodes = [];
        checkBtn.appendText("Next");
      }
    }
  });
  const opt1 = new h.FakeElement("button", {
    className: "option-button",
    text: "Wrong Answer",
    onclick() {
      selectedOpt = "wrong";
      checkBtn.disabled = false;
    }
  });
  const opt2 = new h.FakeElement("button", {
    className: "option-button",
    text: "Right Answer",
    onclick() {
      selectedOpt = "right";
      checkBtn.disabled = false;
    }
  });

  h.doc.body.appendChild(opt1);
  h.doc.body.appendChild(opt2);
  h.doc.body.appendChild(checkBtn);
  h.doc.body.appendChild(feedbackEl);

  const res = await h.dispatchCommand({ action: "solve_choice" });
  assert.equal(res.success, true);
  assert.equal(selectedOpt, "right");
  assert.equal(checkedCount, 2);
});

test("hidden .summary-wp does not mask interactive exercise in autopilot", async () => {
  const h = loadContentHarness();
  const hiddenSummary = new h.FakeElement("div", {
    className: "summary-wp",
    computedStyle: { display: "none", visibility: "hidden", opacity: "0" },
    rect: { left: 0, top: 0, width: 0, height: 0 }
  });
  const seq = new h.FakeElement("ef-sequencing-task");
  seq.appendChild(new h.FakeElement("div", { className: "cdk-drag", attrs: { draggable: "true" }, text: "First turn" }));
  seq.appendChild(new h.FakeElement("div", { className: "cdk-drag", attrs: { draggable: "true" }, text: "Second turn" }));
  h.doc.body.appendChild(hiddenSummary);
  h.doc.body.appendChild(seq);

  const res = await h.dispatchCommand({ action: "autopilot", target: "2" });
  assert.equal(res.success, true);
  assert.equal(res.needsAgent, true);
  assert.equal(res.stoppedAt, "order_dialogue");
});

test("executeDialogue exits promptly when no options or video are present", async () => {
  const h = loadContentHarness();
  const start = Date.now();
  const res = await h.dispatchCommand({ action: "dialogue", target: "" });
  const elapsed = Date.now() - start;
  assert.equal(res.success, false);
  assert.match(res.error || res.message, /No dialogue response options/i);
  assert.ok(elapsed < 6000, `expected quick bounded exit, took ${elapsed}ms`);
});

test("executeGaps preserves possessive apostrophes and splits entries cleanly", async () => {
  const h = loadContentHarness();
  const typed = [];
  const inp1 = new h.FakeElement("input", { attrs: { type: "text" } });
  const inp2 = new h.FakeElement("input", { attrs: { type: "text" } });
  h.doc.body.appendChild(inp1);
  h.doc.body.appendChild(inp2);

  const res = await h.dispatchCommand({ action: "gaps", target: "students', teachers'" });
  assert.equal(res.success, true);
  typed.push(inp1.value, inp2.value);
  assert.deepEqual(typed, ["students'", "teachers'"]);
});

test("executeSequence handles duplicate tokens in multi-word pool", async () => {
  const h = loadContentHarness();
  const container = new h.FakeElement("ef-sequencing-tap-option-task");
  const ordered = new h.FakeElement("ol", { className: "ordered-item-container" });
  const unordered = new h.FakeElement("ul", { className: "unordered-item-container" });
  const clickedWords = [];

  for (const word of ["I want", "to", "go", "to", "the park."]) {
    const btn = new h.FakeElement("button", {
      className: "item",
      text: word,
      onclick(self) {
        clickedWords.push(word);
        self.remove();
        ordered.appendChild(self);
      }
    });
    unordered.appendChild(btn);
  }
  container.appendChild(ordered);
  container.appendChild(unordered);
  h.doc.body.appendChild(container);

  const res = await h.dispatchCommand({ action: "sequence", target: "I want to go to the park." });
  assert.equal(res.success, true);
  assert.deepEqual(clickedWords, ["I want", "to", "go", "to", "the park."]);
});

test("eval rejects uppercase/whitespace JS:/PAGE: and empty batch returns error", async () => {
  const h = loadContentHarness();
  const r1 = await h.dispatchCommand({ action: "eval", target: "  JS: return 1" });
  assert.equal(r1.success, false);
  const r2 = await h.dispatchCommand({ action: "eval", target: "PAGE: alert(1)" });
  assert.equal(r2.success, false);
  const r3 = await h.dispatchCommand({ action: "batch", commands: [] });
  assert.equal(r3.success, false);
  assert.match(r3.error, /empty/i);
});

test("executeLesson resumes from /gap/ui/home directly into lesson view", async () => {
  const h = loadContentHarness("https://learn.better.efekta.com/gap/ui/home");
  let clickedContinue = false;
  const contBtn = new h.FakeElement("button", {
    text: "Continue lesson",
    onclick() {
      clickedContinue = true;
      h.win.location.pathname = "/gap/ui/self-study/lesson-view";
      h.doc.body.appendChild(new h.FakeElement("ef-lesson-player"));
    }
  });
  h.doc.body.appendChild(contBtn);

  const res = await h.dispatchCommand({ action: "lesson", target: "resume" });
  assert.equal(res.success, true);
  assert.equal(clickedContinue, true);
  assert.match(res.message, /Resumed active lesson/i);
});

test("regular lesson .option-button.not-assessed is NOT Progress Test and deduplicates tap-option wrappers", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let pickedRight = false;

  const instr = new h.FakeElement("h3", { text: "View activity instructions" });
  const dbg = new h.FakeElement("p", { text: "Debugging details" });
  const moreBtn = new h.FakeElement("button", { className: "more-options-button", text: "" });
  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });

  const wrap1 = new h.FakeElement("ef-multiple-choice-tap-task-response-option", { className: "tap-option" });
  const opt1 = new h.FakeElement("button", {
    className: "option-button not-assessed",
    text: "Wrong choice",
    onclick() {
      opt1.classList.add("incorrect");
    }
  });
  wrap1.appendChild(opt1);

  const wrap2 = new h.FakeElement("ef-multiple-choice-tap-task-response-option", { className: "tap-option" });
  const opt2 = new h.FakeElement("button", {
    className: "option-button not-assessed",
    text: "Right choice",
    onclick() {
      pickedRight = true;
      opt2.classList.add("correct");
      nextBtn.disabled = false;
    }
  });
  wrap2.appendChild(opt2);

  h.doc.body.appendChild(instr);
  h.doc.body.appendChild(dbg);
  h.doc.body.appendChild(moreBtn);
  h.doc.body.appendChild(wrap1);
  h.doc.body.appendChild(wrap2);
  h.doc.body.appendChild(nextBtn);

  const st = await h.dispatchCommand({ action: "status" });
  assert.equal(st.success, true);
  assert.equal(st.data.isProgressTest, false);
  assert.equal(st.data.exerciseType, "multiple_choice");
  assert.deepEqual(Array.from(st.data.agentHint.options), ["opt-1: Wrong choice", "opt-2: Right choice"]);
  assert.equal(st.data.prompt, "");
  assert.equal(st.data.contextText.includes("Debugging details"), false);

  const sol = await h.dispatchCommand({ action: "solve_choice" });
  assert.equal(sol.success, true);
  assert.equal(pickedRight, true);
});

test("table contextText includes rows/inputs, excludes column-header slots, and executeGaps clicks button.typing-status", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const committed = [];

  const table = new h.FakeElement("table");
  const hdrRow = new h.FakeElement("tr");
  const th1 = new h.FakeElement("th");
  th1.appendChild(new h.FakeElement("ef-stimulus", { className: "column-header", text: "Verb" }));
  const th2 = new h.FakeElement("th");
  th2.appendChild(new h.FakeElement("ef-stimulus", { className: "column-header", text: "Noun" }));
  hdrRow.appendChild(th1);
  hdrRow.appendChild(th2);
  table.appendChild(hdrRow);

  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });

  const makeRow = (expected, nounText) => {
    const tr = new h.FakeElement("tr");
    const td1 = new h.FakeElement("td");
    const gapWrap = new h.FakeElement("ef-gapfill-item", { className: "gap-item" });
    const inp = new h.FakeElement("input", { attrs: { type: "text" }, value: "" });
    const submitBtn = new h.FakeElement("button", {
      className: "typing-status",
      text: "Check",
      onclick() {
        committed.push(inp.value);
        inp.remove();
        submitBtn.remove();
        if (committed.length === 2) nextBtn.disabled = false;
      }
    });
    gapWrap.appendChild(inp);
    gapWrap.appendChild(submitBtn);
    td1.appendChild(gapWrap);
    const td2 = new h.FakeElement("td", { text: nounText });
    tr.appendChild(td1);
    tr.appendChild(td2);
    return tr;
  };

  table.appendChild(makeRow("propose", "proposal"));
  table.appendChild(makeRow("resign", "resignation"));
  h.doc.body.appendChild(table);
  h.doc.body.appendChild(nextBtn);

  const st = await h.dispatchCommand({ action: "status" });
  assert.equal(st.data.exerciseType, "fill_in_the_blanks");
  assert.deepEqual(Array.from(st.data.agentHint.slots), []);
  assert.ok(st.data.contextText.includes("Verb | Noun"));
  assert.ok(st.data.contextText.some((line) => line.includes("[input-1]") && line.includes("proposal")));
  assert.ok(st.data.contextText.some((line) => line.includes("[input-2]") && line.includes("resignation")));

  const gRes = await h.dispatchCommand({ action: "gaps", target: "propose, resign" });
  assert.equal(gRes.success, true);
  assert.deepEqual(committed, ["propose", "resign"]);
  assert.equal(gRes.data.canProceed, true);
});

test("autoPeekSelectionGapOptions peeks per-slot drawers, closes cleanly, and executeGaps handles stale drawers", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const slotMenus = {
    s1: ["proposed", "budgeted"],
    s2: ["morale", "further"]
  };
  let openSlot = null;
  const drawerContainer = new h.FakeElement("div", { className: "drawer-options" });
  const filledValues = {};
  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });

  const renderDrawer = (slotKey, gapBtn) => {
    drawerContainer.children = [];
    drawerContainer.childNodes = [];
    if (!slotKey) return;
    for (const word of slotMenus[slotKey]) {
      const opt = new h.FakeElement("div", {
        className: "drawer-option",
        text: word,
        onclick() {
          filledValues[slotKey] = word;
          gapBtn.remove();
          openSlot = null;
          renderDrawer(null, null);
          if (Object.keys(filledValues).length === 2) nextBtn.disabled = false;
        }
      });
      drawerContainer.appendChild(opt);
    }
  };

  const makeGap = (slotKey) => {
    const btn = new h.FakeElement("button", {
      className: "selection-gap-button",
      text: "Blank 1 of 1",
      onclick() {
        if (openSlot === slotKey) {
          openSlot = null;
          renderDrawer(null, null);
        } else {
          openSlot = slotKey;
          renderDrawer(slotKey, btn);
        }
      }
    });
    return btn;
  };

  h.doc.body.appendChild(makeGap("s1"));
  h.doc.body.appendChild(makeGap("s2"));
  h.doc.body.appendChild(drawerContainer);
  h.doc.body.appendChild(nextBtn);

  const st = await h.dispatchCommand({ action: "status" });
  assert.equal(st.data.exerciseType, "selection_gaps");
  assert.deepEqual(Array.from(st.data.agentHint.options), [
    "slot-1: proposed | budgeted",
    "slot-2: morale | further"
  ]);
  assert.equal(openSlot, null, "autoPeek must close drawer cleanly after inspecting all slots");

  const gRes = await h.dispatchCommand({ action: "gaps", target: "proposed, morale" });
  assert.equal(gRes.success, true);
  assert.deepEqual(filledValues, { s1: "proposed", s2: "morale" });
  assert.equal(gRes.data.canProceed, true);
});

test("video_stage mutes video before play() and falls back to ended event when autoplay is blocked", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const video = new h.FakeElement("video");
  video.duration = 84.33;
  video.currentTime = 10;
  video.paused = true;
  video.ended = false;
  video.muted = false;
  let playAttemptedMuted = false;
  video.play = () => {
    playAttemptedMuted = !!video.muted;
    return Promise.reject(new Error("NotAllowedError"));
  };
  video.addEventListener("ended", () => {
    video.ended = true;
    nextBtn.disabled = false;
  });

  h.doc.body.appendChild(video);
  h.doc.body.appendChild(nextBtn);

  const res = await h.dispatchCommand({ action: "next", amount: 1 });
  assert.equal(res.success, true);
  assert.equal(playAttemptedMuted, true, "video must be muted before calling play()");
  assert.equal(video.ended, true);
  assert.equal(video.currentTime, 84.33);
});

test("lesson_completed stops autopilot cleanly and executeLesson extracts currentLevel across multiple .sticky nodes", async () => {
  const h1 = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const s1 = new h1.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" });
  const s2 = new h1.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" });
  h1.doc.body.appendChild(s1);
  h1.doc.body.appendChild(s2);

  const autoRes = await h1.dispatchCommand({ action: "autopilot" });
  assert.equal(autoRes.success, true);
  assert.equal(autoRes.stoppedAt, "lesson_completed");
  assert.equal(autoRes.data.exerciseType, "lesson_completed");

  const h2 = loadContentHarness("https://learn.better.efekta.com/gap/ui/self-study");
  h2.doc.body.appendChild(new h2.FakeElement("div", { className: "sticky", text: "Efekta Navigation" }));
  const lvlBar = new h2.FakeElement("div", { className: "sticky" });
  lvlBar.appendChild(new h2.FakeElement("button", { text: "Level 10" }));
  h2.doc.body.appendChild(lvlBar);
  const sec = new h2.FakeElement("div", { attrs: { "data-id": "selfStudy-level-view-list-section-unit-1" } });
  sec.appendChild(new h2.FakeElement("h2", { attrs: { "data-id": "unit-1" }, text: "Meetings" }));
  const card = new h2.FakeElement("div", { attrs: { role: "link", "aria-label": "Lesson 1 of 4, Opening" } });
  card.appendChild(new h2.FakeElement("h3", { attrs: { "data-id": "u1l1-title" }, text: "Opening" }));
  sec.appendChild(card);
  h2.doc.body.appendChild(sec);

  const listRes = await h2.dispatchCommand({ action: "lesson", target: "list" });
  assert.equal(listRes.success, true);
  assert.equal(listRes.data.currentLevel, "Level 10");
});

test("background.js excludes catalyst-enter/Turnstile/reCAPTCHA, redacts JWT tokens, and reports human_verification_required", async () => {
  const executedTargets = [];
  const h = loadBackgroundHarness({
    tabs: [
      {
        id: 20,
        active: true,
        url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view?token=eyJhbGciOiJSUzI1NiJ9.secret"
      }
    ],
    getFrames: () => [
      { frameId: 0, url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view?token=eyJsecret" },
      {
        frameId: 5,
        url: "https://catalyst-enter.better.efekta.com/?redirect_uri=https%3A%2F%2Flesson-player.study.better.efekta.com%2F"
      },
      { frameId: 6, url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile" },
      { frameId: 7, url: "https://www.google.com/recaptcha/api2/anchor" }
    ],
    onSendMessage: (tabId, req, options) => {
      if (options.frameId === 0) {
        return { success: true, data: { elementsCount: 0, exerciseType: "unknown" } };
      }
      return { success: false, error: "should never message auth frames" };
    }
  });
  h.sandbox.chrome.scripting.executeScript = async (cfg) => {
    executedTargets.push(cfg);
  };

  const ws = h.FakeWebSocket.lastInstance;
  await ws.onmessage({ data: JSON.stringify({ id: "req-hv", action: "status" }) });
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].success, true);
  assert.equal(ws.sent[0].data.exerciseType, "human_verification_required");
  // Must NEVER inject into frames 5, 6, or 7
  for (const cfg of executedTargets) {
    assert.ok(!cfg.target.frameIds.includes(5));
    assert.ok(!cfg.target.frameIds.includes(6));
    assert.ok(!cfg.target.frameIds.includes(7));
  }

  // Popup status must redact JWT query parameters
  const popupSt = await h.sendRuntimeMessage({ type: "POPUP_GET_STATUS" });
  assert.equal(popupSt.tabUrl.includes("eyJhbGci"), false);
  assert.ok(popupSt.tabUrl.includes("REDACTED"));
});

test("autopilot autonomously solves selection_gaps, categorize_columns, matching_pairs, order_dialogue, and Verb/Noun table blanks on regular lessons", async () => {
  // 1. Autonomous categorize_columns solver
  const hSort = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextSort = new hSort.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const correctSlotFor = { "I agree": "agreeing", "I disagree": "disagreeing" };
  let lastPickedItem = null;

  const makeSortItem = (label) => {
    const btn = new hSort.FakeElement("button", {
      className: "item option",
      text: label,
      onclick() {
        lastPickedItem = btn;
      }
    });
    return btn;
  };
  const itemA = makeSortItem("I agree");
  const itemB = makeSortItem("I disagree");

  const makeSortSlot = (cat) =>
    new hSort.FakeElement("button", {
      className: "item target",
      text: cat,
      onclick() {
        if (!lastPickedItem) return;
        if (correctSlotFor[lastPickedItem.textContent] === cat) {
          lastPickedItem.remove();
          lastPickedItem = null;
          if (!itemA.isConnected && !itemB.isConnected) nextSort.disabled = false;
        } else {
          lastPickedItem.classList.add("incorrect");
          setTimeout(() => lastPickedItem && lastPickedItem.classList.remove("incorrect"), 40);
        }
      }
    });

  hSort.doc.body.appendChild(makeSortSlot("disagreeing"));
  hSort.doc.body.appendChild(makeSortSlot("agreeing"));
  hSort.doc.body.appendChild(itemA);
  hSort.doc.body.appendChild(itemB);
  hSort.doc.body.appendChild(nextSort);

  const sortRes = await hSort.dispatchCommand({ action: "solve_sort" });
  assert.equal(sortRes.success, true);
  assert.equal(nextSort.disabled, false);

  // 2. Autonomous matching_pairs solver
  const hPair = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextPair = new hPair.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const pairMap = { task: "job", rumor: "gossip" };
  let activeLeft = null;
  let matchedCount = 0;

  const makeLeft = (word) => {
    const el = new hPair.FakeElement("div", {
      className: "matching-option-wp target",
      text: word,
      onclick() {
        activeLeft = el;
      }
    });
    return el;
  };
  const makeRight = (word) => {
    const el = new hPair.FakeElement("div", {
      className: "matching-option-wp option",
      text: word,
      onclick() {
        if (!activeLeft) return;
        if (pairMap[activeLeft.textContent] === word) {
          activeLeft.classList.add("correct");
          el.classList.add("correct");
          matchedCount++;
          if (matchedCount === 2) nextPair.disabled = false;
        } else {
          activeLeft.classList.add("incorrect");
          el.classList.add("incorrect");
          const l = activeLeft;
          setTimeout(() => {
            l.classList.remove("incorrect");
            el.classList.remove("incorrect");
          }, 40);
        }
      }
    });
    return el;
  };

  hPair.doc.body.appendChild(makeLeft("task"));
  hPair.doc.body.appendChild(makeLeft("rumor"));
  hPair.doc.body.appendChild(makeRight("gossip"));
  hPair.doc.body.appendChild(makeRight("job"));
  hPair.doc.body.appendChild(nextPair);

  const pairRes = await hPair.dispatchCommand({ action: "solve_pair" });
  assert.equal(pairRes.success, true);
  assert.equal(nextPair.disabled, false);

  // 3. Autonomous order_dialogue (ef-sequencing-task) solver with per-slot .is-unassessed locking
  const hOrd = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const targetOrder = ["first proposal", "second proposal", "third proposal"];
  const seqTask = new hOrd.FakeElement("ef-sequencing-task");

  const makeSeqItem = (text) => {
    const item = new hOrd.FakeElement("ef-sequencing-sort-column-item", { className: "drop-list-item" });
    const drag = new hOrd.FakeElement("div", { className: "cdk-drag list-item is-unassessed", text });
    item.appendChild(drag);
    return item;
  };
  seqTask.appendChild(makeSeqItem("second proposal"));
  seqTask.appendChild(makeSeqItem("third proposal"));
  seqTask.appendChild(makeSeqItem("first proposal"));

  // Handle cdkSort bridge message in fake DOM (matching how injected.js reorders ef-sequencing-sort-column-item)
  hOrd.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    if (req.type === "cdkSort") {
      const srcEl = seqTask.children.find((c) => c.getAttribute("data-efekta-id") === req.srcId);
      const dstEl = seqTask.children.find((c) => c.getAttribute("data-efekta-id") === req.dstId);
      if (srcEl && dstEl && srcEl !== dstEl) {
        const idxA = seqTask.children.indexOf(srcEl);
        const idxB = seqTask.children.indexOf(dstEl);
        seqTask.children.splice(idxA, 1);
        seqTask.children.splice(idxB, 0, srcEl);
        seqTask.childNodes = seqTask.children.slice();
      }
      hOrd.doc.dispatchEvent({
        type: "efekta:out",
        detail: JSON.stringify({ reqId: req.reqId, ok: true, result: true })
      });
    }
  });

  const checkOrdBtn = new hOrd.FakeElement("button", {
    className: "check-task-button next-task-button",
    text: "Check",
    onclick() {
      let allCorrect = true;
      seqTask.children.forEach((child, idx) => {
        const dragDiv = child.querySelector(".cdk-drag");
        if (child.textContent.trim() === targetOrder[idx]) {
          if (dragDiv) dragDiv.classList.remove("is-unassessed");
        } else {
          allCorrect = false;
        }
      });
      if (allCorrect) {
        checkOrdBtn.childNodes = [];
        checkOrdBtn.appendText("Next");
      }
    }
  });
  hOrd.doc.body.appendChild(seqTask);
  hOrd.doc.body.appendChild(checkOrdBtn);

  const ordRes = await hOrd.dispatchCommand({ action: "solve_order" });
  assert.equal(ordRes.success, true);
  assert.deepEqual(
    seqTask.children.map((c) => c.textContent.trim()),
    targetOrder
  );

  // 4. Autonomous fill_in_the_blanks Verb/Noun table solver
  const hTbl = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const tbl = new hTbl.FakeElement("table");
  const nextTbl = new hTbl.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  let solvedRows = 0;

  const addWordFamilyRow = (expectedVerb, givenNoun) => {
    const tr = new hTbl.FakeElement("tr");
    const td1 = new hTbl.FakeElement("td");
    const gap = new hTbl.FakeElement("ef-gapfill-item");
    const inp = new hTbl.FakeElement("input", { attrs: { type: "text" }, value: "" });
    const btn = new hTbl.FakeElement("button", {
      className: "typing-status",
      text: "Check",
      onclick() {
        if ((inp.value || "").toLowerCase() === expectedVerb) {
          inp.remove();
          btn.remove();
          td1.appendText(expectedVerb);
          solvedRows++;
          if (solvedRows === 2) nextTbl.disabled = false;
        }
      }
    });
    gap.appendChild(inp);
    gap.appendChild(btn);
    td1.appendChild(gap);
    const td2 = new hTbl.FakeElement("td", { text: givenNoun });
    tr.appendChild(td1);
    tr.appendChild(td2);
    tbl.appendChild(tr);
  };
  addWordFamilyRow("propose", "proposal");
  addWordFamilyRow("resign", "resignation");
  hTbl.doc.body.appendChild(tbl);
  hTbl.doc.body.appendChild(nextTbl);

  const tblRes = await hTbl.dispatchCommand({ action: "solve_gaps" });
  assert.equal(tblRes.success, true);
  assert.equal(solvedRows, 2);
  assert.equal(nextTbl.disabled, false);
});

test("step activity planner jumps to incomplete activity on Step not passed and speaks drill when needed for >50% pass threshold", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let jumpedToAct3 = false;

  const nav = new h.FakeElement("ef-activity-navigator");
  nav.appendChild(
    new h.FakeElement("div", {
      className: "wp",
      text: "Step navigation, Activity 1 of 4, Activity complete"
    })
  );
  nav.appendChild(
    new h.FakeElement("div", {
      className: "wp",
      text: "Step navigation, Activity 2 of 4, Activity complete"
    })
  );
  const act3 = new h.FakeElement("div", {
    className: "wp",
    text: "Step navigation, Activity 3 of 4, 0% complete",
    onclick() {
      jumpedToAct3 = true;
      promptEl.childNodes = [];
      promptEl.appendText("Lesson completed");
      h.doc.body.appendChild(new h.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" }));
      h.doc.body.appendChild(new h.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" }));
      nav.remove();
    }
  });
  nav.appendChild(act3);
  nav.appendChild(
    new h.FakeElement("div", {
      className: "wp selected",
      text: "Step summary"
    })
  );
  const promptEl = new h.FakeElement("h2", { text: "Step not passed. Pass at least 3 activities to pass this step!" });
  h.doc.body.appendChild(nav);
  h.doc.body.appendChild(promptEl);

  const res = await h.dispatchCommand({ action: "autopilot", target: "3" });
  assert.equal(res.success, true);
  assert.equal(jumpedToAct3, true);
});

test("4-column Verb/Noun table pairs cells by (idx ^ 1) and executeLesson('list') classifies circular checkmark cards as completed", async () => {
  // 1. 4-column table (Verb | Noun | Verb | Noun) with plural -ations noun ("congratulations" -> "congratulate")
  const h1 = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const tbl = new h1.FakeElement("table");
  const nextBtn = new h1.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  let solved = 0;

  const tr = new h1.FakeElement("tr");
  tr.appendChild(new h1.FakeElement("td", { text: "regret" }));
  tr.appendChild(new h1.FakeElement("td", { text: "regret" }));
  const td3 = new h1.FakeElement("td");
  const gap = new h1.FakeElement("ef-gapfill-item");
  const inp = new h1.FakeElement("input", { attrs: { type: "text" }, value: "" });
  const btn = new h1.FakeElement("button", {
    className: "typing-status",
    text: "Check",
    onclick() {
      if ((inp.value || "").toLowerCase() === "congratulate") {
        inp.remove();
        btn.remove();
        td3.appendText("congratulate");
        solved++;
        nextBtn.disabled = false;
      }
    }
  });
  gap.appendChild(inp);
  gap.appendChild(btn);
  td3.appendChild(gap);
  tr.appendChild(td3);
  tr.appendChild(new h1.FakeElement("td", { text: "congratulations" }));
  tbl.appendChild(tr);
  h1.doc.body.appendChild(tbl);
  h1.doc.body.appendChild(nextBtn);

  const r1 = await h1.dispatchCommand({ action: "solve_gaps" });
  assert.equal(r1.success, true);
  assert.equal(solved, 1);

  // 2. executeLesson("list"): enabled card with div.rounded-full svg is completed (NOT locked!)
  const h2 = loadContentHarness("https://learn.better.efekta.com/gap/ui/self-study");
  const sec = new h2.FakeElement("div", { attrs: { "data-id": "selfStudy-level-view-list-section-unit-1" } });
  sec.appendChild(new h2.FakeElement("h2", { attrs: { "data-id": "unit-1" }, text: "Meetings" }));

  const doneCard = new h2.FakeElement("div", { attrs: { role: "link", "aria-label": "Lesson 1 of 4, Opening a meeting" } });
  doneCard.appendChild(new h2.FakeElement("h3", { attrs: { "data-id": "u1l1-title" }, text: "Opening a meeting" }));
  const badge = new h2.FakeElement("div", { className: "rounded-full bg-green" });
  badge.appendChild(new h2.FakeElement("svg"));
  doneCard.appendChild(badge);
  sec.appendChild(doneCard);

  const lockedCard = new h2.FakeElement("div", {
    className: "cursor-not-allowed",
    attrs: { role: "link", "aria-disabled": "true", "aria-label": "Lesson 2 of 4, Locked lesson" }
  });
  lockedCard.appendChild(new h2.FakeElement("h3", { attrs: { "data-id": "u1l2-title" }, text: "Locked lesson" }));
  lockedCard.appendChild(new h2.FakeElement("div", { className: "rounded-full" }));
  sec.appendChild(lockedCard);
  h2.doc.body.appendChild(sec);

  const listRes = await h2.dispatchCommand({ action: "lesson", target: "list" });
  assert.equal(listRes.success, true);
  const lessons = listRes.data.units[0].lessons;
  assert.equal(lessons[0].status, "completed");
  assert.equal(lessons[0].completed, true);
  assert.equal(lessons[0].locked, false);
  assert.equal(lessons[1].status, "locked");
  assert.equal(lessons[1].locked, true);
  assert.equal(lessons[1].completed, false);
});

test("solveCategorizeColumns skips distractors and solveMatchingPairs waits through .disabled cooldown", async () => {
  // 1. Distractor in position 0 must be skipped after failing all categories, not retried 35 times
  const hSort = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextSort = new hSort.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  let picked = null;
  let distractorClicks = 0;

  const distItem = new hSort.FakeElement("button", {
    className: "item option",
    text: "shop for special clothing",
    onclick() {
      picked = distItem;
      distractorClicks++;
    }
  });
  const realItem = new hSort.FakeElement("button", {
    className: "item option",
    text: "stay home and cook",
    onclick() {
      picked = realItem;
    }
  });
  const makeSlot = (name) =>
    new hSort.FakeElement("button", {
      className: "item target",
      text: name,
      onclick() {
        if (!picked) return;
        if (picked === realItem && name === "women") {
          realItem.remove();
          picked = null;
          nextSort.disabled = false;
        } else {
          picked.classList.add("incorrect");
          setTimeout(() => picked && picked.classList.remove("incorrect"), 35);
        }
      }
    });

  hSort.doc.body.appendChild(makeSlot("women"));
  hSort.doc.body.appendChild(makeSlot("men"));
  hSort.doc.body.appendChild(distItem);
  hSort.doc.body.appendChild(realItem);
  hSort.doc.body.appendChild(nextSort);

  const sortRes = await hSort.dispatchCommand({ action: "solve_sort" });
  assert.equal(sortRes.success, true);
  assert.equal(nextSort.disabled, false);
  assert.ok(distractorClicks <= 3, `expected distractor to be skipped after 1 pass, got ${distractorClicks} clicks`);

  // 2. Matching pairs with temporary .disabled cooldown must NOT treat .disabled as .correct
  const hPair = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextPair = new hPair.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const answers = { conversation: "two or more talking", gender: "male or female" };
  let selLeft = null;
  let solvedPairs = 0;

  const mkLeft = (txt) => {
    const el = new hPair.FakeElement("div", {
      className: "matching-option-wp target",
      text: txt,
      onclick() {
        selLeft = el;
      }
    });
    return el;
  };
  const mkRight = (txt) => {
    const el = new hPair.FakeElement("div", {
      className: "matching-option-wp option",
      text: txt,
      onclick() {
        if (!selLeft) return;
        if (answers[selLeft.textContent] === txt) {
          selLeft.classList.add("correct");
          el.classList.add("correct");
          solvedPairs++;
          if (solvedPairs === 2) nextPair.disabled = false;
        } else {
          const l = selLeft;
          l.classList.add("disabled");
          el.classList.add("disabled");
          setTimeout(() => {
            l.classList.remove("disabled");
            el.classList.remove("disabled");
          }, 80);
        }
        selLeft = null;
      }
    });
    return el;
  };

  hPair.doc.body.appendChild(mkLeft("conversation"));
  hPair.doc.body.appendChild(mkLeft("gender"));
  hPair.doc.body.appendChild(mkRight("male or female"));
  hPair.doc.body.appendChild(mkRight("two or more talking"));
  hPair.doc.body.appendChild(nextPair);

  const pairRes = await hPair.dispatchCommand({ action: "solve_pair" });
  assert.equal(pairRes.success, true);
  assert.equal(nextPair.disabled, false);
  assert.deepEqual(Array.from(pairRes.data.matched), [
    "conversation -> two or more talking",
    "gender -> male or female"
  ]);
});

test("solveOrderSentence solves tap-sequencing with prefix locking and Progress Test blocks it", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const container = new h.FakeElement("ef-sequencing-tap-option-task");
  const ordered = new h.FakeElement("ol", { className: "ordered-item-container" });
  const unordered = new h.FakeElement("ul", { className: "unordered-item-container" });
  const expected = ["What", "if", "they", "bring", "managers?"];

  // Pre-locked starting token without .is-unassessed
  ordered.appendChild(new h.FakeElement("li", { text: "What" }));

  const makeTok = (word) => {
    const btn = new h.FakeElement("button", {
      className: "item is-unassessed",
      text: word,
      onclick() {
        if (unordered.children.includes(btn)) {
          btn.remove();
          const li = new h.FakeElement("li");
          li.appendChild(btn);
          ordered.appendChild(li);
          if (unordered.children.length === 0) checkBtn.disabled = false;
        } else {
          const wrapLi = btn.parentElement;
          btn.remove();
          if (wrapLi && wrapLi.parentElement === ordered) wrapLi.remove();
          unordered.appendChild(btn);
          checkBtn.disabled = true;
        }
      }
    });
    return btn;
  };

  for (const w of ["managers?", "bring", "if", "they"]) {
    unordered.appendChild(makeTok(w));
  }

  const checkBtn = new h.FakeElement("button", {
    className: "check-task-button",
    text: "Check",
    disabled: true,
    onclick() {
      const wordsNow = ordered.children.map((li) => li.textContent.trim());
      let prefixMatch = 0;
      while (prefixMatch < wordsNow.length && prefixMatch < expected.length && wordsNow[prefixMatch] === expected[prefixMatch]) {
        prefixMatch++;
      }
      if (prefixMatch === expected.length) {
        checkBtn.childNodes = [];
        checkBtn.appendText("Next");
        checkBtn.disabled = false;
        return;
      }
      setTimeout(() => {
        const toReturn = ordered.children.slice(prefixMatch);
        for (const li of toReturn) {
          const tokText = li.textContent.trim();
          li.remove();
          unordered.appendChild(makeTok(tokText));
        }
        // Replace matched unlocked items with plain locked <li>
        ordered.children.forEach((li, idx) => {
          if (idx < prefixMatch) {
            const txt = li.textContent.trim();
            li.children = [];
            li.childNodes = [];
            li.appendText(txt);
          }
        });
        checkBtn.disabled = true;
      }, 45);
    }
  });

  container.appendChild(ordered);
  container.appendChild(unordered);
  h.doc.body.appendChild(container);
  h.doc.body.appendChild(checkBtn);

  const res = await h.dispatchCommand({ action: "solve_sentence" });
  assert.equal(res.success, true);
  assert.deepEqual(
    ordered.children.map((li) => li.textContent.trim()),
    expected
  );

  // Progress Test must block solve_sentence
  const hPt = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  hPt.doc.body.appendChild(new hPt.FakeElement("ef-test-player"));
  const ptSeq = new hPt.FakeElement("ef-sequencing-tap-option-task");
  ptSeq.appendChild(new hPt.FakeElement("ol", { className: "ordered-item-container" }));
  ptSeq.appendChild(new hPt.FakeElement("ul", { className: "unordered-item-container" }));
  hPt.doc.body.appendChild(ptSeq);
  const ptRes = await hPt.dispatchCommand({ action: "solve_sentence" });
  assert.equal(ptRes.success, false);
  assert.match(ptRes.error, /Progress Test/i);
});

test("video_stage clicks Play overlay control with <video>, summary-option is ignored, and autopilot skips to summary when >50% complete", async () => {
  // 1. video_stage overlay click unlocks Next even when <video> exists in DOM
  const hVid = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const vid = new hVid.FakeElement("video");
  vid.duration = 38.5;
  vid.currentTime = 0;
  vid.paused = true;
  vid.ended = false;
  const nextVid = new hVid.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  let overlayClicked = false;
  const playOverlay = new hVid.FakeElement("button", {
    className: "btn",
    attrs: { "aria-label": "Play audio" },
    onclick() {
      overlayClicked = true;
      nextVid.disabled = false;
    }
  });
  hVid.doc.body.appendChild(vid);
  hVid.doc.body.appendChild(playOverlay);
  hVid.doc.body.appendChild(nextVid);

  const nextRes = await hVid.dispatchCommand({ action: "next", amount: 1 });
  assert.equal(nextRes.success, true);
  assert.equal(overlayClicked, true);
  assert.equal(nextRes.hops, 1);

  // 2. li.summary-option must NOT make summary screen classify as multiple_choice
  const hSum = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  hSum.doc.body.appendChild(new hSum.FakeElement("li", { className: "summary-option", text: "cater to husband's needs" }));
  hSum.doc.body.appendChild(new hSum.FakeElement("li", { className: "summary-option", text: "make decisions" }));
  hSum.doc.body.appendChild(new hSum.FakeElement("button", { className: "next-task-button", text: "Next", disabled: false }));
  const sumSt = await hSum.dispatchCommand({ action: "status" });
  assert.equal(sumSt.data.exerciseType, "passive_screen");

  // 3. Autopilot jumps directly to Step summary BEFORE invoking categorize solver when >50% activities passed
  const hPlan = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let sortAttempts = 0;
  let jumpedSummary = false;
  const nav = new hPlan.FakeElement("ef-activity-navigator");
  const taskWrap = new hPlan.FakeElement("div");
  nav.appendChild(new hPlan.FakeElement("div", { className: "wp", text: "Step navigation, Activity 1 of 3, Activity complete" }));
  nav.appendChild(new hPlan.FakeElement("div", { className: "wp", text: "Step navigation, Activity 2 of 3, Activity complete" }));
  nav.appendChild(new hPlan.FakeElement("div", { className: "wp selected", text: "Step navigation, Activity 3 of 3, 0% complete" }));
  nav.appendChild(
    new hPlan.FakeElement("div", {
      className: "wp",
      text: "Step summary",
      onclick() {
        jumpedSummary = true;
        nav.remove();
        taskWrap.remove();
        hPlan.doc.body.appendChild(new hPlan.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" }));
        hPlan.doc.body.appendChild(new hPlan.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" }));
      }
    })
  );
  hPlan.doc.body.appendChild(nav);
  taskWrap.appendChild(new hPlan.FakeElement("button", { className: "item target", text: "women" }));
  taskWrap.appendChild(new hPlan.FakeElement("button", { className: "item target", text: "men" }));
  taskWrap.appendChild(new hPlan.FakeElement("button", { className: "item option", text: "cook", onclick() { sortAttempts++; } }));
  taskWrap.appendChild(new hPlan.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true }));
  hPlan.doc.body.appendChild(taskWrap);

  const autoRes = await hPlan.dispatchCommand({ action: "autopilot", target: "4" });
  assert.equal(autoRes.success, true);
  assert.equal(jumpedSummary, true);
  assert.equal(sortAttempts, 0);
  assert.equal(autoRes.stoppedAt, "lesson_completed");
});

test("matching_pairs handles mat-mdc-tooltip-disabled and incorrect classes, solve_sentence survives DOM node replacement, and step-planner resets across steps", async () => {
  // 1. matching_pairs Case B: mat-mdc-tooltip-disabled on image cards must NOT disable them,
  //    and "incorrect" class must NEVER match isCorrectClass("incorrect")
  const hPair = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let selectedCard = null;
  const pairNext = new hPair.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const cards = [];
  const makePairCard = (text, extraCls, key) => {
    const c = new hPair.FakeElement("div", {
      className: `matching-option-wp ${extraCls}`,
      text,
      onclick() {
        if (!selectedCard) {
          selectedCard = c;
          return;
        }
        if (selectedCard !== c && selectedCard._key === c._key) {
          selectedCard.className += " correct";
          c.className += " correct";
          selectedCard = null;
          if (cards.every((x) => x.className.split(/\s+/).includes("correct"))) {
            pairNext.disabled = false;
          }
        } else {
          selectedCard.className += " incorrect";
          c.className += " incorrect";
          const a = selectedCard;
          const b = c;
          selectedCard = null;
          setTimeout(() => {
            a.className = a.className.replace(/\bincorrect\b/g, "").trim();
            b.className = b.className.replace(/\bincorrect\b/g, "").trim();
          }, 50);
        }
      }
    });
    c._key = key;
    cards.push(c);
    hPair.doc.body.appendChild(c);
    return c;
  };
  makePairCard("Image of a team meeting", "image mat-mdc-tooltip-disabled", "meet");
  makePairCard("Image of someone laughing", "image mat-mdc-tooltip-disabled", "laugh");
  const meetWord = makePairCard("team meeting", "incorrect", "meet"); // Transient incorrect must not read as correct!
  makePairCard("laughing", "", "laugh");
  hPair.doc.body.appendChild(pairNext);
  setTimeout(() => {
    meetWord.className = "matching-option-wp";
  }, 80);

  const stPair = await hPair.dispatchCommand({ action: "status" });
  const imgItem = stPair.data.elements.find((e) => e.text.includes("Image of a team meeting"));
  assert.equal(imgItem.disabled, false);
  assert.ok(stPair.data.elements.some((e) => e.text === "team meeting"));

  const pairRes = await hPair.dispatchCommand({ action: "solve_pair" });
  assert.equal(pairRes.success, true);
  assert.equal(pairNext.disabled, false);

  // 2. solve_sentence handles Angular re-rendering unordered buttons on every click
  const hSeq = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const container = new hSeq.FakeElement("ef-sequencing-tap-option-task");
  const ordered = new hSeq.FakeElement("ol", { className: "ordered-item-container" });
  const unordered = new hSeq.FakeElement("ul", { className: "unordered-item-container" });
  const seqExpected = ["Who", "saw", "it?"];
  const makeReRenderingBtn = (word, inOrdered) => {
    const li = new hSeq.FakeElement("li", { className: "cdk-drag cdk-drag-disabled" });
    const btn = new hSeq.FakeElement("button", {
      className: "item is-unassessed",
      text: word,
      onclick() {
        if (!inOrdered) {
          // Simulate Angular replacing ALL remaining ul buttons on click so old refs disconnect!
          const remaining = unordered.children
            .map((x) => x.textContent.trim())
            .filter(Boolean);
          const idx = remaining.indexOf(word);
          if (idx >= 0) remaining.splice(idx, 1);
          unordered.children = [];
          unordered.childNodes = [];
          for (const rem of remaining) {
            unordered.appendChild(makeReRenderingBtn(rem, false));
          }
          ordered.appendChild(makeReRenderingBtn(word, true));
          checkSeqBtn.disabled = unordered.children.length > 0;
        }
      }
    });
    li.appendChild(btn);
    return li;
  };
  for (const w of ["it?", "Who", "saw"]) unordered.appendChild(makeReRenderingBtn(w, false));
  const checkSeqBtn = new hSeq.FakeElement("button", {
    className: "check-task-button",
    text: "Check",
    disabled: true,
    onclick() {
      const wordsNow = ordered.children.map((li) => li.textContent.trim());
      if (wordsNow.join(" ") === seqExpected.join(" ")) {
        checkSeqBtn.childNodes = [];
        checkSeqBtn.appendText("Next");
        checkSeqBtn.disabled = false;
        return;
      }
      ordered.children = [];
      ordered.childNodes = [];
      unordered.children = [];
      unordered.childNodes = [];
      for (const w of ["it?", "Who", "saw"]) unordered.appendChild(makeReRenderingBtn(w, false));
      checkSeqBtn.disabled = true;
    }
  });
  container.appendChild(ordered);
  container.appendChild(unordered);
  hSeq.doc.body.appendChild(container);
  hSeq.doc.body.appendChild(checkSeqBtn);

  const seqRes = await hSeq.dispatchCommand({ action: "solve_sentence" });
  assert.equal(seqRes.success, true);
  assert.deepEqual(
    ordered.children.map((li) => li.textContent.trim()),
    seqExpected
  );

  // 3. step-planner resets jumpedToActivities between steps sharing "act-4" summary pill
  const hMulti = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let step2SortAttempts = 0;
  let step2Jumped = false;
  const renderStep = (stepNum) => {
    hMulti.doc.body.children = [];
    hMulti.doc.body.childNodes = [];
    const nav = new hMulti.FakeElement("ef-activity-navigator");
    nav.appendChild(new hMulti.FakeElement("div", { className: "wp", text: "Step navigation, Activity 1 of 3, Activity complete" }));
    nav.appendChild(new hMulti.FakeElement("div", { className: "wp", text: "Step navigation, Activity 2 of 3, Activity complete" }));
    nav.appendChild(new hMulti.FakeElement("div", { className: "wp selected", text: "Step navigation, Activity 3 of 3, 0% complete" }));
    nav.appendChild(
      new hMulti.FakeElement("div", {
        className: "wp",
        text: "Step summary",
        onclick() {
          if (stepNum === 1) {
            renderStep(2);
          } else {
            step2Jumped = true;
            hMulti.doc.body.children = [];
            hMulti.doc.body.childNodes = [];
            hMulti.doc.body.appendChild(new hMulti.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" }));
            hMulti.doc.body.appendChild(new hMulti.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" }));
          }
        }
      })
    );
    hMulti.doc.body.appendChild(nav);
    const wrap = new hMulti.FakeElement("div");
    wrap.appendChild(new hMulti.FakeElement("button", { className: "item target", text: "A" }));
    wrap.appendChild(new hMulti.FakeElement("button", { className: "item target", text: "B" }));
    wrap.appendChild(new hMulti.FakeElement("button", {
      className: "item option",
      text: `step${stepNum}`,
      onclick() {
        if (stepNum === 2) step2SortAttempts++;
      }
    }));
    wrap.appendChild(new hMulti.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true }));
    hMulti.doc.body.appendChild(wrap);
  };
  renderStep(1);
  const multiRes = await hMulti.dispatchCommand({ action: "autopilot", target: "8" });
  assert.equal(multiRes.success, true);
  assert.equal(step2Jumped, true);
  assert.equal(step2SortAttempts, 0);
  assert.equal(multiRes.stoppedAt, "lesson_completed");
});

test("injected.js routes createMediaStreamSource exclusively via pageSrc without double-connecting realNode", async () => {
  const docListeners = new Map();
  let realConnectCalls = 0;
  let pageSrcConnectCalls = 0;

  class FakeAudioBufferSourceNode {
    constructor() {
      this.buffer = null;
    }
    addEventListener() {}
    connect(dest) {
      pageSrcConnectCalls++;
      return dest;
    }
    start() {}
  }

  class FakeAudioContext {
    constructor() {
      this.sampleRate = 48000;
      this.state = "running";
      this.currentTime = 0;
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 1.0, sampleRate: 48000 });
    }
    createMediaStreamDestination() {
      return {
        stream: {
          getTracks: () => [{ stop() {} }],
          getAudioTracks: () => [{ stop() {} }]
        }
      };
    }
    createMediaStreamSource() {
      return {
        connect(dest) {
          realConnectCalls++;
          return dest;
        }
      };
    }
    createBufferSource() {
      return new FakeAudioBufferSourceNode();
    }
    createGain() {
      return { gain: { value: 1 }, connect() {} };
    }
  }

  const fakeDoc = {
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev.type);
      if (set) for (const fn of Array.from(set)) fn(ev);
      return true;
    },
    querySelectorAll: () => [],
    querySelector: () => null
  };

  const fakeWin = {
    location: { href: "https://lesson-player.study.better.efekta.com/" },
    AudioContext: FakeAudioContext,
    OfflineAudioContext: FakeAudioContext,
    AudioBufferSourceNode: FakeAudioBufferSourceNode,
    addEventListener() {},
    fetch: () => Promise.reject(new Error("no network"))
  };
  fakeWin.window = fakeWin;

  const sandbox = {
    window: fakeWin,
    document: fakeDoc,
    location: fakeWin.location,
    navigator: { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [] }) } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    XMLHttpRequest: undefined,
    HTMLMediaElement: undefined,
    AudioBufferSourceNode: FakeAudioBufferSourceNode,
    MediaRecorder: undefined,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    Uint8Array,
    ArrayBuffer,
    Map,
    Set,
    WeakMap,
    WeakSet,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };

  vm.runInNewContext(INJECTED_SRC, sandbox, { filename: "injected.js" });

  function sendBridge(msg) {
    return new Promise((resolve) => {
      const reqId = `req-${Math.random()}`;
      const onOut = (ev) => {
        const d = JSON.parse(ev.detail);
        if (d.reqId === reqId) {
          docListeners.get("efekta:out").delete(onOut);
          resolve(d);
        }
      };
      fakeDoc.addEventListener("efekta:out", onOut);
      fakeDoc.dispatchEvent({
        type: "efekta:in",
        detail: JSON.stringify(Object.assign({}, msg, { reqId }))
      });
    });
  }

  await sendBridge({ type: "prepareAudio", b64: "QQ==", source: "tts" });
  await sendBridge({ type: "arm", leadMs: 20, tailMs: 200, timeoutMs: 5000 });
  const stream = await sandbox.navigator.mediaDevices.getUserMedia({ audio: true });
  // Reset counters after getUserMedia's internal o.dest buffer connect
  pageSrcConnectCalls = 0;
  realConnectCalls = 0;

  const pageCtx = new fakeWin.AudioContext();
  const analyser = { tag: "analyser" };
  const node = pageCtx.createMediaStreamSource(stream);
  const ret = node.connect(analyser);
  assert.equal(ret, analyser);
  assert.equal(pageSrcConnectCalls, 1, "pageSrc must connect once to destination");
  assert.equal(realConnectCalls, 0, "realNode must NOT double-connect alongside pageSrc");
  await sendBridge({ type: "disarm" });
});

test("background.js blocks Teredo IPv6, uses redirect:error, attaches _tabUrl, and stops lesson+auto batch on human verification", async () => {
  const seenActions = [];
  let seenTabUrl = "";
  const h = loadBackgroundHarness({
    tabs: [
      {
        id: 30,
        active: true,
        url: "https://learn.better.efekta.com/gap/ui/self-study?token=secret123"
      }
    ],
    getFrames: () => [
      { frameId: 0, url: "https://learn.better.efekta.com/gap/ui/self-study" },
      { frameId: 9, url: "https://lesson-player.study.better.efekta.com/player" }
    ],
    onSendMessage: (tabId, req, options) => {
      seenActions.push({ frameId: options.frameId, action: req.action, commands: req.commands });
      if (req._tabUrl) seenTabUrl = req._tabUrl;
      if (options.frameId === 0 && req.action === "lesson") {
        return {
          success: true,
          message: "Started U1L2",
          lesson: { code: "U1L2", title: "Test" },
          data: { elementsCount: 2, exerciseType: "course_overview" }
        };
      }
      if (options.frameId === 9 && req.action === "status") {
        return { success: true, data: { elementsCount: 5, exerciseType: "multiple_choice" } };
      }
      if (options.frameId === 9 && req.action === "next") {
        return { success: true, data: { elementsCount: 5, exerciseType: "multiple_choice" } };
      }
      if (options.frameId === 9 && req.action === "batch") {
        return {
          success: true,
          stoppedAt: "lesson_completed",
          needsAgent: true,
          steps: ["solved choice"],
          results: [{ action: "autopilot", success: true }],
          data: { elementsCount: 3, exerciseType: "lesson_completed" }
        };
      }
      return { success: true, data: { elementsCount: 0, exerciseType: "unknown" } };
    }
  });

  // Teredo IPv6 blocked, public IPv6 allowed, direct fetch uses redirect:"error"
  const rTeredo = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "https://[2001::1]/a.mp3" });
  assert.equal(rTeredo.ok, false);
  const rPublicV6 = await h.sendRuntimeMessage({ type: "FETCH_AUDIO_B64", url: "https://[2001:4860:4860::8888]/a.mp3" });
  assert.equal(rPublicV6.ok, true);
  assert.equal(h.fetchCalls[0].init.redirect, "error");
  assert.ok(h.fetchCalls[0].init.signal);

  // Batch with lesson + auto forwards stoppedAt, needsAgent, steps, and attaches sanitized _tabUrl
  const ws = h.FakeWebSocket.lastInstance;
  await ws.onmessage({
    data: JSON.stringify({
      id: "req-batch-lesson",
      action: "batch",
      commands: [
        { action: "lesson", target: "U1L2", stopOnError: true },
        { action: "autopilot", target: "", stopOnError: true }
      ]
    })
  });
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].success, true);
  assert.equal(ws.sent[0].stoppedAt, "lesson_completed");
  assert.equal(ws.sent[0].needsAgent, true);
  assert.deepEqual(ws.sent[0].steps, ["solved choice"]);
  assert.ok(seenTabUrl.includes("REDACTED"), "sanitized _tabUrl must be passed to content script");
});

test("Stage 4 regressions: cross-frame Progress Test _tabUrl, lesson_completed with Return button, course_overview, solve PageState, batch snapshot reset, and dialogue retry cap", async () => {
  // 1. Cross-frame Progress Test via _tabUrl blocks skip, skip_speaking, solve_sentence, and sequence auto
  const hPt = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const task = new hPt.FakeElement("ef-speaking-practice-task");
  task.appendChild(new hPt.FakeElement("button", { className: "skip-task-button", text: "Skip" }));
  hPt.doc.body.appendChild(task);

  const stPt = await hPt.dispatchCommand({
    action: "status",
    _tabUrl: "https://learn.better.efekta.com/gap/ui/self-study/test-view"
  });
  assert.equal(stPt.data.isProgressTest, true);

  const skipPt = await hPt.dispatchCommand({ action: "skip" });
  assert.equal(skipPt.success, false);
  assert.match(skipPt.error, /Progress Test/i);

  const solveSpeakPt = await hPt.dispatchCommand({ action: "skip_speaking" });
  assert.equal(solveSpeakPt.success, false);
  assert.match(solveSpeakPt.error, /Progress Test/i);

  const seqAutoPt = await hPt.dispatchCommand({ action: "sequence", target: "auto" });
  assert.equal(seqAutoPt.success, false);
  assert.match(seqAutoPt.error, /Progress Test/i);

  // 2. lesson_completed detected even when "Return to unit overview" button is present
  const hDone = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  hDone.doc.body.appendChild(new hDone.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" }));
  hDone.doc.body.appendChild(new hDone.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" }));
  hDone.doc.body.appendChild(new hDone.FakeElement("button", { className: "primary", text: "Return to unit overview" }));
  const doneSt = await hDone.dispatchCommand({ action: "status" });
  assert.equal(doneSt.data.exerciseType, "lesson_completed");

  // 3. course_overview detected on /gap/ui/self-study AND available card with decorative rounded-full (no svg) is NOT completed
  const hCourse = loadContentHarness("https://learn.better.efekta.com/gap/ui/self-study");
  const sec = new hCourse.FakeElement("div", { attrs: { "data-id": "selfStudy-level-view-list-section-unit-1" } });
  sec.appendChild(new hCourse.FakeElement("h2", { attrs: { "data-id": "unit-1" }, text: "Unit 1" }));
  const availCard = new hCourse.FakeElement("div", { attrs: { role: "link", "aria-label": "Lesson 1 of 4, Active" } });
  availCard.appendChild(new hCourse.FakeElement("h3", { attrs: { "data-id": "u1l1-title" }, text: "Active" }));
  availCard.appendChild(new hCourse.FakeElement("div", { className: "rounded-full bg-gray" }));
  sec.appendChild(availCard);
  hCourse.doc.body.appendChild(sec);
  const courseSt = await hCourse.dispatchCommand({ action: "status" });
  assert.equal(courseSt.data.exerciseType, "course_overview");
  const listRes = await hCourse.dispatchCommand({ action: "lesson", target: "list" });
  assert.equal(listRes.data.units[0].lessons[0].status, "available");
  assert.equal(listRes.data.units[0].lessons[0].completed, false);
  assert.equal(listRes.data.exerciseType, undefined, "lesson list must keep clean course payload");

  // 4. solve_choice returns BOTH solver metadata and PageState (exerciseType + agentHint)
  const hSol = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextSol = new hSol.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  hSol.doc.body.appendChild(
    new hSol.FakeElement("button", {
      className: "option-button",
      text: "Correct answer",
      onclick() {
        this.classList.add("correct");
        nextSol.disabled = false;
      }
    })
  );
  hSol.doc.body.appendChild(new hSol.FakeElement("button", { className: "option-button", text: "Wrong answer" }));
  hSol.doc.body.appendChild(nextSol);
  const solRes = await hSol.dispatchCommand({ action: "solve_choice" });
  assert.equal(solRes.success, true);
  assert.ok(solRes.data.agentHint, "solve_choice must populate agentHint");
  assert.equal(solRes.data.canProceed, true);

  // 5. batch with autopilot forwards stoppedAt, needsAgent, steps and resets snapshot before auto
  const hBatch = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nextB = new hBatch.FakeElement("button", {
    className: "next-task-button",
    text: "Next",
    disabled: true,
    onclick() {
      hBatch.doc.body.children = [];
      hBatch.doc.body.childNodes = [];
      hBatch.doc.body.appendChild(new hBatch.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" }));
      hBatch.doc.body.appendChild(new hBatch.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" }));
    }
  });
  hBatch.doc.body.appendChild(
    new hBatch.FakeElement("button", {
      className: "option-button",
      text: "Choice 1",
      onclick() {
        nextB.disabled = false;
      }
    })
  );
  hBatch.doc.body.appendChild(new hBatch.FakeElement("button", { className: "option-button", text: "Choice 2" }));
  hBatch.doc.body.appendChild(nextB);

  const batchRes = await hBatch.dispatchCommand({
    action: "batch",
    commands: [
      { action: "pick", target: "opt-1", stopOnError: true },
      { action: "autopilot", target: "5", stopOnError: true }
    ]
  });
  assert.equal(batchRes.success, true);
  assert.equal(batchRes.stoppedAt, "lesson_completed");
  assert.equal(batchRes.needsAgent, true);
  assert.ok(Array.isArray(batchRes.steps) && batchRes.steps.length > 0);
});

test("Stage 5 optimizations: single-pass gap peeking on next, irregular word-family table solver, and dynamic essay greeting", async () => {
  // 1. executeAutoNext landing on selection_gaps peeks each gap ONCE (not twice!)
  const hPeek = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let gap1Clicks = 0;
  let drawerOpen = false;
  let drawerEl = null;

  const renderSelectionGaps = () => {
    hPeek.doc.body.children = [];
    hPeek.doc.body.childNodes = [];
    const task = new hPeek.FakeElement("ef-selection-gap-task");
    const gap1 = new hPeek.FakeElement("button", {
      className: "selection-gap-button",
      text: "",
      onclick() {
        gap1Clicks++;
        if (drawerOpen) {
          drawerOpen = false;
          if (drawerEl) drawerEl.remove();
          drawerEl = null;
        } else {
          drawerOpen = true;
          drawerEl = new hPeek.FakeElement("div", { className: "drawer-options" });
          drawerEl.appendChild(new hPeek.FakeElement("div", { className: "drawer-option", text: "alpha" }));
          drawerEl.appendChild(new hPeek.FakeElement("div", { className: "drawer-option", text: "beta" }));
          hPeek.doc.body.appendChild(drawerEl);
        }
      }
    });
    task.appendChild(gap1);
    hPeek.doc.body.appendChild(task);
    hPeek.doc.body.appendChild(new hPeek.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true }));
  };

  hPeek.doc.body.appendChild(
    new hPeek.FakeElement("button", {
      className: "next-task-button",
      text: "Next",
      onclick() {
        renderSelectionGaps();
      }
    })
  );
  const nextGapRes = await hPeek.dispatchCommand({ action: "next" });
  assert.equal(nextGapRes.success, true);
  assert.equal(nextGapRes.data.exerciseType, "selection_gaps");
  assert.deepEqual(Array.from(nextGapRes.data.agentHint.options), ["opt-1: alpha", "opt-2: beta"]);
  assert.equal(gap1Clicks, 2, "single peek should click gap once to open and once to close (2 clicks, not 4)");

  // 2. solveFillInTheBlanks solves irregular word-family pairs (choose->choice, explain->explanation, maintain->maintenance)
  const hWord = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const tbl = new hWord.FakeElement("table");
  const nextWord = new hWord.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  let solvedWords = 0;
  const pairs = [
    ["choose", "choice"],
    ["explain", "explanation"],
    ["maintain", "maintenance"]
  ];
  for (const [given, expected] of pairs) {
    const tr = new hWord.FakeElement("tr");
    tr.appendChild(new hWord.FakeElement("td", { text: given }));
    const td = new hWord.FakeElement("td");
    const gap = new hWord.FakeElement("ef-gapfill-item");
    const inp = new hWord.FakeElement("input", { attrs: { type: "text" }, value: "" });
    const btn = new hWord.FakeElement("button", {
      className: "typing-status",
      text: "Check",
      onclick() {
        if ((inp.value || "").toLowerCase() === expected) {
          inp.remove();
          btn.remove();
          td.appendText(expected);
          solvedWords++;
          if (solvedWords === pairs.length) nextWord.disabled = false;
        }
      }
    });
    gap.appendChild(inp);
    gap.appendChild(btn);
    td.appendChild(gap);
    tr.appendChild(td);
    tbl.appendChild(tr);
  }
  hWord.doc.body.appendChild(tbl);
  hWord.doc.body.appendChild(nextWord);
  const wordRes = await hWord.dispatchCommand({ action: "solve_gaps" });
  assert.equal(wordRes.success, true);
  assert.equal(solvedWords, pairs.length);
  assert.equal(nextWord.disabled, false);

  // 3. executeEssay("auto") extracts dynamic recipient from prompt instead of hardcoding Ms. Ross
  const hEssay = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const stim = new hEssay.FakeElement("ef-stimulus");
  stim.appendChild(new hEssay.FakeElement("p", { text: "Write an email to Dr. Patel confirming the quarterly review." }));
  const ta = new hEssay.FakeElement("textarea", { value: "" });
  const subBtn = new hEssay.FakeElement("button", { className: "next-task-button", text: "Submit" });
  hEssay.doc.body.appendChild(stim);
  hEssay.doc.body.appendChild(ta);
  hEssay.doc.body.appendChild(subBtn);
  const essayRes = await hEssay.dispatchCommand({ action: "essay", target: "auto" });
  assert.equal(essayRes.success, true);
  assert.match(ta.value, /^Dear Dr\. Patel,/);
  assert.equal(ta.value.includes("Ms. Ross"), false);
});

test("Stage 6 modularization: all content modules export functions cleanly, background matches manifest, and re-injection is idempotent", async () => {
  // 1. Verify background.js CONTENT_SCRIPT_FILES matches manifest.json order identically
  const bgMatch = BACKGROUND_SRC.match(/const CONTENT_SCRIPT_FILES = \[([\s\S]*?)\];/);
  assert.ok(bgMatch, "background.js must declare CONTENT_SCRIPT_FILES");
  const bgList = Array.from(bgMatch[1].matchAll(/"([^"]+)"/g)).map((m) => m[1]);
  assert.deepEqual(bgList, CONTENT_SCRIPT_LIST);

  // 2. Verify all exported symbols on window.__efekta are defined (no undefined destructures)
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  assert.equal(h.win.__efekta_content_active_instance, true);
  assert.ok(h.win.__efekta && h.win.__efekta.state);
  const undefinedExports = Object.entries(h.win.__efekta)
    .filter(([, v]) => v === undefined)
    .map(([k]) => k);
  assert.deepEqual(undefinedExports, [], "no module export may be undefined");
});

test("background.js SYNTH_TTS_B64 uses WebSocket tts_request RPC (bypassing CORS/PNA) with HTTP fallback", async () => {
  // 1. Primary path: WebSocket OPEN -> sends tts_request over WS and never calls fetch()
  const hWs = loadBackgroundHarness({
    onWsSend(msg, sock) {
      if (msg.type === "tts_request") {
        setTimeout(() => {
          sock.onmessage({
            data: JSON.stringify({
              type: "tts_response",
              id: msg.id,
              success: true,
              audioBase64: "SUQzAw==",
              mime: "audio/mpeg",
              source: "tts"
            })
          });
        }, 5);
      }
    },
    onFetch() {
      throw new Error("NetworkError when attempting to fetch resource.");
    }
  });

  const wsRes = await hWs.sendRuntimeMessage({ type: "SYNTH_TTS_B64", text: "Hello there", lang: "en" });
  assert.equal(wsRes.ok, true);
  assert.equal(wsRes.b64, "SUQzAw==");
  assert.equal(hWs.fetchCalls.length, 0, "should use WebSocket RPC instead of HTTP fetch when WS is open");

  // 2. Fallback path: WebSocket CLOSED -> falls back to HTTP POST /api/tts
  let httpHits = 0;
  const hHttp = loadBackgroundHarness({
    onFetch(url, init) {
      httpHits++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          audioBase64: "RkFMTA==",
          mime: "audio/mpeg",
          source: "tts"
        })
      };
    }
  });
  hHttp.FakeWebSocket.lastInstance.readyState = 3; // CLOSED
  const httpRes = await hHttp.sendRuntimeMessage({ type: "SYNTH_TTS_B64", text: "Fallback", lang: "en" });
  assert.equal(httpRes.ok, true);
  assert.equal(httpRes.b64, "RkFMTA==");
  assert.equal(httpHits, 1);
});

test("order_dialogue cdkSort skips locked items in step count and solveOrderDialogue verifies drag without 1<->2 loop", async () => {
  // 1. Verify injected.js cdkSort counts only unlocked items when dragging across a locked slot
  const docListeners = new Map();
  const dispatchedKeys = [];
  const makeSortNode = (id, locked) => ({
    className: "drop-list-item",
    getAttribute: (k) => (k === "data-efekta-id" ? id : null),
    hasAttribute: (k) => k === "tabindex",
    querySelector: (sel) => {
      if (locked && sel.includes("is-correct")) return { className: "is-correct" };
      if (!locked && sel.includes("is-unassessed")) return { className: "is-unassessed" };
      return null;
    },
    focus() {
      fakeDoc.activeElement = this;
    },
    dispatchEvent(ev) {
      if (ev.type === "keydown") dispatchedKeys.push(ev.key);
      return true;
    }
  });
  // 7 items: item-1 locked, item-6 locked; dragging item-7 (idx 6) to item-2 (idx 1) crosses idx 5 (locked) -> 4 ArrowUp (not 5!)
  const sortNodes = [
    makeSortNode("item-1", true),
    makeSortNode("item-2", false),
    makeSortNode("item-3", false),
    makeSortNode("item-4", false),
    makeSortNode("item-5", false),
    makeSortNode("item-6", true),
    makeSortNode("item-7", false)
  ];
  const fakeDoc = {
    body: {},
    documentElement: {},
    activeElement: null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev.type);
      if (set) for (const fn of Array.from(set)) fn(ev);
      return true;
    },
    querySelectorAll: (sel) => (sel === "ef-sequencing-sort-column-item" ? sortNodes : []),
    querySelector: () => null
  };
  const fakeWin = {
    location: { href: "https://lesson-player.study.better.efekta.com/" },
    addEventListener() {}
  };
  fakeWin.window = fakeWin;
  const injSandbox = {
    window: fakeWin,
    document: fakeDoc,
    location: fakeWin.location,
    navigator: {},
    URL,
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    KeyboardEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key;
      }
    },
    Map,
    Set,
    WeakMap,
    WeakSet,
    setTimeout,
    clearTimeout,
    Date,
    Math
  };
  vm.runInNewContext(INJECTED_SRC, injSandbox, { filename: "injected.js" });
  const sendInj = (msg) =>
    new Promise((resolve) => {
      const reqId = `cdk-${Math.random()}`;
      const onOut = (ev) => {
        const d = JSON.parse(ev.detail);
        if (d.reqId === reqId) {
          docListeners.get("efekta:out").delete(onOut);
          resolve(d);
        }
      };
      fakeDoc.addEventListener("efekta:out", onOut);
      fakeDoc.dispatchEvent({ type: "efekta:in", detail: JSON.stringify({ ...msg, reqId }) });
    });

  // Missing srcId must return false (never default to items[0]/items[1])
  const emptyRes = await sendInj({ type: "cdkSort", srcId: "", dstId: "item-2" });
  assert.equal(emptyRes.result, false);

  dispatchedKeys.length = 0;
  const moveRes = await sendInj({ type: "cdkSort", srcId: "item-7", dstId: "item-2" });
  assert.equal(moveRes.result, true);
  assert.equal(moveRes.steps, 4, "must skip locked item-6 and send 4 ArrowUp keys instead of 5");
  assert.equal(dispatchedKeys.filter((k) => k === "ArrowUp").length, 4);

  // 2. Verify solveOrderDialogue solves 7-item list with pre-locked item-6 and transiently dropped drag
  const hOrd = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const targetOrder = [
    "Are there any questions?",
    "Yes, Marta?",
    "Great question.",
    "Are there any other questions?",
    "Thanks for reminding me.",
    "If you have any questions later, send me an email.",
    "Thanks for coming today."
  ];
  const initialOrder = [
    "Thanks for coming today.",
    "Are there any other questions?",
    "Are there any questions?",
    "Thanks for reminding me.",
    "Great question.",
    "If you have any questions later, send me an email.",
    "Yes, Marta?"
  ];
  const seqTask = new hOrd.FakeElement("ef-sequencing-task");
  initialOrder.forEach((text, idx) => {
    const item = new hOrd.FakeElement("ef-sequencing-sort-column-item", { className: "drop-list-item" });
    const drag = new hOrd.FakeElement("div", {
      className: idx === 5 ? "list-item is-correct" : "cdk-drag list-item is-unassessed",
      text
    });
    item.appendChild(drag);
    seqTask.appendChild(item);
  });

  const checkBtn = new hOrd.FakeElement("button", {
    className: "check-task-button next-task-button",
    text: "Check",
    disabled: true,
    onclick() {
      let allCorrect = true;
      seqTask.children.forEach((child, idx) => {
        const inner = child.children[0];
        if (child.textContent.trim() === targetOrder[idx]) {
          inner.classList.remove("is-unassessed");
          inner.classList.add("is-correct");
        } else {
          allCorrect = false;
        }
      });
      if (allCorrect) {
        checkBtn.disabled = false;
        checkBtn.childNodes = [];
        checkBtn.appendText("Next");
      } else {
        checkBtn.disabled = true;
      }
    }
  });

  // Simulate Catalyst reordering where locked slots stay pinned AND drop 1 drag transiently to test retry-without-blacklist!
  let droppedOnce = false;
  hOrd.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    if (req.type === "cdkSort") {
      const srcEl = seqTask.children.find((c) => c.getAttribute("data-efekta-id") === req.srcId);
      const dstEl = seqTask.children.find((c) => c.getAttribute("data-efekta-id") === req.dstId);
      if (srcEl && dstEl && srcEl !== dstEl) {
        if (!droppedOnce && srcEl.textContent.trim() === "Are there any questions?") {
          droppedOnce = true; // Swallow first attempt (simulating post-Check animation lock)
        } else {
          // Move srcEl to dstEl among unlocked items while keeping locked items pinned at their indices
          const lockedMap = new Map();
          const unlocked = [];
          seqTask.children.forEach((c, idx) => {
            if (c.children[0].classList.contains("is-correct")) lockedMap.set(idx, c);
            else unlocked.push(c);
          });
          const sU = unlocked.indexOf(srcEl);
          const dU = unlocked.indexOf(dstEl);
          if (sU !== -1 && dU !== -1) {
            unlocked.splice(sU, 1);
            unlocked.splice(dU, 0, srcEl);
            const rebuilt = [];
            let uPtr = 0;
            for (let i = 0; i < seqTask.children.length; i++) {
              rebuilt.push(lockedMap.has(i) ? lockedMap.get(i) : unlocked[uPtr++]);
            }
            seqTask.children = rebuilt;
            seqTask.childNodes = rebuilt.slice();
            checkBtn.disabled = false;
          }
        }
      }
      hOrd.doc.dispatchEvent({
        type: "efekta:out",
        detail: JSON.stringify({ reqId: req.reqId, ok: true, result: true })
      });
    }
  });

  hOrd.doc.body.appendChild(seqTask);
  hOrd.doc.body.appendChild(checkBtn);

  const ordRes = await hOrd.dispatchCommand({ action: "solve_order" });
  assert.equal(ordRes.success, true, `solve_order failed: ${ordRes.message}`);
  assert.equal(droppedOnce, true, "test must have exercised transient drag retry");
  assert.deepEqual(
    seqTask.children.map((c) => c.textContent.trim()),
    targetOrder
  );
});

test("speaking_avatar unlocks tap-to-answer via 3 unrecognized noise bursts (zero TTS calls in autopilot) and never blindly skips turn 1", async () => {
  // 1. Autopilot uses 3 short noise bursts directly (no TTS roundtrip) -> unlocks tap-to-answer -> solves both turns without skipping!
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let ttsCallsInAuto = 0;
  h.setRuntimeHook((msg) => {
    if (msg && msg.type === "SYNTH_TTS_B64") {
      ttsCallsInAuto++;
      return { ok: true, b64: "QQ==", mime: "audio/mpeg", source: "tts" };
    }
    return undefined;
  });

  let turnNum = 1;
  let micClicksTurn1 = 0;
  let tapModeActive = false;
  let skipClicks = 0;
  let tonePreparedCount = 0;

  const taskRoot = new h.FakeElement("ef-multiple-choice-speech-task");
  const speechCtrl = new h.FakeElement("div", { className: "speech-action-control" });
  let micBtn = null;
  let nextBtn = null;

  const renderTurn = () => {
    h.doc.body.children = [];
    h.doc.body.childNodes = [];
    taskRoot.children = [];
    taskRoot.childNodes = [];
    speechCtrl.children = [];
    speechCtrl.childNodes = [];
    speechCtrl.classList.remove("incorrect");
    speechCtrl.classList.remove("correct");

    if (turnNum > 2) {
      const sum = new h.FakeElement("ef-end-of-activity-summary", {
        text: "Correct answers: 2 / 2 Activity: Passed"
      });
      sum.appendChild(
        new h.FakeElement("button", {
          className: "next-task-button",
          text: "Next",
          onclick() {
            h.doc.body.children = [];
            h.doc.body.childNodes = [];
            h.doc.body.appendChild(new h.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 1 Passed" }));
            h.doc.body.appendChild(new h.FakeElement("ef-lesson-overview-step", { className: "is-passed", text: "Step 2 Passed" }));
          }
        })
      );
      h.doc.body.appendChild(sum);
      return;
    }

    nextBtn = new h.FakeElement("button", {
      className: "next-task-button",
      text: "Next",
      disabled: true,
      onclick() {
        if (!nextBtn.disabled) {
          turnNum++;
          renderTurn();
        }
      }
    });

    const skipBtn = new h.FakeElement("button", {
      className: "skip-task-button",
      text: "Skip",
      onclick() {
        skipClicks++;
      }
    });

    const optsSpec =
      turnNum === 1
        ? [
            { label: "A: Wrong answer one", correct: false },
            { label: "B: Sounds good, let me confirm", correct: true }
          ]
        : [
            { label: "A: I give up on this", correct: false },
            { label: "B: Yes, that works for me", correct: true }
          ];

    for (const spec of optsSpec) {
      const opt = new h.FakeElement("ef-multiple-choice-speech-task-response-option", {
        className: "response-option",
        text: spec.label,
        onclick() {
          if (!tapModeActive) return; // Ignored until 3 failed speech attempts unlock tap mode!
          if (spec.correct) {
            opt.classList.add("correct");
            nextBtn.disabled = false;
          } else {
            opt.classList.add("incorrect");
          }
        }
      });
      taskRoot.appendChild(opt);
    }

    if (!tapModeActive) {
      micBtn = new h.FakeElement("button", {
        className: "audio-recorder-btn",
        attrs: { "aria-label": "Start recording", "data-qa": "audio-record-or-play" },
        onclick() {
          micClicksTurn1++;
          speechCtrl.classList.add("incorrect");
          if (micClicksTurn1 >= 3) {
            // 3 consecutive failed speech attempts unlock tap-to-answer mode!
            tapModeActive = true;
            micBtn.disabled = true;
          }
        }
      });
      speechCtrl.appendChild(micBtn);
      taskRoot.appendChild(speechCtrl);
    }

    h.doc.body.appendChild(taskRoot);
    h.doc.body.appendChild(skipBtn);
    h.doc.body.appendChild(nextBtn);
  };

  // Fake MAIN-world Voice Engine bridge supporting prepareTone + arm + click + status + disarm
  let bridgeSession = null;
  h.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    let reply = { reqId: req.reqId, ok: true };
    if (req.type === "prepareTone") {
      tonePreparedCount++;
      reply = { reqId: req.reqId, ok: true, source: "fallback-tone", durationMs: 400 };
    } else if (req.type === "arm") {
      bridgeSession = null;
      reply = { reqId: req.reqId, ok: true, id: 1 };
    } else if (req.type === "click") {
      const target = h.doc.querySelector(req.selector);
      if (target) target.click();
      bridgeSession = { stoppedByPage: true, playEndedAt: Date.now() };
      reply = { reqId: req.reqId, ok: true };
    } else if (req.type === "status") {
      reply = { reqId: req.reqId, ok: true, session: bridgeSession };
    } else if (req.type === "disarm") {
      bridgeSession = null;
      reply = { reqId: req.reqId, ok: true };
    }
    h.doc.dispatchEvent({ type: "efekta:out", detail: JSON.stringify(reply) });
  });

  renderTurn();

  const res = await h.dispatchCommand({ action: "autopilot", target: "8" });
  assert.equal(res.success, true, `autopilot failed: ${res.message}`);
  assert.equal(turnNum, 3, "both avatar dialogue turns must be completed");
  assert.equal(micClicksTurn1, 3, "must attempt exactly 3 noise bursts to unlock tap-to-answer mode");
  assert.equal(ttsCallsInAuto, 0, "autopilot should use fast offline noise bursts directly instead of TTS");
  assert.ok(tonePreparedCount >= 3, "prepareTone must run 3 times to trigger unrecognized-speech tap unlock");
  assert.equal(skipClicks, 0, "must NEVER skip the dialogue when tap-to-answer unlocks");

  // 2. If turn 1 fails completely (mic broken AND tap mode never unlocks), executeDialogue must NOT blindly click Skip!
  const hNoSkip = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  hNoSkip.setRuntimeHook((msg) => {
    if (msg && msg.type === "SYNTH_TTS_B64") {
      return { ok: false, error: "TTS unavailable" };
    }
    return undefined;
  });
  let blindSkips = 0;
  const nsTask = new hNoSkip.FakeElement("ef-multiple-choice-speech-task");
  nsTask.appendChild(new hNoSkip.FakeElement("ef-multiple-choice-speech-task-response-option", { className: "response-option", text: "A: Option 1" }));
  nsTask.appendChild(new hNoSkip.FakeElement("ef-multiple-choice-speech-task-response-option", { className: "response-option", text: "B: Option 2" }));
  nsTask.appendChild(new hNoSkip.FakeElement("button", { className: "audio-recorder-btn", attrs: { "aria-label": "Start recording" } }));
  const nsSkip = new hNoSkip.FakeElement("button", {
    className: "skip-task-button",
    text: "Skip",
    onclick() {
      blindSkips++;
    }
  });
  hNoSkip.doc.body.appendChild(nsTask);
  hNoSkip.doc.body.appendChild(nsSkip);
  hNoSkip.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    hNoSkip.doc.dispatchEvent({
      type: "efekta:out",
      detail: JSON.stringify({ reqId: req.reqId, ok: false, error: "Web Audio unavailable" })
    });
  });

  const nsRes = await hNoSkip.dispatchCommand({ action: "dialogue", target: "" });
  assert.equal(nsRes.success, false);
  assert.equal(blindSkips, 0, "must NOT blindly skip turn 1 when 0 turns have succeeded");
});

test("solveSelectionGaps handles single-pool last-2-gaps delayed grading and pool release without ping-pong", async () => {
  // Scenario A: Shared pool with 2 remaining gaps (gap1="beta", gap2="alpha"),
  // where wrong placement stays in gap for 520ms (longer than old 420ms timeout) and disables word in pool until released.
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const task = new h.FakeElement("ef-selection-gap-task");
  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const drawer = new h.FakeElement("div", { className: "drawer-options" });

  let openGap = null;
  let solvedCount = 0;
  const usedWords = new Set();
  const poolWords = ["alpha", "beta"];

  const renderDrawer = () => {
    drawer.children = [];
    drawer.childNodes = [];
    if (!openGap) return;
    for (const w of poolWords) {
      const opt = new h.FakeElement("div", {
        className: usedWords.has(w) ? "drawer-option disabled" : "drawer-option",
        text: w,
        onclick() {
          if (opt.classList.contains("disabled") || !openGap) return;
          const targetGap = openGap;
          usedWords.add(w);
          targetGap.childNodes = [];
          targetGap.appendText(w);
          openGap = null;
          renderDrawer();

          if (targetGap._expected === w) {
            targetGap.classList.add("correct");
            solvedCount++;
            if (solvedCount === 2) nextBtn.disabled = false;
          } else {
            // Delayed rejection at 500ms (> old 420ms poll), then shake animation for another 200ms before releasing word!
            setTimeout(() => {
              targetGap.classList.add("incorrect");
              setTimeout(() => {
                targetGap.classList.remove("incorrect");
                targetGap.childNodes = [];
                targetGap.appendText("Blank 1 of 2");
                usedWords.delete(w);
                renderDrawer();
              }, 200);
            }, 500);
          }
        }
      });
      drawer.appendChild(opt);
    }
  };

  const makeGap = (label, expected) => {
    const g = new h.FakeElement("button", {
      className: "selection-gap-button",
      text: label,
      onclick() {
        openGap = openGap === g ? null : g;
        renderDrawer();
      }
    });
    g._expected = expected;
    return g;
  };

  const g1 = makeGap("Blank 1 of 2", "beta");
  const g2 = makeGap("Blank 2 of 2", "alpha");
  task.appendChild(g1);
  task.appendChild(g2);
  h.doc.body.appendChild(task);
  h.doc.body.appendChild(drawer);
  h.doc.body.appendChild(nextBtn);

  const res = await h.dispatchCommand({ action: "solve_gaps" });
  assert.equal(res.success, true, `solve_gaps failed: ${res.message}`);
  assert.equal(solvedCount, 2);
  assert.equal(nextBtn.disabled, false);

  // Scenario B: Deferred check on last 2 gaps of shared pool (both placed -> both marked incorrect -> released async after 220ms)
  const hDef = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const taskB = new hDef.FakeElement("ef-selection-gap-task");
  const nextB = new hDef.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const drawerB = new hDef.FakeElement("div", { className: "drawer-options" });
  let openGapB = null;
  const placedB = new Map();
  const poolB = ["first", "second"];
  const gapsB = [];

  const renderDrawerB = () => {
    drawerB.children = [];
    drawerB.childNodes = [];
    if (!openGapB) return;
    const currentlyUsed = new Set(placedB.values());
    for (const w of poolB) {
      const opt = new hDef.FakeElement("div", {
        className: currentlyUsed.has(w) ? "drawer-option disabled" : "drawer-option",
        text: w,
        onclick() {
          if (opt.classList.contains("disabled") || !openGapB) return;
          const target = openGapB;
          placedB.set(target, w);
          target.childNodes = [];
          target.appendText(w);
          openGapB = null;
          renderDrawerB();

          if (placedB.size === 2) {
            const allRight = gapsB.every((gb) => placedB.get(gb) === gb._expected);
            if (allRight) {
              gapsB.forEach((gb) => gb.classList.add("correct"));
              nextB.disabled = false;
            } else {
              // Grade both wrong and release gap1 first, then gap2 220ms later (simulating async pool release race!)
              gapsB.forEach((gb) => gb.classList.add("incorrect"));
              setTimeout(() => {
                gapsB[0].classList.remove("incorrect");
                gapsB[0].childNodes = [];
                gapsB[0].appendText("");
                placedB.delete(gapsB[0]);
                renderDrawerB();
              }, 120);
              setTimeout(() => {
                gapsB[1].classList.remove("incorrect");
                gapsB[1].childNodes = [];
                gapsB[1].appendText("");
                placedB.delete(gapsB[1]);
                renderDrawerB();
              }, 340);
            }
          }
        }
      });
      drawerB.appendChild(opt);
    }
  };

  for (const [idx, exp] of [[0, "second"], [1, "first"]]) {
    const gb = new hDef.FakeElement("button", {
      className: "selection-gap-button",
      text: "",
      onclick() {
        openGapB = openGapB === gb ? null : gb;
        renderDrawerB();
      }
    });
    gb._expected = exp;
    gapsB.push(gb);
    taskB.appendChild(gb);
  }
  hDef.doc.body.appendChild(taskB);
  hDef.doc.body.appendChild(drawerB);
  hDef.doc.body.appendChild(nextB);

  const resB = await hDef.dispatchCommand({ action: "solve_gaps" });
  assert.equal(resB.success, true, `deferred solve_gaps failed: ${resB.message}`);
  assert.equal(nextB.disabled, false);
});

test("solveOrderSentence remembers green tokens flashed on Check and pins them in subsequent rounds", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const target = ["we", "need", "to", "confirm", "the", "date."];
  const initialPool = ["confirm", "need", "to", "we", "the", "date."];
  const submittedRounds = [];

  const task = new h.FakeElement("ef-sequencing-tap-option-task");
  const ol = new h.FakeElement("ol", { className: "ordered-item-container" });
  const ul = new h.FakeElement("ul", { className: "unordered-item-container" });
  task.appendChild(ol);
  task.appendChild(ul);

  const makePoolLi = (word) => {
    const li = new h.FakeElement("li");
    const btn = new h.FakeElement("button", {
      className: "item",
      text: word,
      onclick() {
        li.remove();
        const oLi = new h.FakeElement("li");
        const oBtn = new h.FakeElement("button", {
          className: "item is-unassessed",
          text: word
        });
        oLi.appendChild(oBtn);
        ol.appendChild(oLi);
        checkBtn.disabled = ul.children.length > 0;
      }
    });
    li.appendChild(btn);
    return li;
  };

  const checkBtn = new h.FakeElement("button", {
    className: "check-task-button next-task-button",
    text: "Check",
    disabled: true,
    onclick() {
      const curWords = ol.children.map((li) => li.textContent.trim());
      submittedRounds.push(curWords);
      let prefixLen = 0;
      let prefixBroken = false;
      let allRight = curWords.length === target.length;

      // Step 1: Flash green (.is-correct) on EVERY right-position word and red (.is-incorrect) on wrong ones
      ol.children.forEach((li, idx) => {
        const btn = li.children[0];
        btn.classList.remove("is-unassessed");
        if (curWords[idx] === target[idx]) {
          btn.classList.add("is-correct");
          if (!prefixBroken) prefixLen++;
        } else {
          btn.classList.add("is-incorrect");
          prefixBroken = true;
          allRight = false;
        }
      });

      if (allRight) {
        checkBtn.disabled = false;
        checkBtn.childNodes = [];
        checkBtn.appendText("Next");
        return;
      }

      // Step 2: 90ms later, Catalyst keeps ONLY the contiguous correct prefix and returns suffix to pool!
      checkBtn.disabled = true;
      setTimeout(() => {
        const kept = ol.children.slice(0, prefixLen);
        const popped = ol.children.slice(prefixLen);
        ol.children = kept;
        ol.childNodes = kept.slice();
        for (const li of popped) {
          ul.appendChild(makePoolLi(li.textContent.trim()));
        }
      }, 90);
    }
  });

  for (const w of initialPool) ul.appendChild(makePoolLi(w));

  h.doc.body.appendChild(task);
  h.doc.body.appendChild(checkBtn);

  const res = await h.dispatchCommand({ action: "solve_sentence" });
  assert.equal(res.success, true, `solve_sentence failed: ${res.message}`);
  assert.equal(submittedRounds.length, 2, `expected 2 rounds using green-word memory, got ${submittedRounds.length}: ${JSON.stringify(submittedRounds)}`);
  assert.deepEqual(submittedRounds[1], target);

  // Also verify case-sensitive twin tokens ("The" vs "the" when lowercase "the" appears first in the pool!)
  const hCase = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const targetCase = ["The", "company", "settled", "the", "lawsuit."];
  const poolCase = ["the", "company", "settled", "lawsuit.", "The"];
  const taskC = new hCase.FakeElement("ef-sequencing-tap-option-task");
  const olC = new hCase.FakeElement("ol", { className: "ordered-item-container" });
  const ulC = new hCase.FakeElement("ul", { className: "unordered-item-container" });
  taskC.appendChild(olC);
  taskC.appendChild(ulC);
  const makeCaseLi = (word) => {
    const li = new hCase.FakeElement("li");
    li.appendChild(
      new hCase.FakeElement("button", {
        className: "item",
        text: word,
        onclick() {
          li.remove();
          const oLi = new hCase.FakeElement("li");
          oLi.appendChild(new hCase.FakeElement("button", { className: "item is-unassessed", text: word }));
          olC.appendChild(oLi);
          chkC.disabled = ulC.children.length > 0;
        }
      })
    );
    return li;
  };
  const chkC = new hCase.FakeElement("button", {
    className: "check-task-button next-task-button",
    text: "Check",
    disabled: true,
    onclick() {
      const cur = olC.children.map((li) => li.textContent.trim());
      let pLen = 0;
      let broken = false;
      let ok = cur.length === targetCase.length;
      olC.children.forEach((li, i) => {
        const b = li.children[0];
        b.classList.remove("is-unassessed");
        if (cur[i] === targetCase[i]) {
          b.classList.add("is-correct");
          if (!broken) pLen++;
        } else {
          b.classList.add("is-incorrect");
          broken = true;
          ok = false;
        }
      });
      if (ok) {
        chkC.disabled = false;
        chkC.childNodes = [];
        chkC.appendText("Next");
      } else {
        chkC.disabled = true;
        setTimeout(() => {
          const kept = olC.children.slice(0, pLen);
          const popped = olC.children.slice(pLen);
          olC.children = kept;
          olC.childNodes = kept.slice();
          for (const li of popped) ulC.appendChild(makeCaseLi(li.textContent.trim()));
        }, 60);
      }
    }
  });
  for (const w of poolCase) ulC.appendChild(makeCaseLi(w));
  hCase.doc.body.appendChild(taskC);
  hCase.doc.body.appendChild(chkC);
  const resCase = await hCase.dispatchCommand({ action: "solve_sentence" });
  assert.equal(resCase.success, true, `case-sensitive twin solve_sentence failed: ${resCase.message}`);
  assert.deepEqual(
    olC.children.map((li) => li.textContent.trim()),
    targetCase
  );
});

test("condensed activity navigator (Previous activity | 3 / 6 | Next activity) is ignored by step planner", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let prevClicked = false;
  const nav = new h.FakeElement("ef-activity-navigator");
  nav.appendChild(
    new h.FakeElement("button", {
      text: "Previous activity",
      onclick() {
        prevClicked = true;
      }
    })
  );
  nav.appendChild(new h.FakeElement("div", { className: "wp selected condensed", text: "3 / 6" }));
  nav.appendChild(new h.FakeElement("button", { text: "Next activity" }));
  h.doc.body.appendChild(nav);

  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  h.doc.body.appendChild(
    new h.FakeElement("button", {
      className: "option-button",
      text: "Correct choice",
      onclick() {
        this.classList.add("correct");
        nextBtn.disabled = false;
      }
    })
  );
  h.doc.body.appendChild(new h.FakeElement("button", { className: "option-button", text: "Other choice" }));
  h.doc.body.appendChild(nextBtn);

  const st = await h.dispatchCommand({ action: "status" });
  assert.equal(h.win.__efekta.analyzeStepActivities(st.data), null);

  const res = await h.dispatchCommand({ action: "autopilot", target: "2" });
  assert.equal(res.success, true);
  assert.equal(prevClicked, false, "step planner must NEVER click Previous activity on condensed header");
});

test("background.js does not fall through to empty top frame after live study player returns an app-level failure", async () => {
  const calls = [];
  const h = loadBackgroundHarness({
    tabs: [{ id: 12, active: true, url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view" }],
    getFrames: () => [
      { frameId: 0, url: "https://learn.better.efekta.com/gap/ui/self-study/lesson-view" },
      { frameId: 9, url: "https://lesson-player.study.better.efekta.com/?product=gap-b2s" }
    ],
    onSendMessage: (tabId, req, options) => {
      calls.push({ frameId: options.frameId, action: req.action });
      if (options.frameId === 9) {
        if (req.action === "batch" || req.action === "autopilot") {
          return {
            success: false,
            stoppedAt: "speaking_avatar",
            needsAgent: true,
            steps: ["solved multiple choice", "dialogue: stopped"],
            error: "Dialogue stopped on speaking_avatar",
            data: { elementsCount: 11, exerciseType: "speaking_avatar" }
          };
        }
        return {
          success: false,
          error: "Element opt-99 not found"
        };
      }
      if (options.frameId === 0) {
        return {
          success: true,
          stoppedAt: "unknown",
          steps: [],
          message: "Autopilot made no progress - look at agentHint.",
          data: { elementsCount: 0, exerciseType: "unknown" }
        };
      }
      return { success: false, error: "unexpected frame" };
    }
  });

  const ws = h.FakeWebSocket.lastInstance;
  await ws.onmessage({
    data: JSON.stringify({
      id: "req-batch-fail",
      action: "batch",
      commands: [{ action: "autopilot", target: "" }]
    })
  });
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.sent[0].success, false, "must preserve real failure from live player iframe");
  assert.equal(ws.sent[0].stoppedAt, "speaking_avatar");
  assert.deepEqual(ws.sent[0].steps, ["solved multiple choice", "dialogue: stopped"]);
  assert.deepEqual(
    calls.filter((c) => c.action === "batch"),
    [{ frameId: 9, action: "batch" }],
    "must NOT re-execute batch/autopilot on empty top frame 0 after player frame returned an app response"
  );

  // Also verify that for non-exclusive actions (e.g. click), an empty frame 0 never shadows a real app failure from child frame
  await ws.onmessage({
    data: JSON.stringify({ id: "req-click-fail", action: "click", target: "opt-99" })
  });
  assert.equal(ws.sent.length, 2);
  assert.equal(ws.sent[1].success, false);
  assert.equal(ws.sent[1].error, "Element opt-99 not found");
});

test("dialogue handles ef-multiple-choice-tap-task slow grading, video-driven avatar context, and suspended AudioContext", async () => {
  // 1. Mid-dialogue tap mode inside ef-stimulus-driven-tasks with slow (>550ms) wrong-option grading
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nav = new h.FakeElement("ef-activity-navigator");
  nav.appendChild(new h.FakeElement("div", { className: "wp selected", text: "Activity 1 of 1, 43% complete" }));
  nav.appendChild(new h.FakeElement("div", { className: "wp", text: "Step summary" }));
  h.doc.body.appendChild(nav);

  const host = new h.FakeElement("ef-stimulus-driven-tasks");
  const vid = new h.FakeElement("video");
  vid.paused = true;
  vid.ended = false;
  vid.duration = 37.76;
  vid.currentTime = 14.49;
  host.appendChild(vid);

  const tapTask = new h.FakeElement("ef-multiple-choice-tap-task");
  let opted2 = false;
  let turnDone = false;
  const nextBtn = new h.FakeElement("button", {
    className: "next-task-button",
    text: "Next",
    disabled: true,
    onclick() {
      if (!this.disabled) {
        turnDone = true;
        h.doc.body.children = [];
        h.doc.body.childNodes = [];
        const sum = new h.FakeElement("ef-end-of-activity-summary", {
          text: "Correct answers: 7 / 7 Activity: Passed"
        });
        sum.appendChild(new h.FakeElement("button", { text: "Next" }));
        h.doc.body.appendChild(sum);
      }
    }
  });

  const wrap1 = new h.FakeElement("ef-multiple-choice-tap-task-response-option", { className: "tap-option" });
  const btn1 = new h.FakeElement("button", {
    className: "option-button not-assessed",
    text: "New Age Transport is moving its headquarters abroad.",
    onclick() {
      // Simulate Catalyst's slow (>550ms) wrong-answer grading animation
      setTimeout(() => {
        btn1.classList.add("is-selected");
        btn1.classList.add("incorrect");
        btn1.disabled = true;
      }, 560);
    }
  });
  wrap1.appendChild(btn1);

  const wrap2 = new h.FakeElement("ef-multiple-choice-tap-task-response-option", { className: "tap-option" });
  const btn2 = new h.FakeElement("button", {
    className: "option-button not-assessed",
    text: "What's really surprising is the payments to doctors.",
    onclick() {
      opted2 = true;
      btn2.classList.add("correct");
      nextBtn.disabled = false;
    }
  });
  wrap2.appendChild(btn2);

  tapTask.appendChild(wrap1);
  tapTask.appendChild(wrap2);
  host.appendChild(tapTask);
  h.doc.body.appendChild(host);
  h.doc.body.appendChild(nextBtn);

  const st0 = (await h.dispatchCommand({ action: "status" })).data;
  assert.equal(st0.exerciseType, "multiple_choice");
  assert.equal(
    h.win.__efekta.isAvatarContext(st0),
    true,
    "ef-stimulus-driven-tasks + video + tap-task must remain in avatar context"
  );

  const dRes = await h.dispatchCommand({ action: "dialogue", target: "" });
  assert.equal(dRes.success, true, `tap-mode dialogue failed: ${dRes.message || dRes.error}`);
  assert.equal(opted2, true, "must continue to opt-2 after slow-grading opt-1 instead of aborting");
  assert.equal(turnDone, true, "must advance through summary cleanly");

  // 2. Suspended AudioContext stops cleanly after 2 attempts with clear Autoplay Policy message
  const hSus = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const sTask = new hSus.FakeElement("ef-multiple-choice-speech-task");
  sTask.appendChild(new hSus.FakeElement("ef-multiple-choice-speech-task-response-option", { className: "response-option", text: "A: First reply" }));
  sTask.appendChild(new hSus.FakeElement("ef-multiple-choice-speech-task-response-option", { className: "response-option", text: "B: Second reply" }));
  sTask.appendChild(new hSus.FakeElement("button", { className: "audio-recorder-btn", attrs: { "aria-label": "Start recording" } }));
  hSus.doc.body.appendChild(sTask);

  let armCount = 0;
  let susSession = null;
  hSus.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    let reply = { reqId: req.reqId, ok: true };
    if (req.type === "prepareTone") {
      reply = { reqId: req.reqId, ok: true, source: "fallback-tone", durationMs: 300 };
    } else if (req.type === "arm") {
      armCount++;
      susSession = { ctxState: "suspended", stoppedByPage: false, playEndedAt: 0 };
      reply = { reqId: req.reqId, ok: true, id: armCount };
    } else if (req.type === "status") {
      reply = { reqId: req.reqId, ok: true, session: susSession };
    } else if (req.type === "disarm") {
      susSession = null;
      reply = { reqId: req.reqId, ok: true };
    }
    hSus.doc.dispatchEvent({ type: "efekta:out", detail: JSON.stringify(reply) });
  });

  const susRes = await hSus.dispatchCommand({ action: "dialogue", target: "" });
  assert.equal(susRes.success, false);
  assert.equal(armCount, 2, "must stop after 2 suspended AudioContext attempts instead of looping 5 times");
  assert.match(susRes.error || susRes.message || "", /autoplay policy|suspended audiocontext/i);
});

test("solveSelectionGaps tracks stable ef-gapfill-item host when Catalyst replaces button.selection-gap-button on wrong word", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const expected = ["other", "trying to", "sense", "sure"];
  const poolWords = ["sure", "other", "trying to", "sense"];
  const usedWords = new Set();
  const lockedWords = new Set();
  const solvedIdx = new Set();
  let activeHostIdx = -1;
  let drawerEl = null;

  const task = new h.FakeElement("ef-gapfill-task");
  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const hosts = [];

  const renderDrawer = () => {
    if (drawerEl) drawerEl.remove();
    drawerEl = new h.FakeElement("div", { className: "selection-drawer" });
    for (const w of poolWords) {
      const isDis = usedWords.has(w) || lockedWords.has(w);
      drawerEl.appendChild(
        new h.FakeElement("div", {
          className: `drawer-option ${isDis ? "disabled" : "deselected"}`,
          text: w,
          onclick() {
            if (isDis || activeHostIdx < 0) return;
            const idx = activeHostIdx;
            const host = hosts[idx];
            // Catalyst IMMEDIATELY unmounts button.selection-gap-button on click (both correct & wrong!)
            host.children = [];
            host.childNodes = [];
            if (w === expected[idx]) {
              usedWords.add(w);
              solvedIdx.add(idx);
              host.classList.add("correct");
              host.appendChild(new h.FakeElement("ef-rich-text", { text: w }));
              if (drawerEl) {
                drawerEl.remove();
                drawerEl = null;
              }
              if (solvedIdx.size === expected.length) {
                nextBtn.disabled = false;
              }
            } else {
              // Wrong word: temporarily mounts non-correct <ef-rich-text>, disables word in pool,
              // then flashes .incorrect and remounts a BRAND-NEW button.selection-gap-button after 260ms!
              lockedWords.add(w);
              host.appendChild(new h.FakeElement("ef-rich-text", { text: w }));
              if (drawerEl) renderDrawer();
              setTimeout(() => {
                host.classList.add("incorrect");
              }, 80);
              setTimeout(() => {
                host.classList.remove("incorrect");
                lockedWords.delete(w);
                mountButton(idx);
                if (drawerEl) renderDrawer();
              }, 280);
            }
          }
        })
      );
    }
    h.doc.body.appendChild(drawerEl);
  };

  const mountButton = (idx) => {
    const host = hosts[idx];
    host.children = [];
    host.childNodes = [];
    host.appendChild(
      new h.FakeElement("button", {
        className: "selection-gap-button ng-star-inserted",
        text: "Blank 1 of 1",
        onclick() {
          activeHostIdx = idx;
          renderDrawer();
        }
      })
    );
  };

  for (let i = 0; i < expected.length; i++) {
    const host = new h.FakeElement("ef-gapfill-item", { className: "paragraph ng-star-inserted" });
    hosts.push(host);
    mountButton(i);
    task.appendChild(host);
  }
  h.doc.body.appendChild(task);
  h.doc.body.appendChild(nextBtn);

  const res = await h.dispatchCommand({ action: "solve_gaps" });
  assert.equal(res.success, true, `ef-gapfill-item solve_gaps failed: ${res.message}`);
  assert.equal(solvedIdx.size, 4, "all 4 ef-gapfill-item gaps must be solved despite button replacement");
  assert.equal(nextBtn.disabled, false);
});

test("solveSelectionGaps does not toggle off auto-selected ef-gapfill-item in persistent drawer mode", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const expected = ["sense", "sure"];
  const poolWords = ["sure", "sense"];
  const usedWords = new Set();
  const lockedWords = new Set();
  const solvedIdx = new Set();
  let selectedIdx = -1;
  let drawerEl = null;

  const task = new h.FakeElement("ef-gapfill-task");
  const nextBtn = new h.FakeElement("button", { className: "next-task-button", text: "Next", disabled: true });
  const hosts = [];

  const syncSelectedClasses = () => {
    hosts.forEach((host, idx) => {
      if (idx === selectedIdx && !solvedIdx.has(idx)) host.classList.add("selected");
      else host.classList.remove("selected");
    });
  };

  const renderDrawer = () => {
    if (drawerEl) drawerEl.remove();
    drawerEl = new h.FakeElement("div", { className: "selection-drawer" });
    for (const w of poolWords) {
      const isDis = usedWords.has(w) || lockedWords.has(w);
      drawerEl.appendChild(
        new h.FakeElement("div", {
          className: `drawer-option ${isDis ? "disabled" : "deselected"}`,
          text: w,
          onclick() {
            // In Catalyst's persistent drawer, clicks do NOTHING if no gap host is currently .selected!
            if (isDis || selectedIdx < 0) return;
            const idx = selectedIdx;
            const host = hosts[idx];
            host.children = [];
            host.childNodes = [];
            if (w === expected[idx]) {
              usedWords.add(w);
              solvedIdx.add(idx);
              host.classList.remove("selected");
              host.classList.add("correct");
              host.appendChild(new h.FakeElement("ef-rich-text", { text: w }));
              // Auto-select next unsolved gap like Catalyst does
              const nextUnsolved = expected.findIndex((_, i) => !solvedIdx.has(i));
              selectedIdx = nextUnsolved;
              syncSelectedClasses();
              renderDrawer();
              if (solvedIdx.size === expected.length) nextBtn.disabled = false;
            } else {
              lockedWords.add(w);
              host.classList.remove("selected");
              host.classList.add("incorrect");
              host.appendChild(new h.FakeElement("ef-rich-text", { text: w }));
              renderDrawer();
              setTimeout(() => {
                host.classList.remove("incorrect");
                lockedWords.delete(w);
                mountButton(idx);
                // Catalyst auto-selects the remounted gap host after rejection!
                selectedIdx = idx;
                syncSelectedClasses();
                renderDrawer();
              }, 220);
            }
          }
        })
      );
    }
    h.doc.body.appendChild(drawerEl);
  };

  const mountButton = (idx) => {
    const host = hosts[idx];
    host.children = [];
    host.childNodes = [];
    host.appendChild(
      new h.FakeElement("button", {
        className: "selection-gap-button ng-star-inserted",
        text: "Blank 1 of 1",
        onclick() {
          // Real Catalyst toggle behavior: clicking an already-selected gap DESELECTS it!
          selectedIdx = selectedIdx === idx ? -1 : idx;
          syncSelectedClasses();
        }
      })
    );
  };

  for (let i = 0; i < expected.length; i++) {
    const host = new h.FakeElement("ef-gapfill-item", { className: "paragraph ng-star-inserted" });
    hosts.push(host);
    mountButton(i);
    task.appendChild(host);
  }
  h.doc.body.appendChild(task);
  h.doc.body.appendChild(nextBtn);
  renderDrawer(); // Persistent drawer already mounted before clicking any gap!

  const tStart = Date.now();
  const res = await h.dispatchCommand({ action: "solve_gaps" });
  const elapsed = Date.now() - tStart;
  assert.equal(res.success, true, `persistent-drawer toggle solve_gaps failed: ${res.message}`);
  assert.equal(solvedIdx.size, 2);
  assert.equal(nextBtn.disabled, false);
  assert.ok(elapsed < 4000, `expected fast completion (<4s), took ${elapsed}ms`);
});

test("executeDialogue does not fight itself by calling v.play() and clicking toggle Play button in the same tick", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const nav = new h.FakeElement("ef-activity-navigator");
  nav.appendChild(new h.FakeElement("div", { className: "wp selected", text: "Activity 1 of 1, 0% complete" }));
  nav.appendChild(new h.FakeElement("div", { className: "wp", text: "Step summary" }));
  h.doc.body.appendChild(nav);

  const host = new h.FakeElement("ef-stimulus-driven-tasks");
  const vid = new h.FakeElement("video");
  vid.paused = true;
  vid.ended = false;
  vid.duration = 57.76;
  vid.currentTime = 0;
  let playCalls = 0;
  let toggleClicks = 0;
  vid.play = () => {
    playCalls++;
    vid.paused = false;
    // Simulate video reaching cue at 1.01s and mounting turn options if NOT immediately paused by toggle click!
    setTimeout(() => {
      if (!vid.paused) {
        vid.paused = true;
        vid.currentTime = 1.01;
        const tapTask = new h.FakeElement("ef-multiple-choice-tap-task");
        const nextBtn = new h.FakeElement("button", {
          className: "next-task-button",
          text: "Next",
          disabled: true,
          onclick() {
            if (!this.disabled) {
              h.doc.body.children = [];
              h.doc.body.childNodes = [];
              const sum = new h.FakeElement("ef-end-of-activity-summary", {
                text: "Correct answers: 1 / 1 Activity: Passed"
              });
              sum.appendChild(new h.FakeElement("button", { text: "Next" }));
              h.doc.body.appendChild(sum);
            }
          }
        });
        const opt = new h.FakeElement("button", {
          className: "option-button not-assessed",
          text: "What are you reading?",
          onclick() {
            opt.classList.add("correct");
            nextBtn.disabled = false;
          }
        });
        tapTask.appendChild(opt);
        host.appendChild(tapTask);
        h.doc.body.appendChild(nextBtn);
      }
    }, 120);
    return Promise.resolve();
  };
  host.appendChild(vid);

  // Toggle Play/Pause button whose aria-label still reads "Play video" right before Angular updates it
  const playToggleBtn = new h.FakeElement("button", {
    className: "btn",
    attrs: { "aria-label": "Play video" },
    text: "Play video",
    onclick() {
      toggleClicks++;
      vid.paused = !vid.paused;
    }
  });
  host.appendChild(playToggleBtn);
  h.doc.body.appendChild(host);

  const res = await h.dispatchCommand({ action: "dialogue", target: "" });
  assert.equal(res.success, true, `dialogue play/pause race failed: ${res.message || res.error}`);
  assert.equal(playCalls, 1, "v.play() should start the video once");
  assert.equal(toggleClicks, 0, "must NOT click toggle Play button in the same tick as v.play()");
  assert.ok(vid.playbackRate >= 4, "video playbackRate should be accelerated to 4x");
});

test("executeAutoNext waits for delayed Next unlock after clicking presentation audio-btn controls", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let advanced = false;
  const nextBtn = new h.FakeElement("button", {
    className: "next-task-button",
    text: "Next",
    disabled: true,
    onclick() {
      if (!this.disabled) {
        advanced = true;
      }
    }
  });
  h.doc.body.appendChild(
    new h.FakeElement("button", {
      className: "audio-btn",
      text: "Play audio Example sentence",
      onclick() {
        // Simulate Catalyst's in-memory audio clip unlocking Next ~650ms after clicking Play audio
        setTimeout(() => {
          nextBtn.disabled = false;
        }, 650);
      }
    })
  );
  h.doc.body.appendChild(nextBtn);

  const res = await h.dispatchCommand({ action: "next", amount: 1 });
  assert.equal(res.success, true, `delayed audio-btn card failed to advance: ${res.error || res.message}`);
  assert.equal(advanced, true, "must poll until Next unlocks and click it");
});

test("executeEssay reads .word-count-msg minimum (e.g. Write 150+ words) and scales essay length accordingly", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  let submitted = false;
  const wcWrap = new h.FakeElement("ef-writing-challenge-input");
  const ta = new h.FakeElement("textarea", { className: "mat-mdc-input-element textarea" });
  const nextBtn = new h.FakeElement("button", {
    className: "multi-stage-main-next-task-button",
    text: "Next",
    disabled: true,
    onclick() {
      if (!this.disabled) submitted = true;
    }
  });
  ta.addEventListener("input", () => {
    const wc = String(ta.value || "").trim().split(/\s+/).filter(Boolean).length;
    if (wc >= 150) nextBtn.disabled = false;
  });
  wcWrap.appendChild(ta);
  const counter = new h.FakeElement("div", { className: "word-counter" });
  counter.appendChild(new h.FakeElement("span", { className: "word-count-msg", text: "Write 150+ words" }));
  wcWrap.appendChild(counter);
  h.doc.body.appendChild(wcWrap);
  h.doc.body.appendChild(nextBtn);

  const res = await h.dispatchCommand({ action: "essay", target: "auto" });
  assert.equal(res.success, true, `150+ word essay failed: ${res.error || res.message}`);
  assert.ok(res.wordCount >= 165, `expected >=165 words for 150+ requirement, got ${res.wordCount}`);
  assert.equal(submitted, true, "must click unlocked multi-stage-main-next-task-button");
});

test("autopilot --humanize supports fast/normal/slow levels, smooth scroll, char-by-char essay typing, natural video speed, >50% step skip, and 3x noise avatar unlock", async () => {
  const h = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  const { parseHumanizeSpec } = h.win.__efekta;

  assert.equal(parseHumanizeSpec("40 speak"), null);
  assert.equal(parseHumanizeSpec("--humanize").level, "normal");
  assert.equal(parseHumanizeSpec("--humanize=fast").level, "fast");
  assert.equal(parseHumanizeSpec("40 speak --humanize slow").level, "slow");
  assert.equal(parseHumanizeSpec("humanize:normal").videoRate, 1.25);
  assert.equal(parseHumanizeSpec("humanize:slow").videoRate, 1.0);
  assert.equal(parseHumanizeSpec("humanize:fast").videoRate, 1.5);

  // Speed up timers cleanly in unit test while exercising 100% of humanized code paths
  h.win.__efekta.state.humanizeTimeScale = 0.004;

  // Scenario 1: Reading card (scrollable) -> Video stage (no instant seek to duration) -> Essay (char-by-char typing!)
  let stage = 0;
  let videoPlayedRate = 0;
  let videoJumpedBeforePlay = false;
  let essayInputEvents = 0;
  let essaySubmitted = false;

  const renderStage = () => {
    h.doc.body.children = [];
    h.doc.body.childNodes = [];
    if (stage === 0) {
      const panel = new h.FakeElement("div", {
        className: "scrollable-panel",
        scrollHeight: 800,
        clientHeight: 300,
        text: "This is a reading presentation card explaining paired comparatives in detail."
      });
      const nextBtn = new h.FakeElement("button", {
        className: "next-task-button",
        text: "Next",
        disabled: true,
        onclick() {
          if (!this.disabled) {
            stage = 1;
            renderStage();
          }
        }
      });
      panel.addEventListener("scroll", () => {
        if (panel.scrollTop >= 450) nextBtn.disabled = false;
      });
      h.doc.body.appendChild(panel);
      h.doc.body.appendChild(nextBtn);
    } else if (stage === 1) {
      const vid = new h.FakeElement("video");
      vid.duration = 20;
      vid.currentTime = 0;
      vid.paused = true;
      vid.ended = false;
      const nextBtn = new h.FakeElement("button", {
        className: "next-task-button",
        text: "Next",
        disabled: true,
        onclick() {
          if (!this.disabled) {
            stage = 2;
            renderStage();
          }
        }
      });
      vid.play = () => {
        if (vid.currentTime > 1) videoJumpedBeforePlay = true;
        videoPlayedRate = vid.playbackRate;
        vid.paused = false;
        setTimeout(() => {
          vid.currentTime = vid.duration;
          vid.ended = true;
          nextBtn.disabled = false;
        }, 40);
        return Promise.resolve();
      };
      h.doc.body.appendChild(vid);
      h.doc.body.appendChild(nextBtn);
    } else if (stage === 2) {
      const wcWrap = new h.FakeElement("ef-writing-challenge-input");
      const ta = new h.FakeElement("textarea", { className: "mat-mdc-input-element textarea" });
      const nextBtn = new h.FakeElement("button", {
        className: "multi-stage-main-next-task-button",
        text: "Next",
        disabled: true,
        onclick() {
          if (!this.disabled) {
            essaySubmitted = true;
            stage = 3;
            renderStage();
          }
        }
      });
      ta.addEventListener("input", () => {
        essayInputEvents++;
        const wc = String(ta.value || "").trim().split(/\s+/).filter(Boolean).length;
        if (wc >= 80) nextBtn.disabled = false;
      });
      wcWrap.appendChild(ta);
      h.doc.body.appendChild(wcWrap);
      h.doc.body.appendChild(nextBtn);
    } else if (stage === 3) {
      // >50% step-planner must STILL skip directly to Step summary under --humanize
      const nav = new h.FakeElement("ef-activity-navigator");
      nav.appendChild(new h.FakeElement("div", { className: "wp", text: "Activity 1 of 3, 100% complete" }));
      nav.appendChild(new h.FakeElement("div", { className: "wp", text: "Activity 2 of 3, 100% complete" }));
      nav.appendChild(new h.FakeElement("div", { className: "wp selected", text: "Activity 3 of 3, 0% complete" }));
      nav.appendChild(
        new h.FakeElement("div", {
          className: "wp",
          text: "Step summary",
          onclick() {
            stage = 4;
            renderStage();
          }
        })
      );
      h.doc.body.appendChild(nav);
      h.doc.body.appendChild(new h.FakeElement("button", { className: "option-button not-assessed", text: "Choice A" }));
      h.doc.body.appendChild(new h.FakeElement("button", { className: "option-button not-assessed", text: "Choice B" }));
    } else {
      // Completed lesson overview (all steps completed)
      h.doc.body.appendChild(new h.FakeElement("ef-lesson-overview-step", { className: "completed", text: "Step 1 completed" }));
      h.doc.body.appendChild(new h.FakeElement("button", { className: "primary", text: "Return to unit overview" }));
    }
  };

  renderStage();
  const res = await h.dispatchCommand({ action: "autopilot", target: "20 --humanize=slow" });
  assert.equal(res.success, true, `humanized autopilot failed: ${res.message || res.error}`);
  assert.equal(res.humanize, "slow");
  assert.equal(res.stoppedAt, "lesson_completed");
  assert.equal(h.win.__efekta.state.humanize, null, "humanize state MUST be cleared in finally");
  assert.equal(videoJumpedBeforePlay, false, "humanize must NEVER seek passive video straight to duration");
  assert.equal(videoPlayedRate, 1.0, "slow humanize profile must play video at 1.0x");
  assert.equal(essaySubmitted, true, "humanized essay must submit cleanly");
  assert.ok(essayInputEvents > 80, `expected char-by-char typing (>80 input events), got ${essayInputEvents}`);
  assert.ok(h.win.__efekta.state.humanizeStats.smoothScrolls >= 1, "expected smooth reading scroll");
  assert.ok(h.win.__efekta.state.humanizeStats.pauses >= 3, "expected human pauses recorded");
  assert.ok(
    res.steps.some((s) => s.includes("step-planner: step already passable")),
    ">50% step-planner skip must stay active under --humanize"
  );

  // Scenario 2: Avatar dialogue under --humanize keeps 3x noise unlock (0 TTS calls) AND uses 1.25x (not 4x) video speed
  const hAv = loadContentHarness("https://lesson-player.study.better.efekta.com/?product=gap-b2s");
  hAv.win.__efekta.state.humanizeTimeScale = 0.004;
  let ttsCalls = 0;
  let noisePrepared = 0;
  let micClicks = 0;
  let tapUnlocked = false;
  let seenVideoRate = 0;

  hAv.setRuntimeHook((msg) => {
    if (msg && msg.type === "SYNTH_TTS_B64") {
      ttsCalls++;
      return { ok: true, b64: "AAAA" };
    }
    return undefined;
  });

  const host = new hAv.FakeElement("ef-stimulus-driven-tasks");
  const avVid = new hAv.FakeElement("video");
  avVid.duration = 25;
  avVid.currentTime = 0;
  avVid.paused = true;
  avVid.ended = false;
  let avDone = false;

  const renderAvatarTurn = () => {
    host.children = [];
    host.childNodes = [];
    host.appendChild(avVid);
    if (avDone) {
      hAv.doc.body.children = [];
      hAv.doc.body.childNodes = [];
      const sum = new hAv.FakeElement("ef-end-of-activity-summary", { text: "Correct answers: 1 / 1 Activity: Passed" });
      sum.appendChild(new hAv.FakeElement("button", { text: "Next" }));
      hAv.doc.body.appendChild(sum);
      return;
    }
    const task = new hAv.FakeElement(tapUnlocked ? "ef-multiple-choice-tap-task" : "ef-multiple-choice-speech-task");
    const nextBtn = new hAv.FakeElement("button", {
      className: "next-task-button",
      text: "Next",
      disabled: true,
      onclick() {
        if (!this.disabled) {
          avDone = true;
          renderAvatarTurn();
        }
      }
    });
    const opt = new hAv.FakeElement(tapUnlocked ? "button" : "ef-multiple-choice-speech-task-response-option", {
      className: tapUnlocked ? "option-button not-assessed" : "response-option",
      text: "A: Sounds great!",
      onclick() {
        if (!tapUnlocked) return;
        this.classList.add("correct");
        nextBtn.disabled = false;
      }
    });
    task.appendChild(opt);
    if (!tapUnlocked) {
      const ctrl = new hAv.FakeElement("div", { className: "speech-action-control" });
      ctrl.appendChild(
        new hAv.FakeElement("button", {
          className: "audio-recorder-btn",
          attrs: { "aria-label": "Start recording", "data-qa": "audio-record-or-play" },
          onclick() {
            micClicks++;
            ctrl.classList.add("incorrect");
            if (micClicks >= 3) {
              tapUnlocked = true;
              renderAvatarTurn();
            }
          }
        })
      );
      task.appendChild(ctrl);
    }
    host.appendChild(task);
    hAv.doc.body.children = [];
    hAv.doc.body.childNodes = [];
    hAv.doc.body.appendChild(host);
    hAv.doc.body.appendChild(nextBtn);
  };

  avVid.play = () => {
    seenVideoRate = avVid.playbackRate;
    avVid.paused = false;
    setTimeout(() => {
      avVid.paused = true;
      avVid.currentTime = 2;
      renderAvatarTurn();
    }, 30);
    return Promise.resolve();
  };

  let avSession = null;
  hAv.doc.addEventListener("efekta:in", (ev) => {
    const req = JSON.parse(ev.detail);
    let reply = { reqId: req.reqId, ok: true };
    if (req.type === "prepareTone") {
      noisePrepared++;
      reply = { reqId: req.reqId, ok: true, source: "fallback-tone", durationMs: 250 };
    } else if (req.type === "arm") {
      avSession = null;
      reply = { reqId: req.reqId, ok: true, id: 1 };
    } else if (req.type === "click") {
      const t = hAv.doc.querySelector(req.selector);
      if (t) t.click();
      avSession = { stoppedByPage: true, playEndedAt: Date.now() };
      reply = { reqId: req.reqId, ok: true };
    } else if (req.type === "status") {
      reply = { reqId: req.reqId, ok: true, session: avSession };
    } else if (req.type === "disarm") {
      avSession = null;
      reply = { reqId: req.reqId, ok: true };
    }
    hAv.doc.dispatchEvent({ type: "efekta:out", detail: JSON.stringify(reply) });
  });

  host.appendChild(avVid);
  hAv.doc.body.appendChild(host);

  const avRes = await hAv.dispatchCommand({ action: "autopilot", target: "8 --humanize" });
  assert.equal(avRes.success, true, `humanized avatar dialogue failed: ${avRes.message || avRes.error}`);
  assert.equal(avRes.humanize, "normal");
  assert.equal(seenVideoRate, 1.25, "normal humanize must use 1.25x video speed instead of 4x");
  assert.equal(ttsCalls, 0, "humanized avatar dialogue must keep 3x noise unlock without TTS");
  assert.equal(micClicks, 3, "must run 3 noise bursts to unlock tap mode");
  assert.ok(noisePrepared >= 3);
});

test("scripts/build.js packages chrome and firefox targets cleanly without tests or scripts", () => {
  const os = require("node:os");
  const { execFileSync } = require("node:child_process");
  const buildScript = path.join(EXT_DIR, "scripts", "build.js");
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "efekta-ext-build-"));
  try {
    const chromeOut = path.join(tmpRoot, "chrome");
    const firefoxOut = path.join(tmpRoot, "firefox");

    execFileSync(process.execPath, [buildScript, "--target", "chrome", "--version", "v1.2.3", "--out", chromeOut]);
    const chromeManifest = JSON.parse(fs.readFileSync(path.join(chromeOut, "manifest.json"), "utf8"));
    assert.equal(chromeManifest.version, "1.2.3");
    assert.deepEqual(chromeManifest.background, { service_worker: "background.js" });
    assert.equal("browser_specific_settings" in chromeManifest, false);
    assert.equal(fs.existsSync(path.join(chromeOut, "tests")), false);
    assert.equal(fs.existsSync(path.join(chromeOut, "scripts")), false);
    for (const rel of [
      "background.js",
      "content.js",
      "injected.js",
      "popup.html",
      "popup.js",
      ...CONTENT_SCRIPT_LIST.filter((f) => f !== "content.js"),
      "icons/icon16.png",
      "icons/icon48.png",
      "icons/icon128.png"
    ]) {
      assert.equal(fs.existsSync(path.join(chromeOut, rel)), true, `missing ${rel} in chrome build`);
    }

    execFileSync(process.execPath, [buildScript, "--target", "firefox", "--version", "1.2.3", "--out", firefoxOut]);
    const ffManifest = JSON.parse(fs.readFileSync(path.join(firefoxOut, "manifest.json"), "utf8"));
    assert.equal(ffManifest.version, "1.2.3");
    assert.deepEqual(ffManifest.background, { scripts: ["background.js"] });
    assert.equal(ffManifest.browser_specific_settings.gecko.strict_min_version, "140.0");
    assert.deepEqual(ffManifest.browser_specific_settings.gecko.data_collection_permissions, {
      required: ["none"]
    });
    assert.equal(fs.existsSync(path.join(firefoxOut, "tests")), false);
    assert.equal(fs.existsSync(path.join(firefoxOut, "scripts")), false);
    assert.equal(fs.existsSync(path.join(firefoxOut, "icons", "icon128.png")), true);

    assert.throws(() => {
      execFileSync(process.execPath, [buildScript, "--target", "chrome", "--out", path.join(EXT_DIR, "bad-out")], {
        stdio: "pipe"
      });
    }, "must refuse writing output inside extension/ source directory");
    assert.throws(() => {
      execFileSync(process.execPath, [buildScript, "--target", "chrome", "--version", "1.2.x", "--out", path.join(tmpRoot, "bad-ver")], {
        stdio: "pipe"
      });
    }, "must reject invalid version string");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
