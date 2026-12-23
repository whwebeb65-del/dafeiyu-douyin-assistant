import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from '../Dafeiyu-local/resources/api-runtime/playwright-runtime.mjs';
import {observeOwner,ownerQuiet,afterOutgoing,quietMs,snapshotStage,needsListRecovery,recoverList} from './owner-quiet.mjs';

if (!process.argv.includes('--candidate')) assert.equal(
  readFileSync(new URL('./owner-quiet.mjs',import.meta.url),'utf8'),
  readFileSync(new URL('../Dafeiyu-local/resources/api-runtime/owner-quiet.mjs',import.meta.url),'utf8'));
const now=Date.parse('2026-12-15T16:01:00Z');
const iso=diff=>new Date(now+diff).toISOString();
const out={id:'mine',sender:'outgoing',nativeServerMessageBound:true,identitySource:'dom-message-id',
  nativeCreatedAt:iso(-120000),kind:'text',arrivalClassification:'baseline'};
const api={id:'api',sender:'outgoing',identitySource:'api-message-id',apiServerMessageBound:true,
  serverConfirmed:true,timestampMs:now-1000,createdAt:iso(-1000)};
const receipts={history:()=>[{recipientId:'a',messageId:'machine',confirmed:true},{recipientId:'b',messageId:'mine',confirmed:true}]};
let mark={};
assert(observeOwner(mark,'a',[out],receipts,now));
assert.equal(mark.ownerQuietUntil,now+180000);
assert(!observeOwner(mark,'a',[out],receipts,now+90000));
assert(!ownerQuiet(mark,now+180000));
assert(observeOwner(mark,'a',[api],receipts,now));
assert.equal(mark.ownerQuietUntil,now+299000);
assert(!ownerQuiet(JSON.parse(JSON.stringify(mark)),now+299000));
for (const override of [{pending:true},{failed:true},{serverConfirmed:false},{sent:false},{nonReplyableNotice:true},
    {kind:'system'},{direction:'incoming'},{sender:'incoming'},{nativeCreatedAt:iso(-quietMs)},
    {id:'machine'},{nativeServerMessageBound:false,timestamp:iso(0)}]){
  assert(!observeOwner({},'a',[{...out,...override}],receipts,now));
}
const unbound={sender:'outgoing',id:'tail',arrivalClassification:'new-tail'};
mark={};
assert(observeOwner(mark,'a',[unbound],receipts,now));
assert(!observeOwner(mark,'a',[unbound],receipts,now+5000));
assert(!observeOwner(mark,'a',[unbound],receipts,now+quietMs+1));
assert(!ownerQuiet(mark,now+quietMs+1));
const a={sender:'incoming',id:'a'},b={sender:'incoming',id:'b'};
assert.deepEqual(afterOutgoing([a,b],[a,out,b]),[b]);
const service={};
assert.equal(snapshotStage('会话导航节点正在重绘。'),'navigation');
assert.equal(snapshotStage('会话列表仍在更新，等待下一次可靠检查。'),'list');
for(const id of ['a','a','b'])assert(!needsListRecovery(service,id,'list',now));
assert(!needsListRecovery(service,'c','messages',now));
assert(needsListRecovery(service,'c','navigation',now+1));
for(const id of ['a','b','c'])assert(!needsListRecovery(service,id,'list',now+3000));
console.log('PASS: midnight, native timestamps, receipt IDs, ignored rows, one-time fallback, mixed batch, recovery threshold');

const edge=await chromium.launch({channel:'msedge',headless:true});
try {
  const context=await edge.newContext({offline:true,serviceWorkers:'block'});
  const page=await context.newPage();
  await context.route('**/*',r=>r.request().url()==='https://www.douyin.com/'?
    r.fulfill({contentType:'text/html',body:'<section data-e2e="im-dialog"><div data-e2e="conversation-list" style="height:100px;overflow:auto"><div data-e2e="conversation-item" style="height:1500px"></div></div><textarea></textarea></section>'}):r.abort());
  await page.goto('https://www.douyin.com/');
  await page.evaluate(()=>{
    window.name='deepseek-douyin-api-chat';
    document.hasFocus=()=>false;
    document.querySelector('div').scrollTop=400;
    window.clicks=0;
    document.addEventListener('click',()=>window.clicks++);
  });
  let calls=0,foreground=false,blocked=false;
  const browser={
    withPage:fn=>fn(page),async assertAutomaticPrepareSafe(s,fn){fn()},
    isForeground:async()=>foreground,dialog:async()=>({blocked}),
    returnToConversationList:async()=>{calls++},
    contactList:async()=>({contacts:[{}]})
  };
  const run=(signal=new AbortController().signal)=>recoverList(browser,signal,()=>{});
  foreground=true;assert(!await run());foreground=false;
  blocked=true;assert(!await run());blocked=false;
  await page.locator('textarea').fill('本地模拟草稿');
  assert(!await run());
  assert.equal(await page.locator('textarea').inputValue(),'本地模拟草稿');
  await page.locator('textarea').fill('');
  await assert.rejects(run(AbortSignal.abort()),e=>e.name==='AbortError');
  assert.equal(calls,0);
  assert.equal(await page.locator('div').first().evaluate(e=>e.scrollTop),400);
  assert(await run());
  assert.equal(calls,1);
  assert.equal(await page.locator('div').first().evaluate(e=>e.scrollTop),0);
  assert.equal(await page.evaluate(()=>window.clicks),0);
  console.log('PASS: simulated foreground, verification, draft, abort and scroll recovery');
} finally {await edge.close()}
