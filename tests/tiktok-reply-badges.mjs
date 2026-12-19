import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function selectorParts(selector) {
  return String(selector)
    .split(",")
    .map((group) => group.trim())
    .filter(Boolean)
    .map((group) => group.split(/\s+/).map((compound) => compound.trim()));
}

function matchesCompound(element, compound) {
  let rest = compound.trim();
  const tagMatch = rest.match(/^[a-zA-Z0-9*]+/);
  if (tagMatch) {
    if (tagMatch[0] !== "*" && element.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) {
      return false;
    }
    rest = rest.slice(tagMatch[0].length);
  }

  for (const classMatch of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
    if (!element.classList.contains(classMatch[1])) return false;
  }

  for (const attrMatch of rest.matchAll(/\[([^\]]+)\]/g)) {
    const body = attrMatch[1];
    const operator = body.match(/([~^$*|]?=)/);
    if (!operator) {
      if (element.getAttribute(body.trim()) == null) return false;
      continue;
    }
    const [rawName, rawValue] = body.split(operator[1]);
    const name = rawName.trim();
    const expected = rawValue.trim().replace(/^"|"$/g, "");
    const actual = String(element.getAttribute(name) || "");
    const matches =
      operator[1] === "=" ? actual === expected :
      operator[1] === "^=" ? actual.startsWith(expected) :
      operator[1] === "*=" ? actual.includes(expected) :
      operator[1] === "$=" ? actual.endsWith(expected) : false;
    if (!matches) return false;
  }
  return true;
}

