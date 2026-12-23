import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { binding,observe,considerOpening,nextOpening,shareOptions,limitShare,validateOpening } from '../Dafeiyu-local/resources/api-runtime/friend-outreach.mjs';
import { OutboundCoordinator } from '../Dafeiyu-local/resources/api-runtime/outbound-send.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dfy-outreach-'));
const now=Date.parse('2026-12-15T07:30:00Z'), h=3600000;
const write=(name,data)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(data));
const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name+'.json'),'utf8'));
const make=k=>({name:'朋友'+k,id:'conv:'+k.repeat(64),identityHash:k.repeat(64),
  identityVersion:2,verifiedAt:new Date(now-7*h).toISOString(),identityVerified:true,identityKind:'rendered-user',identityBinding:'binding:'+k.repeat(64),
  relationshipStatus:'unavailable',followed:null,authorizationKind:'existing-conversation',isGroup:false});
const c=make('a'),b=make('b'),outside=make('c'), group={...make('d'),isGroup:true};
const mark={status:'ready',unanswered:[]}, all=[c,b,group,outside];
const policy=enabled=>write('friend-interactions-policy',{version:1,enabled});
const messages=['单机游戏还挺好玩','确实'].map((text,i)=>({id:'m'+i,kind:'text',sender:i?'outgoing':'incoming',
  nativeCreatedAt:new Date(now-(6-i)*h).toISOString(),text,latestEndVerified:true}));
const snap=p=>({contact:p,conversation:p,dayEvidence:{chronology:'oldest-first',latestEndVerified:true}});
const seed=()=>{for(const p of all) observe(dir,p,messages,snap(p),now)};
const possible=(p=c,t=now)=>nextOpening(dir,p,mark,messages,t);
const days='2026-12-15';
let submitted=0, model=0, revoke=false, uncertain=false, reply='那个游戏你玩到哪了';
const chat={running:true,stateDir:dir,assertOwned(){},log(){},outbound:new OutboundCoordinator({stateDir:dir}),
  agent:{config:{apiKey:'test-key',baseUrl:'https://local.invalid',model:'mock'},fetchImpl:async (url,opt)=>{
    assert(url.startsWith('https://local.invalid/'));assert(!opt.body.includes(c.name));assert(!opt.body.includes('test-key'));
    model++;if(revoke) policy(false);
    return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:reply}}]})};
  }},browser:{sendMessage:async (id,text,opt)=>{
    assert.equal(id,c.id);assert.equal(text,reply);assert.deepEqual(opt.expectedMessageIds,['m0','m1']);
    assert(opt.backgroundOnly && opt.expectedMessageEvidence.latestEndVerified);
    assert(opt.authorize({recipientId:id,phase:'before-click'}));const release=opt.authorize.beginDispatch();
    try{submitted++;return {confirmed:!uncertain,deliveryUncertain:uncertain,messageId:'fake'+submitted};}finally{release();}
  }}};
