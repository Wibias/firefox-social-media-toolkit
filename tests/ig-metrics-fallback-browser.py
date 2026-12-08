"""Offline regression: missing profile endpoint, individual 404, refusal and rate limit."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
A,B,C = 'DPOqxXfCEiM','DA1l0pqM_oO','DAq04gRy5Wl'
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    for status in (404,401,403,429):
        page = browser.new_page(viewport={'width':1400,'height':850})
        errors=[]; page.on('pageerror',lambda e: errors.append(str(e)))
        page.set_content('<main><section><div id="root" style="width:900px"><div>'+''.join(f'<div><a href="/reel/{code}/"><img alt="Video"></a></div>' for code in (A,B,C))+'</div></div></section></main>')
        page.add_script_tag(path=str(root/'lib/grid-sort.js'))
        page.evaluate('''([status,A,B,C])=>{
          window.calls=[];window.fixtureLocation={hostname:'www.instagram.com',protocol:'https:',origin:'https://www.instagram.com',href:'https://www.instagram.com/test_profile/',pathname:'/test_profile/'};
          window.browser={storage:{local:{get:async()=>({instagramMediaSorterSettings:{enabled:true,filter:'all',sort:'likes'}}),set:async()=>{}},onChanged:{addListener:()=>{}}}};
          const ids=[A,B,C].map(c=>InstagramMediaSorter.mediaIdFromShortcode(c));
          window.fetch=async(path)=>{
            calls.push(String(path));
            if(path.includes('/web_profile_info/'))return new Response('{}',{status,headers:{'content-type':'application/json'}});
            let i=ids.findIndex(id=>path.includes('/media/'+id+'/info/'));
            if(i<0)throw Error('unexpected path');
            if(i===1)return new Response('{}',{status:404,headers:{'content-type':'application/json'}});
            return new Response(JSON.stringify({items:[{code:[A,B,C][i],like_count:i===0?0:40}]}),{headers:{'content-type':'application/json'}});
          };
        }''',[status,A,B,C])
        page.add_style_tag(path=str(root/'content/media-sorter.css'))
        page.add_script_tag(path=str(root/'lib/ig-metrics-loader.js'))
        source=(root/'content/media-sorter.js').read_text().replace('window.location.protocol','location.protocol').replace('window.location.hostname','location.hostname').replace('e.origin !== window.location.origin','e.origin !== "null"').replace('},window.location.origin);','},"*");')
        page.add_script_tag(content='((location)=>{'+source+'})(fixtureLocation)')
        if status==404:
            page.wait_for_function("document.querySelector('.igsv-count')?.textContent.includes('2/3 mit Wert') && !document.querySelector('.igsv-count').textContent.includes('Lade Werte')",timeout=10000)
            assert page.evaluate('calls.length')==4
            assert page.evaluate("[...document.querySelectorAll('#root .igsv-item')].sort((a,b)=>+a.style.order-+b.style.order).map(e=>e.querySelector('a').getAttribute('href').split('/')[2])")==[C,A,B]
            page.wait_for_timeout(600)
            assert page.evaluate('calls.length')==4
        else:
            page.wait_for_function("document.querySelector('.igsv-count')?.textContent.includes('HTTP '+"+str(status)+")",timeout=6000)
            page.wait_for_timeout(500)
            assert page.evaluate('calls.length')==1
            assert page.locator('.igsv-metrics').is_hidden()
        assert not errors,errors
        print(f'PASS profile HTTP {status}: '+('automatic detail fallback, zero, individual 404, no retry, correct sort' if status==404 else 'no detail requests'))
        page.close()
    browser.close()
