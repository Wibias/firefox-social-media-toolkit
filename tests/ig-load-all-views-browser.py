"""Offline regression: parallel pagination and metric loading; non-interactive hover views."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
codes = ['DPOqxXfCEi'+c for c in 'ABCDE']
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    page = browser.new_page(viewport={'width':1400,'height':850})
    errors=[]; page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content('''<style>.native-hover{display:none;position:absolute;inset:0;align-items:center;justify-content:center;background:#0005;color:white}.fixture:hover .native-hover{display:flex}.fixture a{display:block;width:100%;height:100%;background:#456}.fixture img{width:100%;height:100%}</style><main><section><div id="root" style="width:900px"><div id="tiles"></div></div></section></main>''')
    page.add_script_tag(path=str(root/'lib/grid-sort.js'))
    page.evaluate('''codes=>{
      window.calls=[];window.codes=codes;
      window.fixtureLocation={hostname:'www.instagram.com',protocol:'https:',origin:'https://www.instagram.com',href:'https://www.instagram.com/test_profile/',pathname:'/test_profile/'};
      window.browser={storage:{local:{get:async()=>({instagramMediaSorterSettings:{enabled:true,filter:'all',sort:'newest'}}),set:async()=>{}},onChanged:{addListener:()=>{}}}};
      const ids=codes.map(c=>InstagramMediaSorter.mediaIdFromShortcode(c));
      window.addTile=i=>{const el=document.createElement('div');el.className='fixture';el.innerHTML='<a href="/'+(i===0||i===3?'p':'reel')+'/'+codes[i]+'/"><img alt="'+(i===0||i===3?'Photo':'Video')+'"><span class="native-hover">♥ 12　● 3</span></a>';document.querySelector('#tiles').append(el);};
      addTile(0);addTile(1);addTile(2);
      window.fetch=async(path,opts)=>{
        if(path.includes('/web_profile_info/')){calls.push({kind:'profile',during:!!document.querySelector('.igsv-overlay')});return new Response('{}',{status:404,headers:{'content-type':'application/json'}});}
        const i=ids.findIndex(id=>path.includes('/media/'+id+'/info/'));
        if(i<0)throw Error('unexpected path');
        calls.push({kind:'post',i,at:Date.now(),during:!!document.querySelector('.igsv-overlay')});
        const values=[{view_count:1234},{play_count:0},{},{view_count:9876},{play_count:44}];
        return new Response(JSON.stringify({items:[{code:codes[i],like_count:12+i,comment_count:3,...values[i]}]}),{headers:{'content-type':'application/json'}});
      };
    }''', codes)
    page.add_style_tag(path=str(root/'content/media-sorter.css'))
    page.add_script_tag(path=str(root/'lib/ig-metrics-loader.js'))
    source=(root/'content/media-sorter.js').read_text().replace('window.location.protocol','location.protocol').replace('window.location.hostname','location.hostname').replace('e.origin !== window.location.origin','e.origin !== "null"').replace('},window.location.origin);','},"*");')
    page.add_script_tag(content='((location)=>{'+source+'})(fixtureLocation)')
    page.locator('.igsv-all').wait_for()
    assert page.evaluate('calls.length')==0
    # Even during pagination, newest/all must never take over native rows.
    page.evaluate('''() => {
      window.gridTakeovers = 0;
      const tiles = document.getElementById("tiles");
      new MutationObserver(() => {
        if (tiles.classList.contains("igsv-grid")) gridTakeovers++;
      }).observe(tiles, {attributes:true, attributeFilter:["class"]});
    }''')
    page.locator('.igsv-all').click()
    page.wait_for_function("calls.some(c=>c.kind==='post' && c.during)", timeout=6000)
    page.evaluate('addTile(3)')
    page.wait_for_function("calls.some(c=>c.i===3 && c.during)", timeout=9000)
    page.wait_for_function("!document.querySelector('.igsv-overlay')",timeout=15000)
    page.wait_for_function("document.querySelector('.igsv-count')?.textContent.includes('Views 3/4')",timeout=6000)
    assert page.evaluate('gridTakeovers') == 0, "bulk loading switched the native grid"
    assert page.locator('.igsv-grid, .igsv-item').count() == 0
    page.locator('[data-sort=views]').click()
    page.wait_for_function("document.querySelectorAll('.igsv-view-badge').length===4")
    def tile(i): return page.locator('.fixture').filter(has=page.locator(f'a[href$="/{codes[i]}/"]'))
    for i,expected in [(0,'Views: 1.234'),(1,'Views: 0'),(2,'Views: n/v'),(3,'Views: 9.876')]:
        t=tile(i); t.hover(); badge=t.locator('.igsv-view-badge')
        assert badge.is_visible() and badge.inner_text()==expected, (i,badge.inner_text())
        assert t.locator('.native-hover').is_visible()
        assert badge.evaluate("el=>getComputedStyle(el).pointerEvents")== 'none'
        assert badge.evaluate("el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==el}")
    page.mouse.move(0,0)
    assert tile(0).locator('.igsv-view-badge').is_hidden()
    tile(0).locator('a').evaluate('(a,c)=>a.setAttribute("href","/p/"+c+"/")',codes[4])
    page.wait_for_function("calls.some(c=>c.i===4)",timeout=6000)
    page.wait_for_function("[...document.querySelectorAll('.igsv-view-badge')].some(b=>b.textContent==='Views: 44')",timeout=6000)
    assert page.evaluate("calls.filter(c=>c.kind==='post').every((c,i,a)=>i===0||c.at-a[i-1].at>=740)")
    assert page.evaluate("calls.filter(c=>c.kind==='post').map(c=>c.i)")==[0,1,2,3,4]
    assert not errors,errors
    print('PASS: load all starts metrics on newest, parallel pagination, late photos, zero and unknown, hover and native controls, reused tile, request pacing')
    browser.close()
