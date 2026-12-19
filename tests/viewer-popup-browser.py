"""Chromium HTML/JS smoke test with mocked WebExtension APIs (not Firefox validation)."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
# sessionStorage survives navigation between local popup pages in the HTTP test origin.
init = '''(() => {
const cache = new Map(); window.sessionMock = {getItem:k=>cache.get(k)||null,setItem:(k,v)=>cache.set(k,v)}; const sessionStorage=window.sessionMock; const state = () => JSON.parse(sessionStorage.getItem('mock-state') || '{}');
const read = async keys => { const s=state(); if(typeof keys==='string')return {[keys]:s[keys]};if(Array.isArray(keys))return Object.fromEntries(keys.map(k=>[k,s[k]]));return {...keys,...s}; };
const listeners=[];
window.browser={storage:{local:{get:read,set:async values=>{sessionStorage.setItem('mock-state',JSON.stringify({...state(),...values}));},remove:async()=>{}},sync:{get:async d=>d||{},set:async()=>{}},onChanged:{addListener:cb=>listeners.push(cb)}},
permissions:{contains:async()=>true,request:async ({origins})=>{sessionStorage.setItem('origins',JSON.stringify(origins));return !sessionStorage.getItem('deny');}},
tabs:{query:async()=>[{id:1,url:'https://example.org/'}],sendMessage:async()=>({images:[]}),reload:async()=>{}},runtime:{sendMessage:async()=>({ok:true,supported:true,tabCount:0,responsive:0}),onMessage:{addListener(){}}}};
})();'''
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
    ctx=browser.new_context(viewport={'width':390,'height':800})
    ctx.add_init_script(init)
    page=ctx.new_page(); errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    # Real browser DOM, but extension APIs and navigation are mocked/static.
    html=(root/'media-viewer/popup/popup.html').read_text('utf8')
    for rel in ['../../lib/platform-detect.js','../lib/site-settings.js','../lib/blob-image-utils.js','popup.js']:
        code=(root/'media-viewer/popup'/rel).read_text('utf8')
        html=html.replace(f'<script src="{rel}"></script>',f'<script>{code}</script>')
    html=html.replace('<link rel="stylesheet" href="popup.css">','<style>'+(root/'media-viewer/popup/popup.css').read_text('utf8')+'</style>')
    page.evaluate(init)
    page.set_content(html)
    assert page.locator('.back-link').get_attribute('href')=='../../popup/popup.html'
    assert '../media-viewer/popup/popup.html' in (root/'popup/popup.html').read_text('utf8')
    page.locator('#tiktok-early-tracing').wait_for(state='attached')
    assert not page.locator('#tiktok-early-tracing').is_checked()
    page.get_by_text('Viewer is off for this domain.',exact=True).wait_for()
    page.locator('.advanced-media summary').click()
    page.locator('label[for="tiktok-early-tracing"] .toggle-switch').click()
    page.get_by_text('TikTok tracing updated. Reload TikTok to apply.',exact=True).wait_for()
    assert page.evaluate('JSON.parse(sessionMock.getItem("mock-state")).viewerTikTokEarlyTracing') is True
    page.locator('label[for="tiktok-early-tracing"] .toggle-switch').click()
    page.wait_for_function('JSON.parse(sessionMock.getItem("mock-state")).viewerTikTokEarlyTracing === false')
    page.locator('.migration summary').click()
    page.locator('#migration-json').fill('{"enabledSites":[{"host":"example.org","includeSubdomains":false}],"extractDebug":true}')
    page.locator('#migration-import').click()
    page.get_by_text('Settings imported. Reload enabled pages if necessary.',exact=True).wait_for()
    assert page.locator('#site-enabled').is_checked()
    assert page.locator('#extract-debug').is_checked()
    assert page.evaluate('JSON.parse(sessionMock.getItem("origins"))')==['*://example.org/*']
    saved=page.evaluate('sessionMock.getItem("mock-state")')
    page.locator('#migration-json').fill('{"enabledSites":[{"host":"*","includeSubdomains":true}]}')
    page.locator('#migration-import').click()
    page.get_by_text('Invalid domain in settings.',exact=True).wait_for()
    assert page.evaluate('sessionMock.getItem("mock-state")')==saved
    page.evaluate('sessionMock.setItem("deny","1")')
    page.locator('#migration-json').fill('{"enabledSites":[{"host":"other.example","includeSubdomains":false}]}')
    page.locator('#migration-import').click()
    page.get_by_text('Permission denied. No settings imported.',exact=True).wait_for()
    assert page.evaluate('sessionMock.getItem("mock-state")')==saved
    assert not errors, errors
    browser.close()
print('PASS: popup links, migration, validation, denied permission, unchanged settings, no page errors')
