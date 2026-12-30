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
    this.nodeType = 1;
    this.attributes = { ...attributes };
    this.ownText = text;
    this.children = [];
    this.parentElement = null;
    this.rect = { left: 0, top: 0, width: 40, height: 20 };
    this.listeners = new Map();
    this.style = {};
    this.classList = {
      add: (...names) => {
        const classes = new Set(String(this.attributes.class || "").split(/\s+/).filter(Boolean));
        names.forEach((name) => classes.add(name));
        this.attributes.class = [...classes].join(" ");
      },
      toggle: (name, force) => {
        const classes = new Set(String(this.attributes.class || "").split(/\s+/).filter(Boolean));
        const enabled = force ?? !classes.has(name);
        if (enabled) classes.add(name);
        else classes.delete(name);
        this.attributes.class = [...classes].join(" ");
        return enabled;
      },
      remove: (...names) => {
        const classes = new Set(String(this.attributes.class || "").split(/\s+/).filter(Boolean));
        names.forEach((name) => classes.delete(name));
        this.attributes.class = [...classes].join(" ");
      },
      contains: (name) => String(this.attributes.class || "").split(/\s+/).includes(name),
    };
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

  get offsetWidth() {
    return this.rect.width;
  }

  get isConnected() {
    return this.tagName === "BODY" || this.tagName === "HTML" || Boolean(this.parentElement?.isConnected);
  }

  get offsetHeight() {
    return this.rect.height;
  }

  get offsetLeft() {
    return this.rect.left - (this.parentElement?.rect.left || 0);
  }

  get offsetTop() {
    return this.rect.top - (this.parentElement?.rect.top || 0);
  }

  get offsetParent() {
    return this.parentElement;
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
    if (child.parentElement) {
      child.parentElement.children = child.parentElement.children.filter((item) => item !== child);
    }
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

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatchEvent(event) {
    let result;
    for (const listener of this.listeners.get(event.type) || []) {
      result = listener(event);
    }
    return result;
  }

  click() {
    return this.dispatchEvent({
      type: "click",
      preventDefault() {},
      stopPropagation() {},
    });
  }

  querySelectorAll(selector) {
    state.elementQueries += 1;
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

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentElement;
    }
    return false;
  }

  getBoundingClientRect() {
    state.rectReads += 1;
    this.rectReads = (this.rectReads || 0) + 1;
    return {
      ...this.rect,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
    };
  }
}

const state = { rectReads: 0, queryCalls: 0, elementQueries: 0 };

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function testProfileRootsDoNotAccumulateBeforeOpeningPost() {
  const body = new FakeElement("body");
  const main = body.append(new FakeElement("main"));
  const grid = main.append(new FakeElement("div"));
  const tiles = [];

  for (let index = 0; index < 20; index += 1) {
    const tile = grid.append(new FakeElement("div"));
    const link = tile.append(new FakeElement("a", { href: `/creator/p/post${index}/` }));
    const image = link.append(new FakeElement("img"));
    image.rect = { left: 0, top: 0, width: 300, height: 300 };
    tiles.push(image);
  }

  const document = {
    body,
    documentElement: { innerHTML: "" },
    cookie: "",
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    addEventListener() {},
  };
  const browser = {
    storage: {
      local: {
        get: async () => ({ blockList: [] }),
        set: async () => {},
      },
      onChanged: { addListener: () => {} },
    },
    runtime: { onMessage: { addListener() {} } },
  };

  let mutationCallback = () => {};
  const context = {
    browser,
    document,
    Element: FakeElement,
    MutationObserver: class {
      constructor(callback) {
        mutationCallback = callback;
      }
      observe() {}
    },
    requestAnimationFrame: (callback) => callback(),
    setInterval: () => 0,
    setTimeout,
    clearTimeout,
    location: { href: "https://www.instagram.com/creator/" },
    console,
  };
  context.globalThis = context;
  context.window = {
    setTimeout,
    clearTimeout,
    innerHeight: 1000,
    innerWidth: 1000,
    localStorage: null,
  };

  vm.runInNewContext(fs.readFileSync(`${root}/content/blocker.js`, "utf8"), context, {
    filename: "content/blocker.js",
  });
  await flush();

  for (const image of tiles) {
    mutationCallback([{ addedNodes: [image], removedNodes: [] }]);
  }
  await new Promise((resolve) => setTimeout(resolve, 450));

  const dialog = body.append(new FakeElement("div", { role: "dialog" }));
  const article = dialog.append(new FakeElement("article"));
  const comment = article.append(new FakeElement("li"));
  const avatarLink = comment.append(new FakeElement("a", { href: "/commenter/" }));
  const avatar = avatarLink.append(new FakeElement("img"));
  avatar.rect = { left: 10, top: 10, width: 32, height: 32 };
  comment.append(new FakeElement("span", {}, "Reply"));

  const beforeOpen = state.elementQueries;
  mutationCallback([{ addedNodes: [dialog], removedNodes: [] }]);
  await new Promise((resolve) => setTimeout(resolve, 450));
  const rootsScanned = state.elementQueries - beforeOpen;

  assert.ok(
    rootsScanned < 100,
    `opening a post after browsing a profile must not rescan stale profile roots (${rootsScanned} subtree queries)`
  );
}

