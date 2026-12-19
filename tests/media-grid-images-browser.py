"""Grid must not let auxiliary row nodes consume media slots or override native image layout."""
from pathlib import Path
from urllib.parse import quote
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
A,B,C,D = 'DPOqxXfCEiM','DA1l0pqM_oO','DAq04gRy5Wl','Ct4MPl2sZxt'
svg = '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="120"><rect width="90" height="120" fill="red"/></svg>'
data_url = "data:image/svg+xml," + quote(svg)
def tile(code):
    return f'<div><a href="/p/{code}/" style="display:block;width:100%;height:100%"><div style="position:relative;width:100%;height:100%"><img loading="lazy" src="{data_url}" style="display:block;width:100%;height:100%;object-fit:cover"><img class="badge" src="{data_url}" style="position:absolute;right:4px;top:4px;width:12px;height:12px"></div></a></div>'
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    page = browser.new_page(viewport={'width': 1400,'height': 850})
    page.evaluate('''() => {window.browser={storage:{local:{get:async()=>({instagramMediaSorterSettings:{enabled:true,filter:'all',sort:'newest'}}),set:async()=>{}},onChanged:{addListener:()=>{}}}}}''')
    page.set_content(f'<main><section><div id="root" style="width:900px"><div id="row1">{tile(A)}<div id="sentinel" style="height:1px"></div>{tile(C)}</div><div id="row2">{tile(B)}{tile(D)}</div></div></section></main>')
    page.add_style_tag(path=str(root/'content/media-sorter.css'))
    page.add_script_tag(path=str(root/'lib/grid-sort.js'))
    page.add_script_tag(content='((location)=>{'+(root/'content/media-sorter.js').read_text()+'})({pathname:"/test_profile/"});')
    # "Newest + all" deliberately uses the site's native rows. Exercise
    # the explicit grid with a photo filter applied to these four photos.
    page.locator('[data-filter=photo]').wait_for()
    assert page.locator('.igsv-grid, .igsv-item').count() == 0
    page.locator('[data-filter=photo]').click()
    page.wait_for_function("document.querySelectorAll('.igsv-item').length===4")
    def verify(expected):
        page.wait_for_function('''expected => [...document.querySelectorAll('.igsv-item')].sort((a,b)=>Number(a.style.order)-Number(b.style.order)).map(x=>x.querySelector('a').getAttribute('href').split('/')[2]).join()===expected.join()''',arg=expected)
        state=page.evaluate('''() => {const tiles=[...document.querySelectorAll('.igsv-item')].sort((a,b)=>Number(a.style.order)-Number(b.style.order));return {rects:tiles.map(x=>{const r=x.getBoundingClientRect();return [r.x,r.y,r.width]}),sentinel:document.querySelector('#sentinel').getBoundingClientRect().toJSON(),badge:document.querySelector('.badge').getBoundingClientRect().width}}''')
        rects=state['rects']; assert all(abs(r[1]-rects[0][1])<2 for r in rects),state
        assert all(abs(rects[i+1][0]-rects[i][0]-rects[i][2]-2)<2 for i in range(3)),state
        assert state['sentinel']['top']>rects[0][1],state
        assert state['badge']==12,state
        page.wait_for_function("[...document.querySelectorAll('.igsv-item img:not(.badge)')].every(i=>i.complete&&i.naturalWidth>0)")
    verify([A,B,C,D]); page.locator('[data-sort=oldest]').click(); verify([D,C,B,A])
    # Site may later recycle a placeholder into a post; it must rejoin the grid.
    page.locator('#sentinel').evaluate('(el,html)=>{el.removeAttribute("style");el.innerHTML=html}',f'<a href="/p/{A}/"><img src="{data_url}"></a>')
    page.wait_for_function("document.querySelector('#sentinel').classList.contains('igsv-item')")
    assert page.locator('#sentinel.igsv-aux').count()==0
    # A formerly sorted tile can lose its post link without being removed.
    page.locator('#sentinel').evaluate('(el)=>el.replaceChildren()')
    page.wait_for_function("document.querySelector('#sentinel').classList.contains('igsv-aux')&&!document.querySelector('#sentinel').classList.contains('igsv-item')")
    print('PASS: no auxiliary grid slot, native image and badge sizing, lazy images load, sorting and placeholder promotion')
    browser.close()
