import {readFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {registerHooks} from 'node:module';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {sharedCommentPatch} from './shared-comment-patch.mjs';
import {sharedReadingPatch} from './shared-reading-patch.mjs';

const seed=resolve(fileURLToPath(new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url)));
const runtime=name=>import(pathToFileURL(join(seed,name+'.mjs')).href);
if(!readFileSync(join(seed,'core.mjs'),'utf8').includes('watchPrivateToEnd')){
  const sources=sharedReadingPatch(seed,sharedCommentPatch(seed));
  registerHooks({resolve(specifier,context,next){
    if(specifier==='./shared-reading.mjs'&&context.parentURL?.startsWith('file:')&&fileURLToPath(context.parentURL)===join(seed,'core.mjs'))
      return {url:pathToFileURL(join(seed,'shared-reading.mjs')).href,shortCircuit:true};
    return next(specifier,context);
  },load(url,context,next){
    const source=url.startsWith('file:')&&sources.get(fileURLToPath(url));
    return source?{format:'module',source,shortCircuit:true}:next(url,context);
  }});
}
const {chromium}=await runtime('playwright-runtime');
const {BrowserController,observeChatSharedWork}=await runtime('core');
const {ChatService}=await runtime('chat-service');
const {ChatAgent}=await runtime('chat-agent');
const videoId='1234567890123456789',url='https://www.douyin.com/video/'+videoId;
const contact={id:'conv:'+'d'.repeat(64),isGroup:false,name:'测试',identityVerified:true,
  identityBinding:'binding:'+'d'.repeat(64),identityKind:'native-conversation',identityVersion:2,
  identityHash:'d'.repeat(64),verifiedAt:new Date().toISOString(),authorizationKind:'manual'};
const card={id:'msg:'+'a'.repeat(64),text:'',sender:'incoming',kind:'video',
  media:{type:'shared-work',videoId,url,isPhotoGallery:false,understandingScope:'card-cover-and-dom-metadata'}};
const dir=mkdtempSync(join(tmpdir(),'fish-offline-'));
const policyFile=join(dir,'chat-policy.json');
writeFileSync(policyFile,JSON.stringify({version:1,enabled:true,allowlist:[contact]}));
let browser;
try {
  browser=await chromium.launch({channel:'msedge',headless:true});
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  const page=await ctx.newPage();
  // A six-second silent ffmpeg testsrc2 pattern. No account, device or network.
  const data=readFileSync(new URL('sample-pattern.webm',import.meta.url)).toString('base64');
  await page.setContent('<video muted playsinline preload="auto"></video>');
  const player=page.locator('video');
  await player.evaluate((v,b64)=>{
    v.src=URL.createObjectURL(new Blob([Uint8Array.from(atob(b64),c=>c.charCodeAt(0))],{type:'video/webm'}));
  },data);
  await page.waitForFunction(()=>document.querySelector('video').readyState>=2);
  let seconds=0, commentReads=0, requests=0;
  const logs=[];
  const inspector={
    page,close:async()=>{},currentVideo:async()=>player,checkVideoLimits:async()=>{},
    getMediaAdapter:async()=>({settings:async()=>({enabled:false})}),
    async state(){
      const props=await player.evaluate(v=>({time:v.currentTime,duration:v.duration,loop:v.loop,ended:v.ended,
        playbackRate:v.playbackRate,paused:v.paused,readyState:v.readyState}));
      return {video:{id:videoId,...props}};
    },
    async execute(action,args,{signal}={}){
      if(action==='douyin_open_video'){assert.equal(args.url,url);return;}
      if(action==='douyin_pause')return player.evaluate(v=>v.pause());
      if(action==='douyin_observe')return BrowserController.prototype.captureSharedFrames.call(this,args.seconds,signal);
      throw Error('Unexpected '+action);
    },
    async readPublicComments(target){
      assert.equal(target.videoId,videoId);assert.equal(target.limit,5);
      assert(await player.evaluate(v=>v.paused));
      commentReads++;
      return {videoId,status:'ready',rows:[{text:'片尾颜色变了',authorReplies:[{text:'下期再换'}],
        authorName:'隐藏的昵称',profileId:'个人资料'},...Array.from({length:5},(_,i)=>({text:'第'+(i+2)+'条'}))]};
    }
  };
  const service=Object.assign(Object.create(ChatService.prototype),{
    policyFile,log:(type,value)=>logs.push({type,...value}),
    readConversation:async()=>({messages:[card],contact,conversation:contact}),
    browser:{captureMessage:async()=>({messageId:card.id,media:card.media,frames:[]}),
      openSharedVideo:async()=>({videoId,url})},
    videoLimits:{privateVideoSchedule:()=>({allowed:true}),recordPrivateVideo:n=>{seconds+=n;}},
    observeSharedWork:async input=>{
      assert(input.includeComments&&input.privateVideoAccess);
      return observeChatSharedWork({...input,createInspector:()=>inspector,
        createWatch:()=>({state:()=>({running:false}),claimManual:()=>()=>{},close:async()=>{}})});
    }
  });
  async function model(result){
    let content;
    const agent=new ChatAgent({config:{},replyProvider:async({messages})=>{
      requests++;content=JSON.stringify(messages);return {text:'原来结尾还换了个颜色'};
    }});
    await agent.reply({messages:[card],conversation:{isGroup:false,displayName:contact.name},
      mediaObservations:[result],replyToIds:[card.id]});
    return content;
  }
  for(const loop of [false,true]){
    await player.evaluate((v,repeat)=>{v.loop=repeat;v.currentTime=2.1;},loop);
    await page.waitForFunction(()=>!document.querySelector('video').seeking);
    const [read]=await service.collectReplyMedia(contact,[card],AbortSignal.timeout(25000));
    assert.equal(read.watchOutcome?.fullVideoObserved,true,JSON.stringify({loop,events:logs.map(l=>l.code),note:read.note}));
    assert(read.frames[0].time<0.8 && read.frames.at(-1).time>5 && read.frames.length<=4);
    assert.equal(read.watchOutcome.segments>=2,true);
    const content=await model(read);
    assert.match(content,/片尾颜色变了/);assert.match(content,/下期再换/);
    assert.match(content,/continuousFromStart/);assert.match(content,/image_url/);
    assert.doesNotMatch(content,/隐藏的昵称|个人资料|第6条/);
    assert.doesNotMatch(await model({...read,comments:{...read.comments,videoId:'888'}}),/片尾颜色变了/);
    console.log('PASS: decoder',loop?'loop':'ended',read.watchOutcome.segments,'segments',
      read.frames.map(f=>f.time.toFixed(2)).join(', '),'seconds');
  }
  assert.equal(requests,4);assert.equal(commentReads,2);assert(Math.abs(seconds-12)<0.2);
  assert.equal(logs.filter(l=>l.code==='PLAYED_TO_END').length,2);
  assert.doesNotMatch(JSON.stringify(logs),/片尾颜色变了|隐藏的昵称/);
}finally{
  await browser?.close();
  unlinkSync(policyFile);rmdirSync(dir);
}
