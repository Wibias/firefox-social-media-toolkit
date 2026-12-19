"""Behavioral grid integration fixture: Chromium with mocked Firefox storage."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
# Valid Instagram shortcodes from unit-test fixtures, newest to oldest.
A, B, C, D = 'DPOqxXfCEiM', 'DA1l0pqM_oO', 'DAq04gRy5Wl', 'Ct4MPl2sZxt'
def tile(code, extra=''):
    return f'<div><a href="/p/{code}/"><img alt="Photo">{extra}</a></div>'
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    page = browser.new_page(viewport={'width': 1400, 'height': 850})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.evaluate('''() => {let current={enabled:true,filter:'all',sort:'oldest'};window.browser={storage:{local:{get:async()=>({instagramMediaSorterSettings:current}),set:async(v)=>{current=v.instagramMediaSorterSettings;}},onChanged:{addListener:()=>{}}}}}''')
    page.set_content(f'<main><section><div id="root" style="width:900px"><div id="row1">{tile(A)}{tile(C)}</div></div></section></main>')
    page.add_style_tag(path=str(root/'content/media-sorter.css'))
    page.add_script_tag(path=str(root/'lib/grid-sort.js'))
    page.add_script_tag(content='((location)=>{'+(root/'content/media-sorter.js').read_text()+'})({pathname:"/test_profile/"});')
    def order(expected):
        page.wait_for_function('''expected => {const tiles=[...document.querySelectorAll('#root .igsv-item')];return JSON.stringify(tiles.sort((a,b)=>Number(a.style.order)-Number(b.style.order)).map(x=>x.querySelector('a').getAttribute('href').split('/')[2]))===JSON.stringify(expected) && tiles.every((x,i)=>Number(x.style.order)===i)}''', arg=expected, timeout=6000)
        visual=page.evaluate('''() => [...document.querySelectorAll('#root .igsv-item')].sort((a,b)=>{const x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return Math.abs(x.top-y.top)>2?x.top-y.top:x.left-y.left}).map(x=>x.querySelector('a').getAttribute('href').split('/')[2])''')
        assert visual==expected, (visual,expected)
    order([C,A])
    # Transition from one row to multiple rows with interleaved dates.
    page.locator('#root').evaluate('(el,html)=>el.insertAdjacentHTML("beforeend",html)', f'<div id="row2">{tile(B)}{tile(D)}</div>')
    order([D,C,B,A])
    assert page.locator('#root.igsv-grid > .igsv-row').count()==2
    assert page.locator('#row1.igsv-grid').count()==0
    page.locator('[data-sort=newest]').click()
    page.wait_for_function("!document.querySelector('.igsv-grid, .igsv-row, .igsv-item, [data-igsv-ordered]')")
    assert page.locator('#root a').evaluate_all("links => links.map(a=>a.getAttribute('href').split('/')[2])") == [A,C,B,D]
    assert page.locator('#root [style*="order"]').count() == 0
    page.locator('[data-filter=photo]').click()
    order([A,B,C,D])
    # Reusing a tile with a new href must change its position without new nodes.
    page.locator(f'a[href="/p/{C}/"]').evaluate('(a,c)=>a.setAttribute("href","/p/"+c+"/")', A)
    page.locator('#row1 > div:first-child a').evaluate('(a,c)=>a.setAttribute("href","/p/"+c+"/")', C)
    order([A,B,C,D])
    # Embedded data, zero and unknown remain distinct. Metadata arrives late.
    page.locator('[data-sort=likes]').click()
    page.locator('[data-filter=all]').click()
    page.evaluate('''data=>{const s=document.createElement('script');s.type='application/json';s.textContent=JSON.stringify(data);document.body.append(s)}''', {'items':[{'code':A,'like_count':2,'comment_count':5,'play_count':100},{'shortcode':B,'like_count':25,'comment_count':0,'video_view_count':50},{'code':C,'like_count':0,'comment_count':20}]})
    order([B,A,C,D]); assert '3/4 mit Wert' in page.locator('.igsv-count').inner_text()
    page.locator('[data-sort=comments]').click(); order([C,A,B,D])
    page.locator('[data-sort=views]').click(); order([A,B,C,D]); assert '2/4 mit Wert' in page.locator('.igsv-count').inner_text()
    # A tile-local explicit count becomes available without new post anchors.
    page.locator(f'a[href="/p/{D}/"]').evaluate('a=>a.insertAdjacentHTML("beforeend", \'<span aria-label="1,2 Tsd. Aufrufe"></span>\')')
    order([D,A,B,C]); assert '3/4 mit Wert' in page.locator('.igsv-count').inner_text()
    page.locator('[data-sort=oldest]').click(); order([D,C,B,A])
    assert not errors, errors
    print('PASS: startup, incremental global order, row transition, href reuse, metric modes, late data, actual CSS layout')
    browser.close()
