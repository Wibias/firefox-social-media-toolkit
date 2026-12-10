import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    config = {"headless": True}
    if os.environ.get("CHROMIUM_PATH"):
        config["executable_path"] = os.environ["CHROMIUM_PATH"]
    browser = pw.chromium.launch(**config)
    page = browser.new_page(viewport={"width": 960, "height": 720})
    page.set_content("""
    <div id="scroller" style="overflow:auto;height:410px">
      <div style="height:100px"></div>
      <article style="position:relative;width:540px;height:220px;padding:12px">
        <h3 style="margin-left:148px"><a id="link">Plugin title
          <img id="icon" alt="" style="position:absolute;left:20px;top:20px;width:128px;height:128px">
        </a></h3>
        <div id="description" style="margin-left:148px">Plugin description</div>
      </article>
      <div style="height:490px"></div>
    </div>
    """)
    page.evaluate("""async () => {
      const event = { addListener() {}, removeListener() {} };
      window.browser = {
        storage: { local: { get: async () => ({}) }, onChanged: event },
        runtime: { onMessage: event, sendMessage: async () => ({ ok: true }) }
      };
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      canvas.getContext('2d').fillRect(0, 0, 128, 128);
      const img = document.querySelector('#icon');
      img.src = URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve)));
      await img.decode();
    }""")
    before = page.locator("#icon").bounding_box()
    description = page.locator("#description").bounding_box()
    for name in ("site-settings", "blob-image-utils", "instagram-images",
                 "instagram-profile-images", "instagram-media-versions"):
        page.add_script_tag(path=str(root / f"media-viewer/lib/{name}.js"))
    page.add_style_tag(path=str(root / "media-viewer/content/content.css"))
    source = (root / "media-viewer/content/content.js").read_text(encoding="utf-8")
    page.add_script_tag(content="((location)=>{" + source + "})"
                        '({hostname:"example.org",pathname:"/wp-admin/plugin-install.php",'
                        'href:"https://example.org/wp-admin/plugin-install.php"});')
    button = page.locator(".blob-image-viewer__control")
    button.wait_for()
    page.wait_for_function(
        "document.querySelector('.blob-image-viewer__control').getBoundingClientRect().left >= 0"
    )
    assert page.locator("#icon").bounding_box() == before
    assert page.locator("#description").bounding_box() == description
    assert page.locator("#link").evaluate("a => a.style.position === '' && a.children.length === 1")
    page.locator("#scroller").evaluate("s => s.scrollTop = 55")
    page.wait_for_function("""() => {
      const b = document.querySelector('.blob-image-viewer__control');
      const img = document.querySelector('#icon').getBoundingClientRect();
      const r = b.getBoundingClientRect();
      return Math.abs(r.y - img.y - 8) < 1 && Math.abs(r.x - img.x - 8) < 1 &&
        b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }""")
    assert page.locator("#icon").bounding_box()["y"] == before["y"] - 55
    browser.close()

print("PASS: plugin icon, title link and description retain their layout; viewer button follows nested scroll")
