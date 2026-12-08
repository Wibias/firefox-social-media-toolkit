"""Offline DOM regression: sort/filter changes, >12 items, late tiles and manual stop/resume."""
from pathlib import Path
from statistics import median
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
codes = ['DPOqxXfCEi'+c for c in 'ABCDEFGHIJKLMNOP']
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    page = browser.new_page(viewport={'width':1400,'height':850})
    errors=[]; page.on('pageerror',lambda e: errors.append(str(e)))
    page.set_content('<main><section><div id="root" style="width:900px"><div id="tiles">'+''.join(f'<div><a href="/reel/{code}/"><img alt="Video"></a></div>' for code in codes[:14])+'</div></div></section></main>')
    page.add_script_tag(path=str(root/'lib/grid-sort.js'))
    page.evaluate('''codes=>{
      window.calls=[];window.aborts=[];window.codes=codes;window.activePosts=0;window.maxActivePosts=0;
      window.fixtureLocation={hostname:'www.instagram.com',protocol:'https:',origin:'https://www.instagram.com',href:'https://www.instagram.com/test_profile/',pathname:'/test_profile/'};
      window.browser={storage:{local:{get:async()=>({instagramMediaSorterSettings:{enabled:true,filter:'all',sort:'comments'}}),set:async()=>{}},onChanged:{addListener:()=>{}}}};
      const ids=codes.map(c=>InstagramMediaSorter.mediaIdFromShortcode(c));
      window.fetch=async(path,opts)=>{
        if(path.includes('/web_profile_info/')){calls.push({kind:'profile',at:Date.now()});return new Response('{}',{status:404,headers:{'content-type':'application/json'}});}
        const i=ids.findIndex(id=>path.includes('/media/'+id+'/info/'));
        if(i<0)throw Error('unexpected path');
        calls.push({kind:'post',i,at:Date.now()});
        activePosts++;maxActivePosts=Math.max(maxActivePosts,activePosts);
        try { await new Promise((resolve,reject)=>{
          const t=setTimeout(()=>{opts.signal.removeEventListener('abort',cancel);resolve()},i===6?1000:150);
          function cancel(){clearTimeout(t);aborts.push(i);reject(new DOMException('Aborted','AbortError'));}
          opts.signal.addEventListener('abort',cancel,{once:true});if(opts.signal.aborted)cancel();
        }); } finally {activePosts--;}
        return new Response(JSON.stringify({items:[{code:codes[i],like_count:i,comment_count:100-i,play_count:i*10}]}),{headers:{'content-type':'application/json'}});
      };
      window.addTile=i=>{const el=document.createElement('div');el.innerHTML='<a href="/reel/'+codes[i]+'/"><img alt="Video"></a>';document.querySelector('#tiles').append(el);};
    }''', codes)
    page.add_style_tag(path=str(root/'content/media-sorter.css'))
    page.add_script_tag(path=str(root/'lib/ig-metrics-loader.js'))
    source=(root/'content/media-sorter.js').read_text().replace('window.location.protocol','location.protocol').replace('window.location.hostname','location.hostname').replace('e.origin !== window.location.origin','e.origin !== "null"').replace('},window.location.origin);','},"*");')
    page.add_script_tag(content='((location)=>{'+source+'})(fixtureLocation)')
    page.wait_for_function("calls.filter(c=>c.kind==='post').length>=1")
    page.locator('[data-sort=oldest]').click()
    page.wait_for_function("calls.filter(c=>c.kind==='post').length>=3",timeout=6000)
    assert page.locator('[data-sort=oldest]').get_attribute('aria-pressed')=='true'
    assert 'Lade Werte' in page.locator('.igsv-count').inner_text()
    page.locator('[data-filter=photo]').click()
    page.wait_for_function("calls.filter(c=>c.kind==='post').length>=5",timeout=6000)
    page.locator('[data-filter=all]').click()
    page.locator('[data-sort=comments]').click()
    page.wait_for_function("document.querySelector('.igsv-count')?.textContent.includes('14/14 mit Wert')",timeout=30000)
    assert page.evaluate('aborts.length')==0
    assert page.evaluate("calls.filter(c=>c.kind==='profile').length")==1
    assert page.evaluate("calls.filter(c=>c.kind==='post').map(c=>c.i)")==list(range(14))
    starts = page.evaluate("calls.filter(c=>c.kind==='post').map(c=>c.at)")
    intervals = [b-a for a,b in zip(starts,starts[1:])]
    assert median(intervals) < 1050, intervals # would fail at the previous 1200ms rate
    assert intervals[6] >= 990, intervals # slow response cannot overlap the next request
    assert page.evaluate('maxActivePosts')==1
    print(f'Initial 14 requests: {starts[-1]-starts[0]} ms; median interval: {median(intervals)} ms',flush=True)
    page.locator('[data-sort=likes]').click()
    page.wait_for_function("[...document.querySelectorAll('#tiles .igsv-item')].sort((a,b)=>+a.style.order-+b.style.order)[0]?.querySelector('a').getAttribute('href').includes(codes[13])")
    page.evaluate('addTile(14)')
    page.wait_for_function("calls.some(c=>c.i===14)",timeout=6000)
    # Stop while the newly discovered item is in flight, then switch modes.
    page.locator('.igsv-metrics').evaluate('el=>el.click()')
    page.wait_for_timeout(1600)
    assert page.evaluate('aborts.includes(14)'), 'stop must abort the outstanding post'
    page.locator('[data-sort=oldest]').click()
    page.locator('[data-sort=views]').click()
    page.wait_for_timeout(1500)
    assert page.evaluate('calls.filter(c=>c.i===14).length')==1
    page.locator('.igsv-metrics').click()
    page.wait_for_function("document.querySelector('.igsv-count')?.textContent.includes('15/15 mit Wert')",timeout=6000)
    page.evaluate('addTile(15)')
    page.wait_for_function("document.querySelector('.igsv-count')?.textContent.includes('16/16 mit Wert')",timeout=6000)
    assert page.evaluate('calls.filter(c=>c.i===14).length')==2
    assert page.evaluate("calls.filter(c=>c.kind==='post').every((c,i,a)=>i===0||c.at-a[i-1].at>=740)")
    assert not errors,errors
    print('PASS: sort/filter-independent loading, >12 posts, late posts, manual stop/resume, no duplicate completed requests, 750ms pacing')
    browser.close()
