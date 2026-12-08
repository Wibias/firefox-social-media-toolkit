"""Exercise the real bridge with synthetic TikTok metadata and real MP4 bytes."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json, subprocess
from playwright.sync_api import sync_playwright
root = Path(__file__).resolve().parents[1]
selected = '7460000000000000001'
neighbor = '7460000000000000002'
base = 'https://www.tiktok.com'
cdn = 'https://v16-webapp-prime.tiktok.com'
with TemporaryDirectory() as d:
    def mp4(w,h):
        path = Path(d)/f'{w}.mp4'
        subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i',f'testsrc2=size={w}x{h}:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=44100','-t','1','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',str(path)],check=True)
        return path.read_bytes()
    hd, sd = mp4(360,640), mp4(180,320)
    def item(id):
        return {'id':id,'author':{'uniqueId':'selected'},'video':{'width':180,'height':320,'playAddr':cdn+'/video/tos/sd.mp4','bitrateInfo':[{'Bitrate':100,'PlayAddr':{'Width':180,'Height':320,'UrlList':[cdn+'/video/tos/sd.mp4']}},{'Bitrate':200,'PlayAddr':{'Width':360,'Height':640,'UrlList':[cdn+'/video/tos/hd.mp4',cdn+'/video/tos/sd.mp4','https://unrelated.example/bad.mp4']}}]}}
    payload = {'__DEFAULT_SCOPE__':{'webapp.video-detail':{'itemInfo':{'itemStruct':item(selected)}}}}
    neighbor_item = {'id':neighbor,'video':{'bitrateInfo':[{'Bitrate':999999,'PlayAddr':{'Width':1080,'Height':1920,'UrlList':[cdn+'/video/tos/wrong.mp4']}}]}}
    payload['neighbors']=[neighbor_item]
    def script(data): return '<script type="application/json" id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+json.dumps(data)+'</script>'
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
        for scenario in ['detail','feed','react','bad-hd','cors-relay','credential-required','external-anonymous','text-reject']:
            page=browser.new_page(); requests=[]; errors=[]
            page.on('pageerror',lambda e: errors.append(str(e)))
            link = '' if scenario=='react' else f'<a href="{base}/@selected/video/{selected}">selected</a>'
            initial = script(payload) if scenario in ('detail','bad-hd','cors-relay','credential-required','external-anonymous','text-reject') else ''
            if scenario=='external-anonymous': initial=initial.replace(cdn, 'https://v16-webapp.tiktokcdn-eu.com')
            page.set_content(f'<main><article>{link}<video id="chosen"></video></article><article><a href="{base}/@other/video/{neighbor}">other</a><video></video></article></main>'+initial)
            # In-memory fixtures: no navigation or requests to real TikTok/CDNs.
            page.evaluate('''({base,cdn,selected,detail,hd,sd,bad,cors,required,textReject})=>{window.requests=[];window.options=[];window.fetch=async (url,opts)=>{requests.push(String(url));options.push({url:String(url),credentials:opts.credentials,redirect:opts.redirect});if(required&&url.includes('/video/tos/')&&opts.credentials!=='include')return new Response(null,{status:403});if(textReject&&url.endsWith('/hd.mp4'))return new Response('WEBVTT',{headers:{'Content-Type':'text/plain; charset=utf-8'}});if(url===base+"/@selected/video/"+selected)return new Response(detail,{headers:{"Content-Type":"text/html"}});if(url===cdn+"/video/tos/hd.mp4"&&cors)throw new TypeError("NetworkError when attempting to fetch resource");if(url===cdn+"/video/tos/hd.mp4"&&bad)return new Response(null,{status:403});if(url===cdn+"/video/tos/hd.mp4"||url===cdn+"/video/tos/sd.mp4")return new Response(new Uint8Array(url.endsWith("/hd.mp4")?hd:sd),{headers:{"Content-Type":"video/mp4"}});throw Error("unexpected fetch")}}''',{'base':base,'cdn':('https://v16-webapp.tiktokcdn-eu.com' if scenario=='external-anonymous' else cdn),'selected':selected,'detail':script(payload),'hd':list(hd),'sd':list(sd),'bad':scenario=='bad-hd','cors':scenario=='cors-relay','required':scenario=='credential-required','textReject':scenario=='text-reject'})
            page.evaluate('''() => {const v=document.querySelector('#chosen');Object.defineProperty(v,'currentSrc',{value:'blob:https://www.tiktok.com/chosen'});Object.defineProperty(v,'duration',{value:1});window.nativeFns=[fetch,XMLHttpRequest.prototype.open,URL.createObjectURL,MediaSource.prototype.addSourceBuffer,SourceBuffer.prototype.appendBuffer];window.recordCount=0;window.MediaRecorder=new Proxy(MediaRecorder,{construct(){recordCount++;throw Error('unexpected recording')}});window.messages=[];addEventListener('message',e=>{if(e.data?.source==='blob-image-viewer')messages.push(e.data)}); }''')
            page.evaluate('''hd=>{window.relayCount=0;addEventListener('message',e=>{const m=e.data;if(m?.type==='tiktok-download-request'){relayCount++;const bytes=new Uint8Array(hd).buffer;postMessage({source:'blob-image-viewer',type:'tiktok-download-result',requestId:m.requestId,downloadId:m.downloadId,ok:true,bytes,mimeType:'video/mp4'},'*')}})}''',list(hd))
            if scenario=='react':
                page.evaluate('(item)=>{document.querySelector("#chosen")["__reactFiber$test"]={memoizedProps:{item}}}',item(selected))
            page.add_script_tag(content='((location)=>{'+(root/'media-viewer/bridge/page-bridge.js').read_text()+'})({hostname:"www.tiktok.com",origin:"https://www.tiktok.com",href:"https://www.tiktok.com/foryou",pathname:"/foryou"});')
            result=page.evaluate('''async () => {const done=new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('timeout: '+JSON.stringify(messages.slice(-5)))),16000);addEventListener('message',e=>{if(e.data?.type==='read-blob-result'&&e.data.requestId==='test'){clearTimeout(timeout);resolve(e.data)}})});postMessage({source:'blob-image-viewer',type:'read-blob',requestId:'test',kind:'video',url:'blob:https://www.tiktok.com/chosen'},'*');const out=await done;return {ok:out.ok,error:out.error,bytes:out.bytes?Array.from(new Uint8Array(out.bytes)):[],recordCount,hooksUnchanged:nativeFns.every((f,i)=>f===[fetch,XMLHttpRequest.prototype.open,URL.createObjectURL,MediaSource.prototype.addSourceBuffer,SourceBuffer.prototype.appendBuffer][i]),stages:messages.filter(m=>m.debug).map(m=>m.debug)};}''')
            assert result['ok'],result
            assert bytes(result['bytes'])==(sd if scenario in ('bad-hd','text-reject') else hd),f'{scenario}: returned wrong or re-encoded media'
            assert result['recordCount']==0 and result['hooksUnchanged'],result
            requests=page.evaluate('requests')
            assert not any('wrong.mp4' in url or 'unrelated.example' in url for url in requests),requests
            if scenario=='feed': assert base+f'/@selected/video/{selected}' in requests,requests
            assert page.evaluate('relayCount')==(1 if scenario=='cors-relay' else 0),scenario
            opts=page.evaluate('options')
            media_opts=[o for o in opts if '/video/tos/' in o['url']]
            assert media_opts and all(o['credentials']==('omit' if scenario=='external-anonymous' else 'include') and o['redirect']==('follow' if scenario=='external-anonymous' else 'error') for o in media_opts),opts
            if scenario=='text-reject': assert any('non-video response' in str(stage) for stage in result['stages']),result['stages']
            assert not errors,errors
            page.close();print(f'PASS: {scenario} original bytes, no recording, no hooks, no neighbor request')
        browser.close()