function matchesSelector(element, selector) {
  return selectorParts(selector).some((parts) => {
    if (!matchesCompound(element, parts[parts.length - 1])) return false;
    let ancestor = element.parentElement;
    for (let index = parts.length - 2; index >= 0; index -= 1) {
      while (ancestor && !matchesCompound(ancestor, parts[index])) {
        ancestor = ancestor.parentElement;
      }
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

class FakeElement {
  constructor(tag, attributes = {}, text = "") {
    this.tagName = tag.toUpperCase();
    this.attributes = { ...attributes };
    this.ownText = text;
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.classList = {
      add: (...names) => {
        const classes = new Set(this.classes());
        names.forEach((name) => classes.add(name));
        this.attributes.class = [...classes].join(" ");
      },
      toggle: (name, force) => {
        const classes = new Set(this.classes());
        const enabled = force ?? !classes.has(name);
        if (enabled) classes.add(name);
        else classes.delete(name);
        this.attributes.class = [...classes].join(" ");
        return enabled;
      },
      contains: (name) => this.classes().includes(name),
    };
  }

  classes() {
    return String(this.attributes.class || "").split(/\s+/).filter(Boolean);
  }

  get textContent() {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    this.ownText = String(value);
    this.children = [];
  }

  get innerText() {
    return this.textContent;
  }

  get className() {
    return this.getAttribute("class") || "";
  }

  set className(value) {
    this.attributes.class = String(value);
  }

  getAttribute(name) {
    return name in this.attributes ? String(this.attributes[name]) : null;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  hasAttribute(name) {
    return name in this.attributes;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  appendChild(child) {
    return this.append(child);
  }

  insertBefore(child, before) {
    child.parentElement = this;
    const index = this.children.indexOf(before);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  addEventListener() {}

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function buildModalThread() {
  const body = new FakeElement("body");
  const list = body.append(
    new FakeElement("div", { class: "css-1ddlbdk--DivCommentListContainer" })
  );
  const item = list.append(
    new FakeElement("div", { class: "css-gpmghg--DivCommentItemContainer" })
  );

  const topContent = item.append(
    new FakeElement("div", { class: "css-1h1x1ut--DivCommentContentContainer" })
  );
  const topHeader = topContent.append(
    new FakeElement("div", { class: "css-li7ck6--DivContentContainer" })
  );
  const topLink = topHeader.append(
    new FakeElement("a", { class: "StyledUserLinkName", href: "/@top_user" })
  );
  topLink.append(new FakeElement("span", { "data-e2e": "comment-username-1" }, "top_user"));
  topContent.append(new FakeElement("p", { "data-e2e": "comment-level-1" }, "top comment"));

  // The profile-video modal keeps every expanded reply in one DivReplyContainer that is
  // a direct child of the parent comment's DivCommentItemContainer.
  const replyContainer = item.append(
    new FakeElement("div", { class: "css-1gssak5--DivReplyContainer" })
  );
  const replyContents = [];
  for (const name of ["reply_one", "reply_two"]) {
    const replyContent = replyContainer.append(
      new FakeElement("div", { class: "css-1h1x1ut--DivCommentContentContainer" })
    );
    const replyHeader = replyContent.append(
      new FakeElement("div", { class: "css-li7ck6--DivContentContainer" })
    );
    const replyLink = replyHeader.append(
      new FakeElement("a", { class: "StyledUserLinkName", href: "/@" + name })
    );
    replyLink.append(new FakeElement("span", { "data-e2e": "comment-username-2" }, name));
    replyContent.append(new FakeElement("p", { "data-e2e": "comment-level-2" }, "reply"));
    replyContents.push(replyContent);
  }

  return { body, topContent, replyContents };
}

function loadBlocker(body, observers, getBlockList = async () => []) {
  let onChanged;
  const document = {
    body,
    documentElement: { setAttribute() {} },
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    addEventListener() {},
  };
  const browser = {
    storage: {
      local: {
        get: async (key) => key === "blockList" ? { blockList: await getBlockList() } : { ...key },
        set: async () => {},
      },
      onChanged: { addListener: (listener) => { onChanged = listener; } },
    },
    runtime: { sendMessage: async () => ({}), onMessage: { addListener: () => {} } },
  };
  const context = {
    browser,
    document,
    window: { getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }) },
    Element: FakeElement,
    MutationObserver: class {
      constructor(callback) {
        observers.push(callback);
      }
      observe() {}
    },
    requestAnimationFrame: (callback) => callback(),
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    KeyboardEvent: class KeyboardEvent {},
    PointerEvent: class PointerEvent {},
    MouseEvent: class MouseEvent {},
    URL,
    URLSearchParams,
    fetch: async () => {
      throw new Error("unused");
    },
    console: { log() {}, warn() {}, error() {} },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(`${root}/content/tiktok-blocker.js`, "utf8"), context, {
    filename: "content/tiktok-blocker.js",
  });
  return (newValue) => onChanged({ blockList: { newValue } }, "local");
}

async function testModalRepliesGetTheirOwnBadge() {
  const { body, topContent, replyContents } = buildModalThread();
  const observers = [];
  loadBlocker(body, observers);
  await flush();

  const buttons = body.querySelectorAll("[data-ttbb-btn]");
  assert.equal(buttons.length, 3, "top-level comment and both replies need a badge");
  assert.deepEqual(
    buttons.map((button) => button.getAttribute("data-ttbb-btn")).sort(),
    ["reply_one", "reply_two", "top_user"],
    "each badge must carry the username of its own comment"
  );
  assert.equal(topContent.querySelectorAll("[data-ttbb-btn]").length, 1);
  for (const content of replyContents) {
    assert.equal(
      content.querySelectorAll("[data-ttbb-btn]").length,
      1,
      "a reply nested in the parent's DivCommentItemContainer needs its own badge"
    );
  }

  for (const observe of observers) observe([]);
  await flush();
  assert.equal(
    body.querySelectorAll("[data-ttbb-btn]").length,
    3,
    "re-scanning the same thread must not duplicate badges"
  );
}

async function testSharedListUpdates() {
  const { body } = buildModalThread();
  const instagram = Array.from({ length: 145 }, (_, i) => ({ platform: "instagram", username: "u" + i }));
  const selected = { platform: "tiktok", username: "reply_one" };
  let entries = [...instagram, selected];
  let reads = 0;
  const change = loadBlocker(body, [], async () => { reads++; return entries; });
  await flush();
  const marked = () => body.querySelectorAll(".ttbb-added").map((button) => button.getAttribute("data-ttbb-btn"));
  assert.deepEqual(marked(), ["reply_one"]);
  const initialReads = reads;
  entries = [...entries, { platform: "instagram", username: "top_user" }];
  change(entries);
  await flush();
  assert.equal(reads, initialReads, "an Instagram plus must not re-read storage for every TikTok badge");
  assert.equal(initialReads, 1, "all mounted badges share the first read");
  assert.deepEqual(marked(), ["reply_one"]);
  change([...instagram, { platform: "tiktok", username: "reply_two" }]);
  assert.deepEqual(marked(), ["reply_two"]);
  change(undefined);
  assert.deepEqual(marked(), []);
  assert.equal(reads, 1);
}

async function testSlowInitialRead() {
  const { body } = buildModalThread();
  let finish;
  const slow = new Promise((resolve) => { finish = resolve; });
  const change = loadBlocker(body, [], () => slow);
  change([{ platform: "tiktok", username: "reply_two" }]);
  finish([{ platform: "tiktok", username: "reply_one" }]);
  await flush();
  assert.deepEqual(body.querySelectorAll(".ttbb-added").map((button) => button.getAttribute("data-ttbb-btn")), ["reply_two"]);
}

await testModalRepliesGetTheirOwnBadge();
await testSharedListUpdates();
await testSlowInitialRead();
console.log("TikTok reply badge regression: PASS");
