"""Local DOM fixture with synthetic Instagram response bodies; no live traffic."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
A,B,C,D='DPOqxXfCEiM','DA1l0pqM_oO','DAq04gRy5Wl','Ct4MPl2sZxt'
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':1400,'height':850})
    errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
    page.set_content('<main><section><div id="root" style="width:900px"><div>'+''.join(f'<div><a href="/reel/{code}/"><img alt="Video"></a></div>' for code in (A,B,C,D))+'</div></div></section></main>')
    page.evaluate('''([A,B,C,D])=>{window.calls=[];window.fixtureLocation={hostname:'www.instagram.com',protocol:'https:',origin:'https://www.instagram.com',href:'https://www.instagram.com/test_profile/',pathname:'/test_profile/'};window.fetch=async(path,opts)=>{calls.push(String(path));let body;if(path.includes('/graphql/'))body='for (;;);'+JSON.stringify({data:{items:[{code:A,like_count:2,comment_count:5,play_count:100},{code:B,like_count:25,comment_count:0,video_view_count:50}]}});else if(path.includes('/web_profile_info/'))body=JSON.stringify({data:{user:{edge_owner_to_timeline_media:{edges:[{node:{shortcode:C,edge_liked_by:{count:10},edge_media_to_comment:{count:20},video_view_count:0}}]}}}});else if(path.includes('/media/'))body=JSON.stringify({items:[{code:D,like_count:40,comment_count:2,play_count:500}]});else throw Error('unexpected path');const r=new Response(body,{headers:{'content-type':'application/json'}});Object.defineProperty(r,'url',{value:new URL(path,fixtureLocation.href).href});return r};window.XMLHttpRequest=class extends EventTarget{open(method,url){this.responseURL=new URL(url,fixtureLocation.href).href}send(){this.status=200;this.response={items:[{code:A,like_count:100}]};this.dispatchEvent(new Event('loadend'));}getResponseHeader(){return '50'}}}''',[A,B,C,D])
    page.add_script_tag(path=str(root/'lib/grid-sort.js'))
    # Adapt opaque about:blank message target/origin only; actual parser and wrappers run unchanged.
    source=(root/'content/ig-metrics-observer.js').read_text().replace('}, location.origin);','}, "*");').replace('e.origin !== location.origin','e.origin !== "null"')
    page.add_script_tag(content='((location)=>{'+source+'})(fixtureLocation)')
    assert page.evaluate('''async()=> (await (await fetch('/graphql/query')).text()).startsWith('for (;;);')''')
    page.wait_for_timeout(150)
    page.evaluate('''() => {let current={enabled:true,filter:'all',sort:'likes'};window.browser={storage:{local:{get:async()=>({instagramMediaSorterSettings:current}),set:async(v)=>{current=v.instagramMediaSorterSettings;}},onChanged:{addListener:()=>{}}}}}''')
    page.add_style_tag(path=str(root/'content/media-sorter.css'))
    page.add_script_tag(path=str(root/'lib/ig-metrics-loader.js'))
    source=(root/'content/media-sorter.js').read_text().replace('window.location.protocol','location.protocol').replace('window.location.hostname','location.hostname').replace('e.origin !== window.location.origin','e.origin !== "null"').replace('},window.location.origin);','},"*");')
    page.add_script_tag(content='((location)=>{'+source+'})(fixtureLocation)')
    def order(expected,coverage):
        page.wait_for_function('''([expected,coverage])=>{let tiles=[...document.querySelectorAll('#root .igsv-item')];return JSON.stringify(tiles.sort((a,b)=>+a.style.order-+b.style.order).map(e=>e.querySelector('a').getAttribute('href').split('/')[2]))===JSON.stringify(expected)&&document.querySelector('.igsv-count')?.textContent.includes(coverage)}''',arg=[expected,coverage],timeout=6000)
    order([D,B,C,A],'4/4 mit Wert')
    assert page.evaluate("calls.filter(u=>u.includes('web_profile_info')).length")==1
    assert page.evaluate("calls.filter(u=>u.includes('/media/')).length")==1
    page.locator('[data-sort=comments]').click();order([C,A,D,B],'4/4 mit Wert')
    page.locator('[data-sort=views]').click();order([D,A,B,C],'4/4 mit Wert')
    page.locator('[data-sort=likes]').click()
    page.evaluate('''()=>{let x=new XMLHttpRequest();x.open('GET','/api/v1/feed/test/');x.responseType='json';x.send()}''')
    order([A,D,B,C],'4/4 mit Wert')
    assert not errors,errors
    print('PASS: passive pre-start response replay, GraphQL anti-XSSI, profile GET, explicit missing detail, XHR, all metrics, actual DOM order')
    browser.close()