async function testPostDialogLikesCountDoesNotHideCommentBadges() {
  const body = new FakeElement("body");

  function appendCommentRow(dialog, username, top) {
    const list = dialog.append(new FakeElement("ul"));
    list.rect = { left: 520, top: 90, width: 440, height: 400 };
    const row = list.append(new FakeElement("li"));
    row.rect = { left: 520, top, width: 440, height: 80 };
    const avatarLink = row.append(new FakeElement("a", { href: `/${username}/` }));
    avatarLink.rect = { left: 530, top: top + 10, width: 32, height: 32 };
    const avatar = avatarLink.append(new FakeElement("img", { alt: `${username}'s profile picture` }));
    avatar.rect = { left: 530, top: top + 10, width: 32, height: 32 };
    const author = row.append(new FakeElement("a", { href: `/${username}/` }, username));
    author.rect = { left: 580, top: top + 12, width: 140, height: 20 };
    row.append(new FakeElement("span", {}, "Reply"));
    return row;
  }

  function appendDialog({ heading = null, leadingText = "" } = {}) {
    const dialog = body.append(new FakeElement("div", { role: "dialog" }));
    dialog.rect = { left: 0, top: 0, width: 960, height: 800 };
    if (leadingText) dialog.ownText = leadingText;
    if (heading) {
      const node = heading.tag === "h2"
        ? dialog.append(new FakeElement("h2", {}, heading.text))
        : dialog.append(new FakeElement(heading.tag, { role: "heading" }, heading.text));
      node.rect = { left: 580, top: 20, width: 180, height: 20 };
    }
    dialog.append(new FakeElement("button", {}, "Follow"));
    return dialog;
  }

  // Live report: the fullscreen post dialog shows the like count and a Follow
  // button within the first 240 characters of its text. That is still a post,
  // not the likes dialog.
  const postDialog = appendDialog({
    heading: { tag: "h3", text: "kicker_amateureVerified" },
    leadingText: "10.5K likes\nFollow\n",
  });
  appendCommentRow(postDialog, "post_commenter_one", 100);
  appendCommentRow(postDialog, "post_commenter_two", 190);

  // A real likes dialog exposes its title as a heading ...
  const headingLikesDialog = appendDialog({ heading: { tag: "h2", text: "Likes" } });
  appendCommentRow(headingLikesDialog, "liker_in_heading_dialog_one", 100);
  appendCommentRow(headingLikesDialog, "liker_in_heading_dialog_two", 190);

  // ... or, without a heading, as the leading title line.
  const textLikesDialog = appendDialog({ leadingText: "Likes\n" });
  appendCommentRow(textLikesDialog, "liker_in_text_dialog_one", 100);
  appendCommentRow(textLikesDialog, "liker_in_text_dialog_two", 190);

  const headinglessPostDialog = appendDialog({ leadingText: "10.5K likes\nFollow\n" });
  appendCommentRow(headinglessPostDialog, "headingless_post_commenter_one", 100);
  appendCommentRow(headinglessPostDialog, "headingless_post_commenter_two", 190);

  const document = {
    body,
    documentElement: { innerHTML: "" },
    cookie: "",
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    addEventListener() {},
  };
  const browser = {
    storage: {
      local: {
        get: async () => ({ blockList: [] }),
        set: async () => {},
      },
      onChanged: { addListener: () => {} },
    },
    runtime: { onMessage: { addListener: () => {} } },
  };
  const context = {
    browser,
    document,
    Element: FakeElement,
    MutationObserver: class {
      observe() {}
    },
    requestAnimationFrame: (callback) => callback(),
    setTimeout,
    clearTimeout,
    location: { href: "https://www.instagram.com/p/DhDISZGND-G/" },
    console,
  };
  context.globalThis = context;
  context.window = {
    setTimeout,
    clearTimeout,
    innerHeight: 1000,
    innerWidth: 1280,
    localStorage: null,
  };

  vm.runInNewContext(fs.readFileSync(`${root}/content/blocker.js`, "utf8"), context, {
    filename: "content/blocker.js",
  });
  await flush();
  context.__SMB_IG_FORCE_SCAN__();

  const badgeFor = (username) =>
    body.querySelector(`.igbb-comment-floating[data-igbb-btn="${username}"]`);

  assert.ok(badgeFor("post_commenter_one") && badgeFor("post_commenter_two"),
    "a post like count plus Follow button must not classify the post dialog as likes");
  assert.ok(
    badgeFor("headingless_post_commenter_one") && badgeFor("headingless_post_commenter_two"),
    "a like count in dialog text must not hide comment badges when no heading exists"
  );
  assert.equal(
    badgeFor("liker_in_heading_dialog_one") || badgeFor("liker_in_heading_dialog_two"), null,
    "a likes dialog titled by its heading must still be skipped by the comment scanner"
  );
  assert.equal(
    badgeFor("liker_in_text_dialog_one") || badgeFor("liker_in_text_dialog_two"), null,
    "a heading-less likes dialog starting with its title must still be skipped"
  );
  console.log("Instagram post dialog classification regression: PASS");
}

