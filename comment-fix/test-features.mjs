import {patchPublicReplyService} from './public-reply-service-patch.mjs';
import {patchReadingCore} from './shared-reading-patch.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from '../Dafeiyu-local/resources/api-runtime/playwright-runtime.mjs';
import {patchSwitch,patchCommentAgent} from './patch.mjs';
import {dialoguePatch} from './dialogue-patch.mjs';

const seed=new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url);
const base=new URL('../.build/upstream/resources/api-runtime/',import.meta.url);
const code=(file,fn)=>{
  let expected=fn(fs.readFileSync(new URL(file,base)));
  if(file==='core.mjs'){
    const loc=fileURLToPath(seed), target=path.join(loc,file);
    expected=dialoguePatch(loc,new Map([[target,expected]]),'core').get(target);
    expected=patchReadingCore(expected);
  }else if(file==='public-comment-agent.mjs'){
    // Replay both transport changes on the original agent, independently of the installed file.
    for(const [before,after] of [
      ["import { redact, watchDecisionMessages } from './api-agent.mjs?v=9';",
       "import { encodeModelRequest, redact, watchDecisionMessages } from './api-agent.mjs?v=9';"],
      ['body: JSON.stringify({ model: this.config.model,',
       'body: encodeModelRequest(this.config, { model: this.config.model,']
    ]){
      assert.equal(expected.split(before).length,2,'Expected one occurrence of '+before);
      expected=expected.replace(before,()=>after);
    }
    expected=patchPublicReplyService(file,expected);
  }
  if(!process.argv.includes('--candidate'))assert(fs.readFileSync(new URL(file,seed)).equals(Buffer.from(expected)),file);
  return expected;
};
const agentSource=code('public-comment-agent.mjs',patchCommentAgent);
const api=await import('data:text/javascript;base64,'+Buffer.from(agentSource.replace(/from '(\.\/[^']+)'/g,(_,m)=>"from '"+new URL(m,seed).href+"'")).toString('base64'));
const agent=new api.PublicCommentAgent();
const videoId='1234567890123456789';
const choose=async (text)=>agent.generate({
  observation:{state:{video:{id:videoId,title:'本地模拟',duration:20,time:2}},frames:[{videoId,time:2,mimeType:'image/png',data:'AAAA'}]},
  decisionProvider:async ({system})=>{assert(system.includes('最多30字'));return {text:JSON.stringify({text})};}
});
for(const s of ['他一回头我就知道要坏事了','这俩谁先松手啊','好家伙，猫先躲了','那一下眼神也太慌了'])assert.equal((await choose(s)).text,s);
for(const s of ['结合这几帧来看，表现十分到位','这个镜头展现了角色的成长','细节拉满','事情大概就是这么一回事所以我们从这里可以很清晰地看到作者想要传达给观众的那份情感','真不错！','你好。再见。',null])assert.equal((await choose(s)).text,null);
await assert.rejects(choose('加我微信'));
console.log('Public style: 12 checks passed');
const newCode=code('core.mjs',patchSwitch);
function inspector(source){
  const a=source.indexOf('const inspectSwitchInput=')+'const inspectSwitchInput='.length;
  const b=source.indexOf('const identity=state=>',a);
  assert(a>25&&b>a);
  return Function('return ('+source.slice(a,b).trim().replace(/;$/,'')+')')();
}
const legacy=inspector(fs.readFileSync(new URL('core.mjs',base),'utf8'));
const inspect=inspector(newCode);
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1440,height:900}});
 const page=await ctx.newPage();
 const html=`<!doctype html><style>body{margin:0}video{position:absolute;left:160px;width:866px;height:785px;top:56px}.prev video{width:1212px;height:833px;top:-789px}</style>
 <div class="deck">
 <div class="prev" data-e2e="feed-live"><video></video></div>
 <div data-e2e="feed-active-video" data-e2e-vid="${videoId}" class="video_${videoId}">
 <video></video><div class="video-info-detail"><a href="/video/${videoId}">当前作品</a></div>
 </div></div>
 <script>for(const v of document.querySelectorAll('video'))Object.defineProperty(v,'readyState',{value:4});</script>`;
 await ctx.route('**/*',r=>r.request().isNavigationRequest()&&r.request().url()==='https://www.douyin.com/'?r.fulfill({body:html,contentType:'text/html; charset=utf-8'}):r.abort());
 const wanted='video:'+videoId;
 const check=(fn=inspect)=>page.evaluate(fn,{action:'read',expectedIdentity:wanted});
 for(const key of ['preload','normal','two-active','same-id','wrong-id','other-playing','competing','comment-media','private','captcha']){
   await page.goto('https://www.douyin.com/');
   await page.evaluate(({key,id})=>{
    const prev=document.querySelector('.prev'),active=document.querySelector('[data-e2e="feed-active-video"]'),v=prev.querySelector('video');
    if(key==='normal')prev.remove();
    if(key==='two-active')prev.dataset.e2e='feed-active-video';
    if(key==='same-id')prev.dataset.e2eVid=id;
    if(key==='wrong-id')active.dataset.e2eVid='89123';
    if(key==='other-playing')Object.defineProperty(v,'paused',{value:false});
    if(key==='competing')v.style.top='32px';
    if(key==='comment-media'){prev.dataset.e2e='comment-item';active.append(prev);Object.assign(v.style,{width:'80px',height:'48px',top:'140px',left:'1110px'})}
    if(key==='private'||key==='captcha'){const n=document.createElement('div');n.textContent='test';if(key==='captcha')n.id='captcha_container';else n.dataset.e2e='im-dialog';document.body.append(n);}
   },{key,id:videoId});
   if(key==='preload')assert.equal(await check(legacy),null,'Original failure must reproduce');
   assert.equal(await check(),['preload','normal','comment-media'].includes(key)?wanted:null,key);
   console.log(key,'OK');
 }
 if(!process.argv.includes('--candidate')){
   const {BrowserController, readPageState}=await import(new URL('core.mjs',seed));
   await page.goto('https://www.douyin.com/');
   const next='2234567890123456789';
   await page.evaluate(id=>{
     const btn=document.createElement('button');
     btn.dataset.e2e='video-switch-next-arrow';
     btn.textContent='下一条';
     btn.style.cssText='position:fixed;right:10px;top:45%;width:68px;height:40px';
     window.clicks=0;
     btn.onclick=()=>{
       window.clicks++;
       const active=document.querySelector('[data-e2e="feed-active-video"]');
       active.className='video_'+id;
       active.dataset.e2eVid=id;
       active.querySelector('a').href='/video/'+id;
     };
     document.body.append(btn);
   },next);
   const local={page, state:()=>page.evaluate(readPageState),checkVideoLimits:async()=>{}};
   const outcome=await BrowserController.prototype.switchVideo.call(local,1,AbortSignal.timeout(9000),{recordLearning:false,expectedVideoId:videoId});
   assert.equal(outcome.changed,true,outcome.reasonCode);
   assert.equal(outcome.switchConfirm,'stable');
   assert.equal(outcome.after.id,next);
   assert.equal(await page.evaluate(()=>window.clicks),1);
   console.log('Offline switch: one click and stable target verified');
 }
}finally{await browser.close()}