const run=()=>considerOpening(chat,c,mark,snap(c),messages,new AbortController().signal,()=>now);
const history=rows=>write('friend-outreach-history',{version:1,rows});
try{
  policy(true);
  write('chat-policy',{version:1,enabled:true,allowlist:all});
  write('chat-watermarks',{contacts:Object.fromEntries(all.map(p=>[p.id,mark]))});
  write('friend-outreach-policy',{version:1,enabled:true,bindings:[binding(c),binding(b)]});
  seed();
  assert(possible()); assert(!possible(group)); assert(!possible(outside));assert(!possible(c,now+7*h));
  assert(!nextOpening(dir,c,{...mark,pending:{}},messages,now));
  assert(!nextOpening(dir,c,mark,[...messages,{...messages[0]}],now));
  assert.deepEqual(shareOptions(dir,now).recipients.map(r=>r.id),[c.id,b.id]);
  assert.equal(shareOptions(dir,now).dailyRemaining,3);
  for(const t of [now+7*h,Date.parse('2026-12-15T16:00:00Z'),now+12*h,now+18*h]){
    for(const p of all) observe(dir,p,messages,snap(p),t);
    assert.deepEqual(shareOptions(dir,t).recipients.map(r=>r.id),[c.id,b.id]);
    assert.equal(shareOptions(dir,t).dailyRemaining,3);
    assert(!possible(c,t));
  }
  seed();
  const opts=limitShare(dir,{enabled:true,recipients:all},now);
  assert.equal(opts.recipients.length,2);assert.deepEqual(opts.recipients[0].topics,['游戏']);
  const widened=[c,b,...Array.from('012345678',make)].map(binding);
  write('friend-outreach-policy',{version:1,enabled:true,bindings:widened});
  assert(possible());assert(!possible(outside));assert(!possible(group));
  assert.equal(limitShare(dir,{enabled:true,recipients:all},now).recipients.length,2);
  write('friend-outreach-policy',{version:1,enabled:true,bindings:[...widened,widened[0]]});
  assert(!possible());assert(!shareOptions(dir,now).recipients.length);
  write('friend-outreach-policy',{version:1,enabled:true,bindings:[binding(c),binding(b)]});
  observe(dir,c,[{...messages[0],text:'别给我发了'},messages[1]],snap(c),now);
  assert(!possible());assert.equal(shareOptions(dir,now).recipients.length,1);
  observe(dir,c,messages,snap(b),now);assert(!possible());seed();
  for(const text of ['SKIP','在吗','我给你转账','这是test-key','https://local.invalid','单机游戏还挺好玩']) assert(!validateOpening(text,messages,'test-key'));
  assert(validateOpening('那游戏咋样\n好玩不',messages,'test-key'));
  policy(false);await run();assert.equal(model,0);assert(!shareOptions(dir,now).recipients.length);policy(true);
  revoke=true;await run();assert.equal(model,1);assert.equal(submitted,0);policy(true);revoke=false;history([]);
  reply='SKIP';await run();assert.equal(submitted,0);history([]);
  reply='那个游戏你玩到哪了';await run();await run();assert.equal(submitted,1);
  assert.equal(read('friend-outreach-history').rows[0].stage,'sent');
  assert(!JSON.stringify(read('friend-outreach-history')).includes(reply));
  assert.equal(shareOptions(dir,now).recipients.length,1);
  history([]);uncertain=true;await run();await run();assert.equal(submitted,2);
  assert.equal(read('friend-outreach-history').rows[0].stage,'uncertain');
  history([{stage:'sent',at:now-5*h,key:binding(b)},{stage:'sent',at:now-4*h,key:binding(outside)}]);
  assert(!possible());history([]);
  const reserved={operationId:'x',recipientId:c.id,day:days,startedAt:new Date(now).toISOString(),status:'reserved'};
  write('share-ledger',{version:1,days:{[days]:2},operations:[reserved]});
  assert.equal(shareOptions(dir,now).dailyRemaining,1);
  assert.deepEqual(shareOptions(dir,now).recipients.map(r=>r.id),[b.id]);
  assert(!possible(c)); // One proactive contact per friend across both channels.
  write('share-ledger',{version:1,days:{[days]:3},operations:[reserved]});
  assert(!possible());assert(!shareOptions(dir,now).recipients.length);
  assert.equal(shareOptions(dir,now).dailyRemaining,0);
  assert.equal(shareOptions(dir,now,'x').dailyRemaining,1);
  assert(shareOptions(dir,now,'x').recipients.some(p=>p.id===c.id));
  assert(!shareOptions(dir,now,'unknown').recipients.length);
  const midnight=Date.parse('2026-12-15T16:00:00Z');
  for(const p of all) observe(dir,p,messages,snap(p),midnight-1);
  assert.equal(shareOptions(dir,midnight-1).dailyRemaining,0);
  assert.equal(shareOptions(dir,midnight).dailyRemaining,3);
  assert.deepEqual(shareOptions(dir,midnight).recipients.map(r=>r.id),[b.id]);
  console.log('PASS: consent, identity, opt-out, quiet hours, context, mock model, guarded dispatch, cross-channel caps, uncertain delivery, no real messages');
} finally {
  for(const entry of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,entry));
  fs.rmdirSync(dir);
}
