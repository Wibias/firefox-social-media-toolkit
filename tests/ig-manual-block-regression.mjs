import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function matchCompound(element, compound) {
  let rest = compound.trim();
  const tagMatch = rest.match(/^[a-zA-Z0-9*]+/);
  if (tagMatch) {
    rest = rest.slice(tagMatch[0].length);
    const tag = tagMatch[0];
    if (tag !== "*" && element.tagName.toLowerCase() !== tag.toLowerCase()) return false;
  }

  const attrs = rest.match(/\[[^\]]+\]/g) || [];
  for (const attr of attrs) {
    const body = attr.slice(1, -1);
    const eq = body.indexOf("=");
    if (eq === -1) {
      if (!(body in element.attributes)) return false;
      continue;
    }
    const name = body.slice(0, eq).trim();
    const value = body.slice(eq + 1).replace(/^"|"$/g, "");
    if (String(element.attributes[name] || "") !== value) return false;
  }
  return true;
}

function matchesGroup(element, group) {
  const parts = group.trim().split(/\s+/);
  if (!matchCompound(element, parts[parts.length - 1])) return false;
  let ancestor = element.parentElement;
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    let found = false;
    while (ancestor) {
      if (matchCompound(ancestor, parts[index])) {
        found = true;
        ancestor = ancestor.parentElement;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    if (!found) return false;
  }
  return true;
}

function matchesSelector(element, selector) {
  return String(selector)
    .split(",")
    .map((group) => group.trim())
    .filter(Boolean)
    .some((group) => matchesGroup(element, group));
}

class FakeElement {
  constructor(tag, attrs = {}, text = "") {
    this.tagName = tag.toUpperCase();
    this.attributes = { ...attrs };
    this.ownText = text;
    this.children = [];
    this.parentElement = null;
    this.rect = { left: 0, top: 0, width: 40, height: 20 };
    this.onClick = null;
    this.log = [];
  }

  get textContent() {
    return this.ownText + this.children.map((child) => child.textContent).join("");
  }

  get innerText() {
    return this.textContent;
  }

  get offsetWidth() {
    return this.rect.width;
  }

  get offsetHeight() {
    return this.rect.height;
  }

  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  append(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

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

  getBoundingClientRect() {
    return {
      ...this.rect,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
    };
  }

  scrollIntoView() {}

  dispatchEvent(event) {
    this.log.push(event.type);
    if (event.type === "click" && this.onClick) this.onClick(this);
    return true;
  }

  click() {
    return this.dispatchEvent({ type: "click" });
  }
}

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}

function makeDocument() {
  const body = new FakeElement("body");
  const document = {
    body,
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll(selector) {
      const found = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) found.push(child);
          walk(child);
        }
      };
      walk(body);
      return found;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
  };
  return { document, body };
}

function loadManualScript(handle = "target") {
  const { document, body } = makeDocument();
  const listeners = [];
  const browser = {
    runtime: { onMessage: { addListener: (listener) => listeners.push(listener) } },
  };
  const context = {
    browser,
    document,
    location: {
      pathname: "/" + handle + "/",
      href: "https://www.instagram.com/" + handle + "/",
    },
    PointerEvent: FakeEvent,
    MouseEvent: FakeEvent,
    setTimeout,
    clearTimeout,
    console,
  };
  context.globalThis = context;

  vm.runInNewContext(fs.readFileSync(`${root}/content/ig-manual-block.js`, "utf8"), context, {
    filename: "content/ig-manual-block.js",
  });

  assert.equal(listeners.length, 1, "manual Instagram content script did not register");
  const api = context.__SMB_IG_MANUAL__;
  Object.assign(api.timings, {
    stepFast: 1,
    stepSlow: 1,
    profileTimeout: 300,
    menuTimeout: 300,
    confirmTimeout: 300,
    verifyTimeout: 300,
    menuAttempts: 2,
    confirmAttempts: 2,
  });
  return { body, listener: listeners[0], api };
}

function profileHeader(body, options = {}) {
  const main = body.append(new FakeElement("main"));
  const header = main.append(new FakeElement("header"));
  header.append(new FakeElement("img", { alt: "profile picture" }));
  if (options.unblocked) {
    header.append(new FakeElement("button", { "aria-label": "Unblock" }, "Unblock"));
  }
  return { main, header };
}

function addOptionsButton(scope, onClick) {
  const button = scope.append(new FakeElement("button", { "aria-label": "Options" }));
  button.onClick = onClick;
  return button;
}

function addDialog(body, items) {
  const dialog = body.append(new FakeElement("div", { role: "dialog" }));
  const buttons = [];
  for (const [label, onClick] of items) {
    const item = dialog.append(new FakeElement("div", { role: "button", tabindex: "0" }));
    item.append(new FakeElement("span", {}, label));
    if (onClick) item.onClick = onClick;
    buttons.push(item);
  }
  return { dialog, buttons };
}