async function run() {
  const body = new FakeElement("body");
  const article = body.append(new FakeElement("main"));
  const documentEvents = new Map();
  const observed = new Set();
  let intersect;
  const buttons = [];
  const postHeader = article.append(new FakeElement("div"));
  const postAvatar = postHeader.append(new FakeElement("a", { href: "/zdfheute/" }));
  postAvatar.rect = { left: 10, top: 0, width: 32, height: 32 };
  postAvatar.append(new FakeElement("img"));
  postHeader.setAttribute("data-igbb-processed", "1");
  postHeader.append(
    new FakeElement("button", { class: "igbb-add-btn", "data-igbb-btn": "zdfheute" })
  );
  for (let index = 0; index < 300; index += 1) {
    const row = article.append(new FakeElement("div"));
    row.rect = { left: 0, top: index * 100, width: 500, height: index === 0 ? 320 : 80 };
    if (index === 0) row.setAttribute("data-igbb-processed", "1");
    const avatar = row.append(new FakeElement("a", { href: `/user${index}/` }));
    avatar.rect = { left: 10, top: index * 100, width: 32, height: 32 };
    const avatarImage = avatar.append(new FakeElement("img"));
    avatarImage.rect = { left: 10, top: index * 100, width: 32, height: 32 };
    const author = row.append(new FakeElement("a", { href: `/user${index}/` }, `user${index}`));
    author.rect = { left: 50, top: index * 100, width: 90, height: 20 };
    if (index === 0) {
      row.append(
        new FakeElement("button", {
          class: "igbb-add-btn",
          "data-igbb-btn": "user0",
        })
      );
    }
    if (index >= 10) {
      row.append(new FakeElement("a", { href: `/p/test/c/${index}/` }));
    }
    row.append(new FakeElement("span", {}, "Reply"));
  }

  const document = {
    body,
    documentElement: { innerHTML: "" },
    cookie: "",
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll(selector) {
      state.queryCalls += 1;
      return body.querySelectorAll(selector);
    },
    querySelector(selector) {
      return body.querySelector(selector);
    },
    addEventListener(type, handler) { documentEvents.set(type, handler); },
  };

  assert.equal(document.querySelectorAll('a[href^="/"] img').length, 301);
  assert.equal(document.querySelectorAll("span").length, 300);

  const storageListeners = [];
  let blockList = Array.from({ length: 145 }, (_, index) => ({
    platform: "instagram", username: "user" + (100 + index),
  }));
  let storageGets = 0;
  let storageSets = 0;
  const browser = {
    storage: {
      local: {
        get: async () => {
          storageGets += 1;
          return { blockList };
        },
        set: async (items) => {
          storageSets += 1;
          const oldValue = blockList;
          blockList = items.blockList;
          for (const listener of storageListeners) {
            listener({ blockList: { oldValue, newValue: blockList } }, "local");
          }
        },
      },
      onChanged: { addListener: (listener) => storageListeners.push(listener) },
    },
    runtime: { onMessage: { addListener() {} }, async sendMessage(message) {
      assert.ok(["block-list-mutate", "block-list-add-many"].includes(message.type));
      const entries = (await browser.storage.local.get()).blockList;
      const matches = e => e.platform === message.platform && e.username === message.username;
      let next;
      if (message.type === "block-list-add-many") {
        const existing = new Set(entries.filter(e => e.platform === message.platform).map(e => e.username));
        next = [...entries, ...message.usernames.filter(username => !existing.has(username)).map(username => ({ platform: message.platform, username }))];
      } else if (message.operation === "add") {
        next = entries.some(matches) ? entries : [...entries, { platform: message.platform, username: message.username }];
      } else {
        next = entries.filter(e => !matches(e));
      }
      await browser.storage.local.set({blockList: next});
      return next;
    } },
  };

  let mutationCallback = () => {};
  const context = {
    browser,
    document,
    Element: FakeElement,
    IntersectionObserver: class {
      constructor(callback) {
        intersect = (target, isIntersecting) => {
          assert.ok(observed.has(target), "the row badge must still be tracked");
          callback([{ target, isIntersecting, boundingClientRect: target.getBoundingClientRect() }]);
        };
      }
      observe(target) { observed.add(target); }
      unobserve(target) { observed.delete(target); }
      disconnect() { observed.clear(); }
    },
    MutationObserver: class {
      constructor(callback) {
        mutationCallback = callback;
      }
      observe() {}
    },
    requestAnimationFrame: (callback) => callback(),
    setInterval: () => 0,
    setTimeout,
    clearTimeout,
    location: { href: "https://www.instagram.com/p/example/" },
    console,
  };
  context.globalThis = context;
  context.window = {
    setTimeout,
    clearTimeout,
    innerHeight: 1000,
    innerWidth: 1000,
    localStorage: null,
  };

  vm.runInNewContext(fs.readFileSync(`${root}/content/blocker.js`, "utf8"), context, {
    filename: "content/blocker.js",
  });
  await flush();
  const pageObserver = mutationCallback;

  for (const button of body.querySelectorAll(".igbb-add-btn")) buttons.push(button);
  if (buttons.length !== 300) console.warn("TEST DIAGNOSTIC", document.documentElement.attributes, "mounted", buttons.length);
  assert.equal(
    buttons.length,
    300,
    "one plus button should be mounted per comment: " +
      buttons.map((button) => button.getAttribute("data-igbb-btn")).join(",")
  );
  assert.equal(
    buttons.some((button) => button.getAttribute("data-igbb-btn") === "zdfheute"),
    false,
    "a stale post-header button must be removed"
  );
  assert.equal(buttons[0].classList.contains("igbb-under-avatar"), true);
  // Two comment scanners may choose different wrappers around the SAME avatar.
  // This must NOT mount an extra + badge, even if the wrappers differ.
  const originalMedia = article.querySelector('a[href="/user1/"] img');
  const otherWrapper = article.append(new FakeElement("div"));
  const duplicateResult = context.__SMB_IG_TEST_HELPERS__.mountCommentButton(
    otherWrapper, "user1", { media: originalMedia, link: originalMedia.parentElement, href: "/user1/" }
  );
  assert.equal(duplicateResult, false, "same avatar must not receive a second badge");
  assert.equal(body.querySelectorAll(".igbb-add-btn").length, 300);
  // A second independent comment by the same username should still get a badge.
  const repeated = article.append(new FakeElement("div"));
  const repeatedLink = repeated.append(new FakeElement("a", { href: "/user1/" }));
  const repeatedImage = repeatedLink.append(new FakeElement("img"));
  repeatedImage.rect = { left: 12, top: 40000, width: 32, height: 32 };
  repeated.append(new FakeElement("a", { href: "/user1/" }, "user1"));
  const distinctResult = context.__SMB_IG_TEST_HELPERS__.mountCommentButton(
    repeated, "user1", { media: repeatedImage, link: repeatedLink, href: "/user1/" }
  );
  assert.equal(distinctResult, true, "a separate comment may receive its own badge");
  assert.equal(body.querySelectorAll(".igbb-add-btn").length, 301);
  repeated.remove();
  otherWrapper.remove();
  assert.ok(storageGets <= 3, `button mounting must not read storage per comment (${storageGets} reads)`);

  const readsAfterMount = storageGets;
  assert.equal(buttons.filter(button => button.textContent === "✓").length, 145);
  await buttons[0].click();
  const beforeCheckmark = state.rectReads;
  pageObserver([{
    target: buttons[0],
    removedNodes: [{ nodeType: 3, nodeValue: "+" }],
    addedNodes: [{ nodeType: 3, nodeValue: "✓" }],
  }]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(state.rectReads - beforeCheckmark, 0, "changing a badge label must not remeasure comment rows");
  assert.equal(storageSets, 1);
  assert.equal(
    storageGets,
    readsAfterMount + 1,
    "a plus click must read the authoritative list exactly once in the background"
  );
  assert.equal(buttons[0].textContent, "✓");
  assert.equal(buttons[1].textContent, "+");

  const beforeScroll = state.rectReads;
  documentEvents.get("scroll")();
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.ok(state.rectReads - beforeScroll < 40,
    `scrolling must not remeasure 300 static rows (${state.rectReads - beforeScroll} reads)`);
  intersect(buttons[0], false);
  assert.ok(buttons[0].classList.contains("igbb-outside-view"));
  intersect(buttons[0], true);
  assert.ok(!buttons[0].hidden && !buttons[0].classList.contains("igbb-outside-view"));
  assert.equal(buttons[0].textContent, "✓");

  const firstScrollBadge = buttons[4];
  const firstRow = firstScrollBadge.parentElement;
  const avatarBeforeReuse = firstRow.querySelector('a[href="/user4/"] img').parentElement;
  avatarBeforeReuse.setAttribute("href", "/reused_comment/");
  await firstScrollBadge.click();
  assert.equal(storageSets, 1, "a click on a recycled row must never mark the former account");
  pageObserver([{ type: "attributes", attributeName: "href", target: avatarBeforeReuse }]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(firstRow.querySelector('[data-igbb-btn="reused_comment"]'), "a recycled avatar follows its current link");
  assert.ok(!firstScrollBadge.isConnected);
  avatarBeforeReuse.removeAttribute("href");
  pageObserver([{ type: "attributes", attributeName: "href", target: avatarBeforeReuse }]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(!firstRow.querySelector('[data-igbb-btn="reused_comment"]'));
  avatarBeforeReuse.setAttribute("href", "/after_placeholder/");
  pageObserver([{ type: "attributes", attributeName: "href", target: avatarBeforeReuse }]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(firstRow.querySelector('[data-igbb-btn="after_placeholder"]'), "restore the badge after a temporary blank comment link");

  const readsAfterClick = storageGets;
  storageListeners[0]({ blockList: { oldValue: blockList, newValue: blockList } }, "local");
  assert.equal(storageGets, readsAfterClick, "storage change sync must not reread the list");

  const normalSend = browser.runtime.sendMessage;
  let finishEdit;
  browser.runtime.sendMessage = () => new Promise(resolve => { finishEdit = resolve; });
  const delayedAdd = buttons[1].click();
  await flush();
  assert.equal(buttons[1].textContent, "…", "a pending write should be visible before the background replies");
  assert.equal(buttons[1].disabled, true);
  assert.ok(!buttons[2].disabled, "other rows stay interactive");
  finishEdit(null);
  await delayedAdd;
  assert.equal(buttons[1].textContent, "+", "a failed write must not claim that the user is marked");
  assert.equal(buttons[1].disabled, false);

  const retry = buttons[1].click();
  await flush();
  const saved = [...blockList, { platform: "instagram", username: "user1" }];
  const newer = [...saved, { platform: "instagram", username: "user2" }];
  storageListeners[0]({ blockList: { newValue: saved } }, "local");
  storageListeners[0]({ blockList: { newValue: newer } }, "local");
  blockList = newer;
  finishEdit(saved);
  await retry;
  assert.equal(buttons[1].textContent, "✓");
  assert.equal(buttons[2].textContent, "✓", "a late reply cannot erase a newer selection");
  browser.runtime.sendMessage = normalSend;

  article.setAttribute("role", "dialog");
  const firstAvatar = article.querySelector('a[href="/user0/"] img');
  const readsOnFirst = firstAvatar.rectReads;
  const addedRow = article.append(new FakeElement("div"));
  const addedLink = addedRow.append(new FakeElement("a", { href: "/new_user/" }));
  const addedPhoto = addedLink.append(new FakeElement("img"));
  addedPhoto.rect = { left: 10, top: 30000, width: 32, height: 32 };
  addedRow.append(new FakeElement("span", {}, "Reply"));
  pageObserver([
    { target: buttons[0], removedNodes: [{ nodeType: 3 }], addedNodes: [{ nodeType: 3 }] },
    { target: article, removedNodes: [], addedNodes: [addedRow] },
  ]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(addedRow.querySelector('[data-igbb-btn="new_user"]'), "new rows in a mixed mutation batch need a badge");
  assert.equal(firstAvatar.rectReads, readsOnFirst, "appending one complete row must not rescan older avatars");
  const lateRow = article.append(new FakeElement("div"));
  const lateLink = lateRow.append(new FakeElement("a", { href: "/late_avatar/" }));
  const latePhoto = lateLink.append(new FakeElement("img"));
  latePhoto.rect = { left: 10, top: 30100, width: 32, height: 32 };
  lateRow.append(new FakeElement("span", {}, "Reply"));
  documentEvents.get("load")({ target: addedPhoto });
  documentEvents.get("load")({ target: latePhoto });
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.ok(lateRow.querySelector('[data-igbb-btn="late_avatar"]'), "a late photo should get its badge");
  assert.equal(firstAvatar.rectReads, readsOnFirst, "loading two photos must not rescan another 300 avatars");
  article.removeAttribute("role");
  addedRow.remove();
  lateRow.remove();

  mutationCallback([]);
  const queriesBeforeIgnoredMutation = state.queryCalls;
  mutationCallback([{
    addedNodes: [
      new FakeElement("button", { class: "igbb-add-btn", "data-igbb-btn": "owned" }),
    ],
    removedNodes: [],
  }]);
  await flush();
  assert.equal(
    state.queryCalls,
    queriesBeforeIgnoredMutation,
    "extension-inserted buttons must not schedule another page scan"
  );
  const queriesBeforeBurst = state.queryCalls;
  for (let index = 0; index < 50; index += 1) {
    mutationCallback([{
      addedNodes: [new FakeElement("img")],
      removedNodes: [],
    }]);
  }
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.ok(
    state.queryCalls - queriesBeforeBurst <= 12,
    "a burst of comment mutations must coalesce into one bounded scan"
  );
  const rectReadsAfterProcessedScan = state.rectReads;
  mutationCallback([]);
  mutationCallback([]);
  assert.equal(
    state.rectReads,
    rectReadsAfterProcessedScan,
    "recurring scans must not relayout already-processed comments"
  );

  const source = fs.readFileSync(`${root}/content/blocker.js`, "utf8");
  assert.doesNotMatch(source, /setInterval\(scheduleCommentScan/);
  const badgeCSS = fs.readFileSync(`${root}/lib/comments.css`, "utf8");
  assert.match(badgeCSS, /\.igbb-likes-click-pass-through\s+\.igbb-add-btn\s*\{\s*pointer-events:\s*none/, "likes badges must not steal native likes clicks");
  assert.match(badgeCSS, /\.igbb-likes-click-pass-through:hover\s+\.igbb-add-btn/, "likes badges stay clickable on their own row");
  assert.doesNotMatch(source, /ensureBadgeLayer\(\)/, "the shared fixed badge layer stays removed");
  assert.match(source, /commentItem\.appendChild\(button\)/, "comment badges live inside their own row");
  assert.match(source, /host\.appendChild\(button\)/, "likes badges live inside their own row");
  assert.match(source, /ensureCommentAnchorRow/, "comment badges anchor to their row");
  assert.match(source, /setCommentBadgesHidden\(true\)/, "comment badges hide while a likes dialog is open");
  assert.match(badgeCSS, /\.igbb-behind-likes/, "hidden comment badges stay hidden behind the likes dialog");
  assert.match(source, /isBadgeInsideVisibleWindow/, "comment and likes badges check the visible window before they render");
  assert.match(source, /igbb-outside-view/, "comment badges outside the visible window stay hidden");
  assert.match(source, /igbb-outside-dialog/, "likes badges outside the visible dialog stay hidden");
  assert.match(source, /igbb-likes-row-anchor/, "likes badges anchor to their host row");
  assert.doesNotMatch(source, /\.classList\.add\(LIKES_PASS_THROUGH_CLASS\)/, "comment rows get no pass-through class any more");
  assert.doesNotMatch(source, /stripCommentButtonsForLikesDialog/, "the 2.13.8 strip that shifted comment badges stays removed");
  assert.match(source, /LIKES_AUTOMARK_DISABLED = false/, "likes auto-collection follows the popup setting again");
  assert.match(source, /isInLikesDialog/, "comment scans skip the likes dialog itself");
  assert.ok(
    source.indexOf("const INJECTED_ATTR") < source.indexOf("const previousRevision"),
    "update cleanup constants must exist before the previous-revision check"
  );

  // Regression for the reported Instagram screenshot: a long, multi-paragraph
  // comment must not create extra badges at empty positions in the avatar lane.
  context.__SMB_IG_FORCE_SCAN__();
  const beforeCaption = body.querySelectorAll(".igbb-add-btn").length;
  const caption = article.append(new FakeElement("div"));
  caption.rect = { left: 0, top: 200, width: 450, height: 220 };
  caption.append(new FakeElement("p", {}, "A long post caption with three paragraphs"));
  caption.append(new FakeElement("span", {}, "Reply"));
  caption.append(new FakeElement("span", {}, "More paragraphs but no avatar"));
  const textOnlyReply = caption.append(new FakeElement("div"));
  textOnlyReply.append(new FakeElement("span", {}, "Reply"));
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(
    body.querySelectorAll(".igbb-add-btn").length, beforeCaption,
    "text-only caption and reply continuation cannot create ghost + badges"
  );
  const realBadge = body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="user5"]')[0];
  assert.ok(realBadge, "visible comment avatar needs one badge");
  const avatar5 = article.querySelector('a[href="/user5/"] img');
  const previousLeft = realBadge.style.left;
  avatar5.rect = { ...avatar5.rect, left: 78 };
  context.__SMB_IG_FORCE_SCAN__();
  assert.notEqual(realBadge.style.left, previousLeft, "badge must track its own moving avatar");
  const row5 = avatar5.closest("div");
  row5.remove();
  context.__SMB_IG_FORCE_SCAN__();
  assert.ok(!observed.has(realBadge), "a deleted row must release its badge");
  assert.equal(
    body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="user5"]').length, 0,
    "removing an avatar row must also remove its badge"
  );
  assert.ok(
    body.querySelectorAll('.igbb-comment-floating').every((button) =>
      button.parentElement && button.parentElement !== body),
    "comment buttons live inside their own rows so scrolling carries them along"
  );
  const scrollingRow = article.querySelector('a[href="/user6/"] img').closest("div");
  const scrollingAvatar = scrollingRow.querySelector('a[href="/user6/"] img');
  const scrollingLink = scrollingAvatar.parentElement;
  const scrollingBadge = body.querySelector('.igbb-comment-floating[data-igbb-btn="user6"]');
  assert.ok(scrollingBadge, "a scrolling comment has its own badge");
  const localOffset = [scrollingBadge.style.left, scrollingBadge.style.top];
  for (const el of [scrollingRow, scrollingLink, scrollingAvatar]) {
    el.rect = { ...el.rect, top: el.rect.top - 143 };
  }
  context.__SMB_IG_FORCE_SCAN__();
  assert.deepEqual([scrollingBadge.style.left, scrollingBadge.style.top], localOffset,
    "a badge keeps its row-local offset when the whole row scrolls");
  caption.remove();
  const storyRow = article.append(new FakeElement("div"));
  storyRow.rect = { left: 0, top: 120, width: 450, height: 74 };
  const storyLink = storyRow.append(new FakeElement("a", { href: "/stories/alice/123456/" }));
  storyLink.rect = { left: 10, top: 120, width: 40, height: 40 };
  const storyImage = storyLink.append(new FakeElement("img"));
  storyImage.rect = { left: 14, top: 124, width: 32, height: 32 };
  storyRow.append(new FakeElement("span", {}, "Reply"));
  assert.equal(
    context.__SMB_IG_TEST_HELPERS__.mountCommentButton(storyRow, "alice", {
      link: storyLink, media: storyImage, href: "/stories/alice/123456/"
    }),
    true,
    "story ring avatar must still support one correctly anchored badge"
  );
  const storyBadge = body.querySelector('.igbb-comment-floating[data-igbb-btn="alice"]');
  assert.ok(storyBadge && storyBadge.style.left === "30px", "story-ring badge must use row-local center coordinates");
  assert.equal(storyBadge.style.top, "42px", "story-ring badge should sit below the ring in row-local coordinates");
  storyRow.remove();
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="alice"]').length, 0);

  // Screenshot regression: Instagram uses a clickable story-ring wrapper for
  // the avatar, while the profile name is a separate <a>. Prior versions only
  // searched for `a[href^="/"] img` and silently skipped the photo.
  const modal = body.append(new FakeElement("div", { role: "dialog" }));
  modal.rect = { left: 0, top: 0, width: 700, height: 350 };
  const detachedRow = modal.append(new FakeElement("li"));
  detachedRow.rect = { left: 10, top: 100, width: 450, height: 74 };
  const ring = detachedRow.append(new FakeElement("div", { role: "button" }));
  ring.rect = { left: 30, top: 100, width: 42, height: 42 };
  const ringPhoto = ring.append(new FakeElement("img", { alt: "Profile picture" }));
  ringPhoto.rect = { left: 35, top: 105, width: 32, height: 32 };
  const detachedAuthor = detachedRow.append(new FakeElement("a", { href: "/simoneemia/" }, "simoneemia"));
  detachedAuthor.rect = { left: 88, top: 107, width: 110, height: 20 };
  detachedRow.append(new FakeElement("span", {}, "Reply"));
  assert.equal(detachedRow.querySelectorAll('a[href^="/"] img').length, 0, "ring photo is NOT in a profile link");
  context.__SMB_IG_FORCE_SCAN__();
  const ringBadge = body.querySelector('.igbb-comment-floating[data-igbb-btn="simoneemia"]');
  assert.ok(ringBadge, "detached story-ring avatar must receive a badge via the normal scanner");
  assert.equal(ringBadge.style.left, "41px", "story-ring badge uses avatar center in row-local coordinates");
  assert.equal(ringBadge.style.top, "44px", "story-ring badge stays beneath its ring in row-local coordinates");
  assert.ok(ringBadge.parentElement === detachedRow, "detached story-ring badge lives inside its comment row");
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="simoneemia"]').length, 1,
    "a second scan cannot duplicate a detached story-ring badge");

  // Keep the anti-phantom fix: paragraph photos and emoji are not avatars.
  const distraction = modal.append(new FakeElement("li"));
  distraction.rect = { left: 10, top: 210, width: 450, height: 80 };
  const fakeAuthor = distraction.append(new FakeElement("a", { href: "/not_an_avatar/" }, "not_an_avatar"));
  fakeAuthor.rect = { left: 60, top: 215, width: 125, height: 20 };
  const captionPhoto = distraction.append(new FakeElement("img", { alt: "Comment image" }));
  captionPhoto.rect = { left: 260, top: 215, width: 32, height: 32 };
  distraction.append(new FakeElement("span", {}, "Reply"));
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="not_an_avatar"]').length, 0,
    "a picture inside text must not become a phantom badge");

  // The owner must be exactly one comment. Two avatar candidates in a shared
  // wrapper are ambiguous, and must never produce a shared/ghost button.
  const ambiguous = modal.append(new FakeElement("li"));
  ambiguous.rect = { left: 10, top: 230, width: 450, height: 80 };
  const twoImages = ambiguous.append(new FakeElement("div"));
  for (const offset of [0, 2]) {
    const image = twoImages.append(new FakeElement("img", { alt: "Profile picture" }));
    image.rect = { left: 30 + offset, top: 240, width: 32, height: 32 };
  }
  const ambiguousName = ambiguous.append(new FakeElement("a", { href: "/ambiguous/" }, "ambiguous"));
  ambiguousName.rect = { left: 90, top: 242, width: 90, height: 18 };
  ambiguous.append(new FakeElement("span", {}, "Reply"));
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="ambiguous"]').length, 0,
    "multiple detached photos do not qualify as one avatar");

  // Nested reply avatars must not steal the top-level author's badge.
  const parentComment = modal.append(new FakeElement("li"));
  parentComment.rect = { left: 10, top: 340, width: 450, height: 150 };
  const parentRing = parentComment.append(new FakeElement("div", { role: "button" }));
  parentRing.rect = { left: 30, top: 345, width: 42, height: 42 };
  const parentPhoto = parentRing.append(new FakeElement("img", { alt: "Profile picture" }));
  parentPhoto.rect = { left: 35, top: 350, width: 32, height: 32 };
  const parentName = parentComment.append(new FakeElement("a", { href: "/parent_story/" }, "parent_story"));
  parentName.rect = { left: 88, top: 353, width: 100, height: 18 };
  parentComment.append(new FakeElement("span", {}, "Reply"));
  const nestedReply = parentComment.append(new FakeElement("li"));
  nestedReply.rect = { left: 25, top: 412, width: 400, height: 62 };
  const childLink = nestedReply.append(new FakeElement("a", { href: "/child_user/" }));
  childLink.rect = { left: 50, top: 415, width: 32, height: 32 };
  const childPhoto = childLink.append(new FakeElement("img"));
  childPhoto.rect = { left: 50, top: 415, width: 32, height: 32 };
  const childName = nestedReply.append(new FakeElement("a", { href: "/child_user/" }, "child_user"));
  childName.rect = { left: 105, top: 420, width: 100, height: 18 };
  nestedReply.append(new FakeElement("span", {}, "Reply"));
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="parent_story"]').length, 1,
    "top-level detached story avatar must not be hidden by a nested reply");
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="child_user"]').length, 1,
    "a nested reply has its own independent button");
  parentComment.remove();

  detachedRow.remove();
  context.__SMB_IG_FORCE_SCAN__();
  assert.equal(body.querySelectorAll('.igbb-comment-floating[data-igbb-btn="simoneemia"]').length, 0,
    "detached badge disappears as soon as its comment is removed");
  modal.remove();

  // Likes auto-collect: with the setting on, a visible likes row is marked
  // once when the scanner passes it (scroll growth reuses the same DOM row).
  const likesModal = body.append(new FakeElement("div", { role: "dialog" }));
  likesModal.rect = { left: 0, top: 0, width: 700, height: 500 };
  const likesHeading = likesModal.append(new FakeElement("h2", {}, "Likes"));
  likesHeading.rect = { left: 300, top: 0, width: 80, height: 24 };
  const likesList = likesModal.append(new FakeElement("div"));
  function makeLikesRow(username, top) {
    const row = likesList.append(new FakeElement("div"));
    row.rect = { left: 0, top, width: 600, height: 56 };
    const avatarLink = row.append(new FakeElement("a", { href: `/${username}/` }));
    avatarLink.rect = { left: 10, top, width: 40, height: 40 };
    const avatar = avatarLink.append(new FakeElement("img"));
    avatar.rect = { left: 10, top, width: 40, height: 40 };
    const name = row.append(new FakeElement("a", { href: `/${username}/` }, username));
    name.rect = { left: 60, top, width: 140, height: 20 };
    const follow = row.append(new FakeElement("button", {}, "Follow"));
    follow.rect = { left: 500, top, width: 80, height: 32 };
    return row;
  }
  const firstLikesRow = makeLikesRow("liker_one", 40);
  storageListeners[0]({ instagramLikesAutoMark: { oldValue: false, newValue: true } }, "local");
  context.__SMB_IG_FORCE_SCAN__();
  await new Promise((resolve) => setTimeout(resolve, 450));
  // With the setting on, visible likers get a row-local badge and are queued
  // for the block list. Comment injections stay untouched while the dialog
  // is open.
  assert.ok(
    body.querySelector('.igbb-likes-floating[data-igbb-btn="liker_one"]'),
    "likes auto-collection adds a badge for a visible liker"
  );
  assert.ok(
    blockList.some((entry) => entry.platform === "instagram" && entry.username === "liker_one"),
    "likes auto-collection adds a visible liker to the block list"
  );
  // React can remove a foreign badge child when hovering a row. Removing the
  // badge alone must trigger a rescan of the open dialog and restore it.
  const firstLikesBadge = body.querySelector('.igbb-likes-floating[data-igbb-btn="liker_one"]');
  intersect(firstLikesBadge, false);
  assert.ok(firstLikesBadge.classList.contains("igbb-outside-dialog"));
  intersect(firstLikesBadge, true);
  assert.ok(!firstLikesBadge.hidden && !firstLikesBadge.classList.contains("igbb-outside-dialog"));
  const firstLikesHost = firstLikesBadge.parentElement;
  firstLikesBadge.remove();
  pageObserver([{ addedNodes: [], removedNodes: [firstLikesBadge], target: firstLikesHost }]);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const restoredFirstBadge = body.querySelector('.igbb-likes-floating[data-igbb-btn="liker_one"]');
  assert.ok(restoredFirstBadge, "a removed likes badge is restored while the dialog stays open");
  assert.notEqual(restoredFirstBadge, firstLikesBadge, "the restored likes badge is a fresh DOM node");
  assert.ok(!observed.has(firstLikesBadge), "repaired badges release the old node");

  const firstName = firstLikesRow.querySelectorAll("a")[1];
  const beforeAppend = firstName.rectReads;
  const secondLikesRow = makeLikesRow("liker_two", 110);
  documentEvents.get("scroll")();
  pageObserver([{ target: likesList, addedNodes: [secondLikesRow], removedNodes: [] }]);
  await new Promise((resolve) => setTimeout(resolve, 750));
  assert.equal(firstName.rectReads, beforeAppend, "appending likes must not remeasure existing rows");
  assert.ok(
    blockList.some((entry) => entry.platform === "instagram" && entry.username === "liker_two"),
    "scrolling in a likes dialog adds newly visible likers"
  );
  // Virtualized lists may recycle the same DOM row for a different account.
  // The seen marker must follow the username so the new account still gets
  // its badge and is collected.
  const recycledAvatarLink = secondLikesRow.children.find((node) =>
    node.tagName === "A" && node.textContent === ""
  );
  const recycledNameLink = secondLikesRow.children.find((node) =>
    node.tagName === "A" && node.textContent === "liker_two"
  );
  const previousBadge = secondLikesRow.querySelector('.igbb-likes-floating[data-igbb-btn="liker_two"]');
  recycledAvatarLink.setAttribute("href", "/liker_recycled/");
  recycledNameLink.setAttribute("href", "/liker_recycled/");
  recycledNameLink.ownText = "liker_recycled";
  pageObserver([{ type: "attributes", attributeName: "href", target: recycledNameLink }]);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(firstName.rectReads, beforeAppend, "recycling a likes link must not remeasure unrelated rows");
  assert.ok(!previousBadge.isConnected, "reusing a link releases its outdated click handler");
  assert.ok(
    body.querySelector('.igbb-likes-floating[data-igbb-btn="liker_recycled"]'),
    "a recycled likes row gets a badge for its new account"
  );
  assert.ok(
    blockList.some((entry) => entry.platform === "instagram" && entry.username === "liker_recycled"),
    "a recycled likes row adds its new account to the block list"
  );
  // A closed likes dialog must not pin the scanner to the first dialog.
  // Reusing the same element for a later likes view needs a fresh scan.
  likesModal.rect = { left: 0, top: -1000, width: 700, height: 0 };
  likesHeading.rect = { left: 300, top: -1000, width: 80, height: 0 };
  context.__SMB_IG_FORCE_SCAN__();
  makeLikesRow("liker_three", 180);
  likesModal.rect = { left: 0, top: 0, width: 700, height: 500 };
  likesHeading.rect = { left: 300, top: 0, width: 80, height: 24 };
  context.__SMB_IG_FORCE_SCAN__();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.ok(
    blockList.some((entry) => entry.platform === "instagram" && entry.username === "liker_three"),
    "a reopened likes dialog collects likers again"
  );
  // A different likes dialog reusing the same element must be scanned too.
  const secondLikesModal = body.append(new FakeElement("div", { role: "dialog" }));
  secondLikesModal.rect = { left: 0, top: 0, width: 700, height: 500 };
  const secondLikesHeading = secondLikesModal.append(new FakeElement("h2", {}, "Likes"));
  secondLikesHeading.rect = { left: 300, top: 0, width: 80, height: 24 };
  const secondLikesList = secondLikesModal.append(new FakeElement("div"));
  const secondRow = secondLikesList.append(new FakeElement("div"));
  secondRow.rect = { left: 0, top: 40, width: 600, height: 56 };
  const secondAvatarLink = secondRow.append(new FakeElement("a", { href: "/liker_four/" }));
  secondAvatarLink.rect = { left: 10, top: 40, width: 40, height: 40 };
  const secondAvatar = secondAvatarLink.append(new FakeElement("img"));
  secondAvatar.rect = { left: 10, top: 40, width: 40, height: 40 };
  const secondName = secondRow.append(new FakeElement("a", { href: "/liker_four/" }, "liker_four"));
  secondName.rect = { left: 60, top: 40, width: 140, height: 20 };
  const secondFollow = secondRow.append(new FakeElement("button", {}, "Follow"));
  secondFollow.rect = { left: 500, top: 40, width: 80, height: 32 };
  likesModal.rect = { left: 0, top: -1000, width: 700, height: 0 };
  likesHeading.rect = { left: 300, top: -1000, width: 80, height: 0 };
  context.__SMB_IG_FORCE_SCAN__();
  await new Promise((resolve) => setTimeout(resolve, 900));
  context.__SMB_IG_FORCE_SCAN__();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.ok(
    blockList.some((entry) => entry.platform === "instagram" && entry.username === "liker_four"),
    "switching to another likes dialog still collects likers"
  );
  secondLikesModal.remove();
  storageListeners[0]({ instagramLikesAutoMark: { oldValue: true, newValue: false } }, "local");
  likesModal.rect = { left: 0, top: 0, width: 700, height: 500 };
  likesHeading.rect = { left: 300, top: 0, width: 80, height: 24 };
  const manualLikesRow = makeLikesRow("liker_manual", 180);
  pageObserver([{ addedNodes: [manualLikesRow], removedNodes: [], target: likesList }]);
  await new Promise((resolve) => setTimeout(resolve, 450));
  const manualLikesBadge = body.querySelector('.igbb-likes-floating[data-igbb-btn="liker_manual"]');
  assert.ok(manualLikesBadge, "manual likes badges remain available with auto-collection off");
  const manualLikesHost = manualLikesBadge.parentElement;
  manualLikesBadge.remove();
  pageObserver([{ addedNodes: [], removedNodes: [manualLikesBadge], target: manualLikesHost }]);
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.ok(
    body.querySelector('.igbb-likes-floating[data-igbb-btn="liker_manual"]'),
    "manual likes badges are restored after row re-rendering without auto-collection"
  );
  assert.equal(
    blockList.some((entry) => entry.platform === "instagram" && entry.username === "liker_manual"),
    false,
    "auto-collection off must not add manually badged likers to the block list"
  );
  const manualLinks = manualLikesRow.querySelectorAll("a");
  for (const link of manualLinks) link.removeAttribute("href");
  const linkChanges = manualLinks.map(target => ({ type: "attributes", attributeName: "href", target }));
  pageObserver(linkChanges);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(!manualLikesRow.querySelector("[data-igbb-btn]"));
  for (const link of manualLinks) link.setAttribute("href", "/next_liker/");
  pageObserver(linkChanges);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(manualLikesRow.querySelector('[data-igbb-btn="next_liker"]'), "restore the badge after a temporary blank likes link");

  const delayedRow = makeLikesRow("later", 215);
  const delayedLink = delayedRow.querySelectorAll("a")[1];
  delayedLink.rect.width = 0;
  const delayedBadge = context.__SMB_IG_TEST_HELPERS__.ensureLikesButton(delayedLink, "later", likesModal);
  assert.equal(delayedBadge.hidden, true);
  const otherReads = manualLinks[1].rectReads;
  delayedLink.rect.width = 130;
  documentEvents.get("scroll")();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.ok(!delayedBadge.hidden && observed.has(delayedBadge), "a likes badge recovers when its link acquires a layout");
  assert.equal(manualLinks[1].rectReads, otherReads, "only retry likes links without a layout");
  documentEvents.get("load")({ target: delayedRow.querySelector("img") });
  await flush();
  const readsAfterPhoto = manualLinks[1].rectReads;
  delayedRow.remove();
  assert.ok(!delayedLink.isConnected, "detaching a row disconnects all its descendants");
  pageObserver([{ target: likesList, removedNodes: [delayedRow], addedNodes: [] }]);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(!observed.has(delayedBadge), "release the observer when a likes row is scrolled out of the DOM");
  assert.deepEqual([readsAfterPhoto, manualLinks[1].rectReads], [otherReads, otherReads],
    "loading an avatar and retiring a whole likes row must not remeasure unrelated names");

  // A failed request from a previous collection session must not be retried
  // after disabling and re-enabling, even while the dialog itself survives.
  const send = browser.runtime.sendMessage;
  let rejectBatch;
  browser.runtime.sendMessage = message => {
    if (message.type === "block-list-add-many" && message.usernames.includes("old_batch")) {
      return new Promise((_, reject) => { rejectBatch = reject; });
    }
    return send(message);
  };
  const oldRow = makeLikesRow("old_batch", 250);
  storageListeners[0]({ instagramLikesAutoMark: { oldValue: false, newValue: true } }, "local");
  context.__SMB_IG_FORCE_SCAN__();
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(typeof rejectBatch, "function", "visible row is queued while enabled");
  oldRow.remove();
  storageListeners[0]({ instagramLikesAutoMark: { oldValue: true, newValue: false } }, "local");
  browser.runtime.sendMessage = send;
  rejectBatch(new Error("delayed failure"));
  await flush();
  storageListeners[0]({ instagramLikesAutoMark: { oldValue: false, newValue: true } }, "local");
  makeLikesRow("current_batch", 250);
  context.__SMB_IG_FORCE_SCAN__();
  await new Promise(resolve => setTimeout(resolve, 2600));
  assert.equal(blockList.some(entry => entry.username === "current_batch"), true);
  assert.equal(blockList.some(entry => entry.username === "old_batch"), false, "cancelled batch stays cancelled");
  likesModal.remove();

  const longDialog = body.append(new FakeElement("div", { role: "dialog" }));
  const longList = [];
  for (let i = 0; i < 440; i++) {
    const host = longDialog.append(new FakeElement("div"));
    const link = host.append(new FakeElement("a", { href: `/long${i}/` }, `long${i}`));
    link.rect.top = i * 60;
    longList.push(context.__SMB_IG_TEST_HELPERS__.ensureLikesButton(link, `long${i}`, longDialog));
  }
  assert.ok(longList.every(button => button.isConnected), "returning to older likes must not lose buttons after 400 rows");
  longDialog.remove();
  pageObserver([{ target: body, removedNodes: [longDialog], addedNodes: [] }]);
  assert.ok(longList.every(button => !observed.has(button)), "removed likes dialogs release all their badges");

  // Content script repair must not create a second live observer. Loading the
  // same version is a no-op; installing a newer revision tears down the old
  // instance and reconstructs one button per remaining avatar.
  const beforeReinject = body.querySelectorAll('.igbb-comment-floating').length;
  const teardown = context.__SMB_IG_TEARDOWN__;
  assert.equal(typeof teardown, "function", "a repairable content script needs teardown");
  vm.runInNewContext(source, context, { filename: "content/blocker.js (same revision)" });
  assert.equal(context.__SMB_IG_TEARDOWN__, teardown, "same-revision injection must be a no-op");
  assert.equal(body.querySelectorAll('.igbb-comment-floating').length, beforeReinject);
  const revision = context.__SMB_IG_API_V2__;
  const oldBadges = [...observed];
  const upgraded = source.replace("const CONTENT_SCRIPT_REVISION = " + revision + ";",
    "const CONTENT_SCRIPT_REVISION = " + (revision + 1) + ";");
  vm.runInNewContext(upgraded, context, { filename: "content/blocker.js (upgrade)" });
  await flush();
  assert.equal(context.__SMB_IG_API_V2__, revision + 1, "upgraded script must initialize once");
  assert.notEqual(context.__SMB_IG_TEARDOWN__, teardown, "the newer script replaced the old instance");
  assert.ok(oldBadges.every(b => !observed.has(b)), "teardown releases all earlier observations");
  assert.equal(
    body.querySelectorAll('.igbb-comment-floating').length,
    beforeReinject,
    "repair upgrade must not double the number of visible badges"
  );

  console.log("Instagram comment performance regression: PASS");
}

if (process.argv.includes("--profile-only")) {
  await testProfileRootsDoNotAccumulateBeforeOpeningPost();
  console.log("Instagram profile performance regression: PASS");
} else {
  await run();
  await testProfileRootsDoNotAccumulateBeforeOpeningPost();
  await testPostDialogLikesCountDoesNotHideCommentBadges();
  console.log("Instagram plus performance regression: PASS");
}
