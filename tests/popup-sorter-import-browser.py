"""Optional Chromium smoke test for merged popup (requires playwright)."""
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
init = r'''(() => {
const local = new Map(), sync = new Map(), listeners=[];
const read = async (map, keys) => {
  const result = {};
  if (typeof keys === 'string') result[keys] = map.get(keys);
  else if (Array.isArray(keys)) keys.forEach(key => result[key] = map.get(key));
  else if (keys && typeof keys === 'object') {
    for (const [key, fallback] of Object.entries(keys)) result[key] = map.has(key) ? map.get(key) : fallback;
  } else for (const [key, value] of map) result[key] = value;
  return result;
};
window.__testLocal = local;
window.browser = {
  storage: {
    local: {
      get: keys => read(local,keys),
      set: async values => {
        const changes={};
        for (const [key,value] of Object.entries(values)) {
          changes[key] = { oldValue: local.get(key), newValue: value };
          local.set(key,value);
        }
        listeners.forEach(cb => cb(changes,'local'));
      },
      remove: async key => {
        const oldValue = local.get(key);
        local.delete(key);
        listeners.forEach(cb => cb({[key]: {oldValue,newValue:undefined}},'local'));
      }
    },
    sync: { get: keys => read(sync,keys), set: async values => { for(const [key,value] of Object.entries(values)) sync.set(key,value); } },
    onChanged: {addListener: cb => listeners.push(cb)}
  },
  permissions: {contains: async () => true,request: async () => true},
  tabs: {query: async () => [],reload: async () => {},sendMessage: async () => {}},
  runtime: {sendMessage: async () => ({supported:true,tabCount:0,responsive:0}),onMessage: {addListener: () => {}}}
};
})();'''
html = (root/'popup/popup.html').read_text('utf8')
html = html.replace('<link rel="stylesheet" href="popup.css">','<style>'+(root/'popup/popup.css').read_text('utf8')+'</style>')
html = html.replace('<script src="../lib/platform-permissions.js"></script>','<script>'+(root/'lib/platform-permissions.js').read_text('utf8')+'</script>')
html = html.replace('<script src="popup.js"></script>','<script>'+(root/'popup/popup.js').read_text('utf8')+'</script>')

with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    context=browser.new_context(viewport={'width':550,'height':900})
    page=context.new_page()
    errors=[]
    page.on('pageerror',lambda error: errors.append(str(error)))
    page.evaluate(init)
    page.set_content(html)
    page.locator('.instagram-submenu-btn[data-tab="media-sorter"]').click()
    assert page.locator('#panel-media-sorter').is_visible()
    assert page.get_by_text('Steuerleiste auf Instagram').is_visible()
    page.locator('#media-sorter-import-details summary').click()
    assert page.locator('#media-sorter-import-json').is_visible()

    def save_and_check(text, expected, status):
        page.locator('#media-sorter-import-json').fill(text)
        page.locator('#media-sorter-import').click()
        page.get_by_text(status, exact=True).wait_for(state='visible')
        actual=page.evaluate('window.__testLocal.get("instagramMediaSorterSettings")')
        assert actual == expected, (text, actual, expected)

    save_and_check('{"instagramMediaSorterSettings":{"enabled":false,"filter":"carousel","sort":"oldest"}}',
                   {'enabled':False,'filter':'photo','sort':'oldest'},'Einstellungen erfolgreich übernommen.')
    assert not page.locator('#media-sorter-enabled').is_checked()
    assert page.locator('#media-sorter-filter').input_value() == 'photo'
    assert page.locator('#media-sorter-sort').input_value() == 'oldest'

    # Imported state survives navigating elsewhere and returning to the sorter.
    page.locator('.platform-btn[data-platform="tiktok"]').click()
    page.locator('.platform-btn[data-platform="instagram"]').click()
    assert page.locator('#media-sorter-sort').input_value() == 'oldest'

    # New engagement modes are selectable and persisted in the existing key.
    for mode in ('likes','comments','views','oldest'):
        page.locator('#media-sorter-sort').select_option(mode)
        page.wait_for_function('mode => window.__testLocal.get("instagramMediaSorterSettings").sort === mode', arg=mode)

    # Invalid JSON and unknown field values must not touch prior settings.
    for bad in ('not json', '{"filter":"undocumented"}', '{"enabled":"yes"}', '{}', '[]'):
        page.locator('#media-sorter-import-json').fill(bad)
        page.locator('#media-sorter-import').click()
        assert page.evaluate('window.__testLocal.get("instagramMediaSorterSettings")') == {'enabled':False,'filter':'photo','sort':'oldest'},bad

    # Valid bare JSON works. Unknown fields are ignored rather than copied.
    save_and_check('{"enabled":true,"filter":"video","sort":"newest","untrusted":"discard"}',
                   {'enabled':True,'filter':'video','sort':'newest'},'Einstellungen erfolgreich übernommen.')
    page.locator('#media-sorter-reset').click()
    page.get_by_text('Sortierer auf Standardwerte zurückgesetzt.', exact=True).wait_for(state='visible')
    assert page.evaluate('window.__testLocal.has("instagramMediaSorterSettings")') is False
    assert page.locator('#media-sorter-filter').input_value() == 'all'

    # Settings controls continue to work after importer.
    page.locator('#media-sorter-filter').select_option('video')
    page.wait_for_function('window.__testLocal.get("instagramMediaSorterSettings")?.filter === "video"')
    page.locator('#media-sorter-sort').select_option('oldest')
    page.wait_for_function('window.__testLocal.get("instagramMediaSorterSettings")?.sort === "oldest"')
    assert errors == [], errors
    page.screenshot(path='/mnt/data/toolkit_v274/popup-media-sorter.png')
    print('PASS: import wrapped + bare, canonical carousel, validation, reset, persistence, platform switching, existing settings controls, no page errors')
    browser.close()
