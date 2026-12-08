"""Real DOM with mock WebExtension APIs; no live TikTok requests."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':1000,'height':800})
    errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
    page.set_content('<html><body><main id="tile" style="width:320px;height:500px"><video id="player" style="width:320px;height:500px"></video></main></body></html>')
    page.evaluate('''() => {window.sent=[];window.listeners=[];window.browser={storage:{local:{get:async()=>({})},onChanged:{addListener(){},removeListener(){}}},runtime:{onMessage:{addListener(fn){listeners.push(fn)},removeListener(){}},sendMessage:async m=>{sent.push(m);return {ok:true}}}}; document.querySelector('video').src=URL.createObjectURL(new Blob(['x'],{type:'video/mp4'}));}''')
    for name in ['site-settings','blob-image-utils','instagram-images','instagram-profile-images','instagram-media-versions']:
        page.add_script_tag(path=str(root/f'media-viewer/lib/{name}.js'))
    page.add_style_tag(path=str(root/'media-viewer/content/content.css'))
    # Supply a synthetic hostname to the content script, without navigating to TikTok.
    page.add_script_tag(content='((location)=>{'+(root/'media-viewer/content/content.js').read_text()+'})({hostname:"www.tiktok.com",pathname:"/foryou",href:"https://www.tiktok.com/foryou"});')
    page.wait_for_function("document.querySelector('.blob-image-viewer__control') && !document.querySelector('.blob-image-viewer__control').hidden && parseFloat(document.querySelector('.blob-image-viewer__control').style.left)>=0")
    assert page.evaluate("document.querySelector('#tile').style.position") == ''
    assert page.evaluate("document.querySelector('#tile').children.length") == 1
    assert page.evaluate("document.querySelector('.blob-image-viewer__control').parentElement === document.documentElement")
    assert page.evaluate("getComputedStyle(document.querySelector('.blob-image-viewer__control')).position")=='fixed'
    # Native volume controls can appear after the viewer has mounted. They
    # deliberately share the maximum stacking level with the viewer.
    page.evaluate("""() => {
      const r = document.querySelector('#player').getBoundingClientRect();
      const b = document.createElement('button');
      b.id = 'native-volume'; b.textContent = 'Volume';
      b.style.cssText = `position:fixed;left:${r.left+8}px;top:${r.top+8}px;width:48px;height:40px;z-index:2147483647`;
      document.documentElement.append(b);
    }""")
    assert page.evaluate("""() => {
      const e = document.querySelector('.blob-image-viewer__control');
      const v = document.querySelector('#native-volume');
      const a = e.getBoundingClientRect(), b = v.getBoundingClientRect();
      const hit = r => document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return a.top >= b.bottom + 8 && e.contains(hit(a)) && v.contains(hit(b));
    }"""), 'Both controls must remain separately hit-testable'
    # Nonmodal volume popovers and inactive dialogs must not suppress extraction.
    page.evaluate("""() => {
      const p=document.createElement('div'); p.id='volume-popover';
      p.setAttribute('role','dialog'); p.textContent='Volume';
      document.body.append(p);
    }""")
    page.wait_for_timeout(250)
    assert page.evaluate("!document.querySelector('.blob-image-viewer__control').hidden"), 'Nonmodal volume dialog hides the extract button'
    page.evaluate("""() => {
      const m=document.createElement('div'); m.id='modal';
      m.setAttribute('aria-modal','true'); m.setAttribute('role','dialog');
      m.style.display='none'; m.textContent='Modal'; document.body.append(m);
    }""")
    page.wait_for_timeout(250)
    assert page.evaluate("!document.querySelector('.blob-image-viewer__control').hidden"), 'Hidden modal hides extract button'
    page.evaluate("document.querySelector('#modal').style.display='block'")
    page.wait_for_function("document.querySelector('.blob-image-viewer__control').hidden")
    page.evaluate("document.querySelector('#modal').style.display='none'")
    page.wait_for_function("!document.querySelector('.blob-image-viewer__control').hidden")
    # Site DOM reconciliation can remove extension nodes without removing the video.
    page.evaluate("document.querySelector('.blob-image-viewer__control').remove()")
    page.wait_for_function("document.querySelector('.blob-image-viewer__control') && !document.querySelector('.blob-image-viewer__control').hidden")
    # currentSrc can change after src mutations, without a new video DOM node.
    page.evaluate("""() => {
      const v=document.querySelector('#player'); v.removeAttribute('src');
      Object.defineProperty(v,'currentSrc',{configurable:true,value:''});
      v.dispatchEvent(new Event('emptied'));
    }""")
    page.wait_for_function("!document.querySelector('.blob-image-viewer__control')")
    page.evaluate("""() => {
      const v=document.querySelector('#player');
      Object.defineProperty(v,'currentSrc',{configurable:true,value:'blob:https://www.tiktok.com/next'});
      v.dispatchEvent(new Event('loadedmetadata'));
    }""")
    page.wait_for_function("document.querySelector('.blob-image-viewer__control')?.dataset.blobUrl==='blob:https://www.tiktok.com/next'")
    assert len(page.evaluate("async()=> (await listeners[0]({type:'getBlobImages'})).images"))==1
    page.evaluate("document.dispatchEvent(new Event('blob-viewer-debug'))")
    page.wait_for_function("document.documentElement.hasAttribute('data-blob-viewer-debug')")
    assert page.evaluate('sent.length')==0
    assert not errors,errors
    browser.close()
print('PASS: TikTok overlay leaves player DOM/styles untouched, scan/debug do not install bridge')
