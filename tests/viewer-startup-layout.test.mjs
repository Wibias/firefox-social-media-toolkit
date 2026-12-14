import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const root=new URL("..", import.meta.url);
const scripts=["media-viewer/lib/blob-image-utils.js","media-viewer/lib/instagram-images.js","media-viewer/content/content.js"];
const source=scripts.map(p=>readFileSync(new URL(p,root),"utf8"));
for (const shape of ["siblings","tiles","video-overlap"]) test(`generic startup pass reuses geometry: ${shape}`, t => {
  const n=300;
  const timers=new Map();let seq=0,rects=0,nodes=0,queries=0;
  const setTimeout=(f,delay)=>{timers.set(++seq,{f,delay});return seq;};
  const clearTimeout=id=>timers.delete(id);
  const el=()=>({
    dataset:{},tagName:"DIV",style:{setProperty(){},removeProperty(){}},children:[],
    getAttribute(){return null;},setAttribute(){},addEventListener(){},removeEventListener(){},
    appendChild(n){n.parentElement=this;this.children.push(n);},append(...a){for(const x of a)this.appendChild(x);},
    contains(){return true;},closest(){return null;},querySelector(){return null;},remove(){},
  });
  const docEl=el(),body=el();docEl.appendChild(body);
  const wrap=el();body.appendChild(wrap);
  const imgs=Array.from({length:n},(_,i)=>Object.assign(el(),{
    tagName:"IMG", src:"https://site.test/"+i+".jpg",currentSrc:"https://site.test/"+i+".jpg",
    naturalWidth:360,naturalHeight:220,alt:"",title:"",
    getBoundingClientRect(){rects++;const y=(i/8|0)*120;return {width:160,height:100,left:i%8*170,top:y,right:i%8*170+160,bottom:y+100};},
  }));
  if(shape==="video-overlap") {
    const video=Object.assign(el(),{
      tagName:"VIDEO",currentSrc:"blob:https://site.test/video",
      getBoundingClientRect:imgs[0].getBoundingClientRect
    });
    imgs.push(video);
  }
  function imageQuery(list){return s=>{if(s!=="img, video") return []; queries++;return list;};}
  wrap.querySelectorAll=imageQuery(imgs);
  for (const im of imgs) {
    if(shape!=="tiles") wrap.appendChild(im);
    else { const tile=el();tile.querySelectorAll=imageQuery([im]);wrap.appendChild(tile);tile.appendChild(im); }
  }
  const doc={documentElement:docEl,body,createElement:()=>{nodes++;return el()},createElementNS:()=>{nodes++;return el()},querySelectorAll:imageQuery(imgs),
    addEventListener(){},removeEventListener(){},dispatchEvent(){}};
  const getComputedStyle=()=>({overflow:"visible",position:"static"});
  const win={innerWidth:1440,innerHeight:900,setTimeout,clearTimeout,addEventListener(){},removeEventListener(){},postMessage(){},getComputedStyle};
  const ctx=vm.createContext({document:doc,window:win,location:new URL("https://site.test/"),Event,URL,getComputedStyle,
    setTimeout,clearTimeout,MutationObserver:class{observe(){}},browser:{storage:{local:{get:async()=>({})}},runtime:{onMessage:{addListener(){}}}}});
  source.forEach((s,i)=>vm.runInContext(s,ctx,{filename:scripts[i]}));
  const startup={rects,nodes,queries};
  for(const [id,t] of timers)if(t.delay===90){timers.delete(id);t.f();break;}
  t.diagnostic(JSON.stringify({n,shape,startup,total:{rects,nodes,queries}}));
  const buttons=docEl.children.filter(node=>node.tagName==="DIV"&&"kind" in node.dataset);
  assert.equal(buttons.length,imgs.length,"media controls stay registered");
  if(shape==="video-overlap") {
    assert.equal(buttons[0].hidden,true,"the covered poster does not compete with the video control");
    assert.equal(buttons[1].hidden,false,"a nearby ordinary image still has its control");
    assert.equal(buttons.at(-1).hidden,false,"the visible video keeps its control");
  }
  assert.ok(rects<=n*4, `layout should be linear in layout reads; got ${rects} for ${n} images`);
  assert.ok(queries<=n*2+1, `should not repeatedly enumerate entire sibling groups: ${queries}`);
});
