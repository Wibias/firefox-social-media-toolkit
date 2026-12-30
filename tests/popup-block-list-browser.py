"""Exercise the real popup DOM in Firefox with isolated WebExtension storage."""
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
init = r"""(() => {
  const local = {blockList: Array.from({length: 2000}, (_, i) =>
    ({platform: "instagram", username: "user" + i}))};
  local.blockList.push({platform: "x", username: "other"});
  const listeners = [];
  const storage = {
    async get(keys) {
      if (typeof keys === "string") return {[keys]: local[keys]};
      return {...(Array.isArray(keys) ? {} : keys), ...local};
    },
    async set(values) {
      Object.assign(local, values);
      const changes = Object.fromEntries(Object.entries(values).map(([k,newValue]) => [k,{newValue}]));
      listeners.forEach(fn => fn(changes, "local"));
    },
    async remove() {}
  };
  window.browser = {
    storage: {local:storage, sync:{get:async d=>d}, onChanged:{addListener:fn=>listeners.push(fn)}},
    permissions:{contains:async()=>true}, tabs:{query:async()=>[]},
    runtime:{onMessage:{addListener(){}}, async sendMessage(m) {
      if (m.type === "block-list-mutate" && m.operation === "remove") {
        await storage.set({blockList:local.blockList.filter(e =>
          e.platform !== m.platform || e.username !== m.username)});
        return local.blockList;
      }
      return {supported:true, tabCount:0, responsive:0};
    }}
  };
})();"""

with sync_playwright() as pw:
    browser = pw.firefox.launch()
    page = browser.new_page(viewport={"width": 390, "height": 700})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(init)
    page.goto((root / "popup/popup.html").as_uri())
    page.set_default_timeout(4000)
    listing = page.locator("#block-list")
    page.get_by_text("2000 Accounts", exact=True).wait_for()
    assert listing.locator("li").count() < 40
    for fraction in (1, 0, 0.5, 1):
        listing.evaluate("(el,f) => el.scrollTop = el.scrollHeight * f", fraction)
        page.wait_for_function("""f => {
          const el = document.querySelector('#block-list');
          const y = Math.min(el.scrollHeight * f, el.scrollHeight - el.clientHeight);
          const index = Math.floor(y / (el.scrollHeight / 2000));
          const row = el.querySelector('[aria-posinset="' + (index + 1) + '"]');
          return Math.abs(el.scrollTop-y)<1 && row?.querySelector('span').textContent === '@user'+index &&
            row.getBoundingClientRect().bottom > el.getBoundingClientRect().top;
        }""", arg=fraction)
    page.get_by_role("button", name="@user1999 entfernen", exact=True).click()
    page.get_by_text("1999 Accounts", exact=True).wait_for()
    assert listing.locator("li").last.inner_text().startswith("@user1998")
    page.locator('.platform-btn[data-platform="x"]').click()
    page.get_by_text("@other", exact=True).wait_for()
    assert listing.locator("li").count() == 1
    assert not errors, errors
    browser.close()
