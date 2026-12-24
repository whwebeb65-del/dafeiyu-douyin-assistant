import fs from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from '../Dafeiyu-local/resources/api-runtime/playwright-runtime.mjs';
import {patchChatContacts,patchReplyFormatting} from './patch.mjs';
import {patchChatViewport} from './chat-viewport-patch.mjs';
import {patchSnapshotRetry} from './snapshot-retry-patch.mjs';
import {patchCommentCardDom} from './shared-comment-patch.mjs';
import {patchQuotedBrowser} from './quoted-browser-patch.mjs';

const url=new URL('../Dafeiyu-local/resources/api-runtime/chat-browser.mjs',import.meta.url);
const original=fs.readFileSync(new URL('../.build/upstream/resources/api-runtime/chat-browser.mjs',import.meta.url));
const baseline=patchReplyFormatting('chat-browser',patchChatContacts(original));
const updated=patchQuotedBrowser(patchCommentCardDom(patchSnapshotRetry(patchChatViewport(baseline))));
if(!process.argv.includes('--candidate'))assert(fs.readFileSync(url).equals(Buffer.from(updated)),'Installed chat browser must match patch');
const load=src=>import('data:text/javascript;base64,'+Buffer.from(src.toString('utf8').replace(/from '(\.\/[^']+)'/g,(_,p)=>"from '"+new URL(p,url).href+"'")).toString('base64'));
const {ChatBrowser}=await load(updated);
const Legacy=(await load(original)).ChatBrowser;
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
 const page=await ctx.newPage();
 const fixture=`<!doctype html><meta charset="utf-8">
 <style>body{margin:0}#list{width:330px;height:300px;overflow:auto;overflow-anchor:none}
 #deck{position:relative;height:1500px}#deck>div{position:absolute;left:0;right:0;height:50px}</style>
 <div data-e2e="im-dialog"><div data-e2e="conversation-list" id="list"><div id="deck"></div></div></div>
 <script>
 const list=document.getElementById('list'),deck=document.getElementById('deck');
 window.clicks=0;document.addEventListener('click',()=>window.clicks++);
 let clock; window.delay=450;
 function paint(){
   const start=Math.max(0,Math.floor(list.scrollTop/50)-1);
   const end=Math.min(30,Math.ceil((list.scrollTop+300)/50)+1);
   deck.replaceChildren();
   for(let i=start;i<end;i++){
     const row=document.createElement('div');
     row.style.top=50*i+'px';row.dataset.e2e='conversation-item';row.dataset.conversationId='entry-'+i;row.dataset.conversationType='direct';
     const name=document.createElement('span');name.dataset.e2e='conversation-name';name.textContent=i===1||i===18?'同名好友':'测试好友'+i;
     row.append(name);deck.append(row);
   }
 }
 list.scrollTop=900;paint();
 list.addEventListener('scroll',()=>{clearTimeout(clock);if(window.delay>=0)clock=setTimeout(paint,window.delay)});
 </script>`;
 await ctx.route('**/*',r=>r.request().url()==='https://www.douyin.com/'&&r.request().isNavigationRequest()?r.fulfill({contentType:'text/html; charset=utf-8',body:fixture}):r.abort());
 const boot=async(delay=450)=>{await page.goto('https://www.douyin.com/');await page.evaluate(t=>window.delay=t,delay);await page.waitForTimeout(50)};
 const id=i=>'conv:'+createHash('sha256').update('native:entry-'+i).digest('hex');
 const read=(b,opts={},signal=AbortSignal.timeout(20000))=>b.contactList(page,signal,{preparedDialog:{blocked:false},...opts});
 const service=new ChatBrowser({controller:{}});
 const hinted=async(kind='commonPrivacyHintprivacyHintContainer',gap=0,offset=0)=>{
   await boot(25);
   await page.evaluate(({kind,gap,offset})=>{
     const banner=document.createElement('div');
     banner.className=kind;banner.style.height='44px';banner.textContent='模拟隐私提示';
     list.prepend(banner);deck.style.marginTop=gap+'px';
     list.scrollTop=offset;paint();
   },{kind,gap,offset});
   await page.waitForTimeout(70);
 };
 await hinted();
 const previous=new (await load(baseline)).ChatBrowser({controller:{}});
 await assert.rejects(read(previous,{locateId:id(1)},AbortSignal.timeout(420)),e=>e.name==='TimeoutError');
 const first=await read(service,{locateId:id(1)});
 assert(first.contacts.some(c=>c.id===id(1)));
 await hinted(undefined,0,22);
 const withBanner=await read(service,{enumerate:true});
 assert(withBanner.listDiscovery.scannedToEnd);
 assert.equal(new Set(withBanner.contacts.map(x=>x.id)).size,30);
 assert.equal(await page.locator('#list').evaluate(n=>n.scrollTop),22);
 assert.equal(await page.locator('.commonPrivacyHintprivacyHintContainer').count(),1);
 assert.equal(await page.evaluate(()=>window.clicks),0);
 for(const [kind,gap] of [['unknown',0],[undefined,30],[undefined,0]]){
   await hinted(kind,gap);
   if(!kind&&!gap)await page.evaluate(()=>{window.delay=-1;deck.firstElementChild.remove()});
   await assert.rejects(read(service,{locateId:id(1)},AbortSignal.timeout(450)),e=>e.name==='TimeoutError');
   assert.equal(await page.evaluate(()=>window.clicks),0);
 }
 console.log('Privacy banner reproduced, complete scan and partial scroll OK; unknown header, real gap and missing row rejected');
 await boot(850);
 const old=await read(new Legacy({controller:{}}),{locateId:id(1)});
 assert(!old.contacts.some(c=>c.id===id(1)));console.log('Old race reproduced');
 await boot(850);
 const head=await read(service,{locateId:id(1)});
 assert(head.contacts.some(c=>c.id===id(1)&&c.conversationType==='direct'));
 assert.equal(await page.locator('[data-deepseek-chat-id="'+id(1)+'"]').count(),1);
 assert.equal(await page.locator('#list').evaluate(n=>n.scrollTop),0);
 console.log('Slow first page and exact contact OK');
 await boot(260);
 const full=await read(service,{enumerate:true});
 assert(full.listDiscovery.scannedToEnd);assert.equal(full.contacts.length,30);
 assert.equal(new Set(full.contacts.map(c=>c.id)).size,30);
 assert.equal(full.contacts.filter(c=>c.displayName==='同名好友').length,2);
 assert.equal(await page.locator('#list').evaluate(n=>n.scrollTop),900);
 console.log('All rows and original scroll position OK');
 await boot(310);
 const last=await read(service,{locateId:id(29)});
 assert(last.contacts.some(c=>c.id===id(29)));
 assert.equal(await page.locator('[data-deepseek-chat-id="'+id(29)+'"]').count(),1);
 console.log('Last contact OK');
 await boot(100);
 const absent=await read(service,{locateId:id(77)});
 assert(!absent.contacts.some(c=>c.id===id(77)));assert.equal(await page.evaluate(()=>window.clicks),0);
 console.log('Missing recipient unchanged, no clicks');
 await boot(-1);
 await assert.rejects(read(service,{locateId:id(1)},AbortSignal.timeout(350)),e=>e.name==='TimeoutError');
 assert.equal(await page.evaluate(()=>window.clicks),0);console.log('Cancellation while redrawing OK');
 await boot(100);
 await page.evaluate(()=>document.getElementById('deck').children[1].dataset.conversationId='entry-17');
 await assert.rejects(read(service,{enumerate:true}),/歧义/);
 assert.equal(await page.evaluate(()=>window.clicks),0);console.log('Ambiguous IDs rejected');
}finally{await browser.close()}