async function testClicksMenuBlockThenConfirmation(notice = null, expected = "blocked") {
  const { body, listener, api } = loadManualScript();
  api.timings.verifyTimeout = 30;
  const header = profileHeader(body).header;
  const clicks = [];

  addOptionsButton(header, () => {
    clicks.push("options");
    const menu = addDialog(body, [
      ["Report", null],
      ["Block", () => {
        clicks.push("menu-block");
        menu.dialog.remove();
        const confirm = addDialog(body, [
          ["Cancel", null],
          ["Block", () => {
            clicks.push("confirm-block");
            confirm.dialog.remove();
            if (notice !== null) {
              body.append(new FakeElement("h2", {}, notice));
              body.append(new FakeElement("button", {}, "Unblock"));
              return;
            }
            header.append(new FakeElement("button", { "aria-label": "Unblock" }, "Unblock"));
          }],
        ]);
        confirm.dialog.append(new FakeElement("div", {}, "Block this account?"));
      }],
    ]);
    menu.dialog.append(new FakeElement("div", {}, "Block this account?"));
  });

  const outcome = await listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });

  assert.equal(outcome.type, expected, outcome.message);
  assert.deepEqual(clicks, ["options", "menu-block", "confirm-block"]);
}

async function testReportsAlreadyBlockedWithoutOpeningMenu() {
  const { body, listener } = loadManualScript();
  const header = profileHeader(body, { unblocked: true }).header;
  let optionsClicked = 0;
  addOptionsButton(header, () => {
    optionsClicked += 1;
  });

  const outcome = await listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });

  assert.equal(outcome.type, "alreadyBlocked", outcome.message);
  assert.equal(optionsClicked, 0);
}

async function testMenuUnblockCountsAsAlreadyBlocked() {
  const { body, listener } = loadManualScript();
  const header = profileHeader(body).header;
  addOptionsButton(header, () => {
    addDialog(body, [
      ["Unblock", null],
      ["Report", null],
    ]);
  });

  const outcome = await listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });

  assert.equal(outcome.type, "alreadyBlocked", outcome.message);
}

async function testMissingAccountIsSkipped(tag, text) {
  const { body, listener, api } = loadManualScript();
  body.append(new FakeElement("main")).append(new FakeElement(tag, {}, text));
  // A visible error should resolve on the first poll, without a timer.
  api.timings.stepFast = 100;

  const pending = listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });
  const outcome = await Promise.race([pending, new Promise(resolve => setImmediate(resolve))]);
  assert.equal(outcome?.type, "skipped", text);
}

async function testSlowProfileWithUnavailableBio() {
  const { body, api } = loadManualScript();
  const pending = api.blockCurrentProfile("target");
  const { header } = profileHeader(body, { unblocked: true });
  header.append(new FakeElement("span", {}, "This account doesn’t exist"));
  assert.equal((await pending).type, "alreadyBlocked");
}

async function testDelayedMissingMessage() {
  const { body, api } = loadManualScript();
  const pending = api.blockCurrentProfile("target");
  body.append(new FakeElement("div", {}, "This page isn’t available right now"));
  assert.equal((await pending).type, "skipped");
}

async function testLoginWallIsReported() {
  const { body, listener, api } = loadManualScript();
  api.timings.profileTimeout = 50;
  const main = body.append(new FakeElement("main"));
  main.append(new FakeElement("h2", {}, "Log in"));

  const outcome = await listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });

  assert.equal(outcome.type, "login", outcome.message);
}

async function testMissingOptionsButtonIsAnError() {
  const { body, listener, api } = loadManualScript();
  api.timings.menuAttempts = 1;
  profileHeader(body);

  const outcome = await listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });

  assert.equal(outcome.type, "error", outcome.message);
  assert.match(outcome.message, /Menü/);
}

async function testRefusesToClickOnAnotherProfile() {
  const { body, listener } = loadManualScript("someoneelse");
  const header = profileHeader(body).header;
  let optionsClicked = 0;
  addOptionsButton(header, () => {
    optionsClicked += 1;
  });

  const outcome = await listener({
    type: "instagram-manual-action",
    action: "block",
    username: "target",
  });

  assert.equal(outcome.type, "notReady", outcome.message);
  assert.equal(optionsClicked, 0, "must not click while another profile is loaded");
}

await testClicksMenuBlockThenConfirmation();
await testClicksMenuBlockThenConfirmation("", "error");
await testClicksMenuBlockThenConfirmation("Du hast das Limit erreicht", "rateLimited");
await testClicksMenuBlockThenConfirmation("Try again later", "rateLimited");
await testReportsAlreadyBlockedWithoutOpeningMenu();
await testMenuUnblockCountsAsAlreadyBlocked();
await testMissingAccountIsSkipped("h2", "Sorry, this page isn't available.");
await testMissingAccountIsSkipped("span", "This profile is not available");
await testMissingAccountIsSkipped("div", "This account doesn’t exist");
await testMissingAccountIsSkipped("span", "This page doesnt exist");
await testMissingAccountIsSkipped("span", "Not available");
await testMissingAccountIsSkipped("div", "Dieses Profil existiert nicht mehr.");
await testDelayedMissingMessage();
await testSlowProfileWithUnavailableBio();
await testLoginWallIsReported();
await testMissingOptionsButtonIsAnError();
await testRefusesToClickOnAnotherProfile();
console.log("Instagram manual block regression: PASS");
