import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {mock} from 'node:test';
import {patchQuotedService} from './quoted-service-patch.mjs';

// Isolated mailbox, fake clock and array-only browser. Exercise the actual
// policy, watermark, archive, dispatch lock and outbound receipt code.
const root=resolve(tmpdir()), stateDir=fs.mkdtempSync(join(root,'dfy-quoted-'));
const file=name=>join(stateDir,name);
const write=(name,obj)=>fs.writeFileSync(file(name),JSON.stringify(obj));
const env={DOUYIN_RUNTIME_LOCATION_FILE:file('runtime-location.json'),DOUYIN_STATE_DIR:stateDir,
  DEEPSEEK_SHARED_MEMORY_DB:file('scratch.sqlite'),DOUYIN_PERSONA_FILE:file('card.md')};
const previous=Object.keys(env).map(key=>[key,process.env[key]]);
const iso=()=>new Date().toISOString();
const advance=ms=>mock.timers.setTime(Date.now()+ms);
const api=new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url);
try {
  Object.assign(process.env,env);
  mock.timers.enable({apis:['Date'],now:Date.parse('2026-01-10T21:00:00Z')});
  const installed=fs.readFileSync(new URL('chat-service.mjs',api),'utf8');
  const patched=installed.includes('function stageQuotedReplies(')?installed:patchQuotedService(installed);
  const src=patched.replace(/from '(\.\/[^']+)'/g,(_,p)=>"from '"+new URL(p,api).href+"'");
  const {ChatService,mapQuotedBacklog}=await import('data:text/javascript;base64,'+
    Buffer.from(src+'\nexport {mapQuotedBacklog};').toString('base64'));
  const {messageFingerprint,messageContent,mapBacklogMessages}=await import(new URL('chat-message.mjs',api));
  const {OutboundCoordinator}=await import(new URL('outbound-send.mjs',api));
  const contact={id:'conv:'+'a'.repeat(64),name:'模拟单聊',isGroup:false,identityVerified:true,
    identityVersion:2,identityKind:'native-conversation',identityHash:'a'.repeat(64),
    identityBinding:'binding:'+'a'.repeat(64),followed:true,authorizationKind:'following',verifiedAt:iso()};
  const {id}=contact;
  const policy={version:1,enabled:true,allowlist:[contact]};
  write('chat-policy.json',policy);
  write('friend-interactions-policy.json',{version:1,enabled:true});
  write('friend-outreach-policy.json',{version:1,enabled:false,bindings:[]});
  let sequence=0;
  function fixture() {
    const rows=[],seen=new Set(),asked=[],sent=[],attempts=[];
    const hooks={};
    function append(text,sender='incoming',media) {
      const m={id:'msg:'+(++sequence).toString(16).padStart(64,'0'),text,kind:media?.type==='shared-work'?'video':media?'unknown':'text',
        sender,direction:sender,identitySource:'dom-message-id',nativeCreatedAt:iso(),nativeServerMessageBound:true,
        latestEndVerified:true,serverConfirmed:true,failed:false,pending:false,...(media?{media}:{})};
      rows.push(m);
      return m;
    }
    function snapshot(baseline=false) {
      const messages=rows.map(m=>{
        const fresh=!baseline&&!seen.has(m.id);
        seen.add(m.id);
        return {...m,arrivalClassification:baseline?'baseline':fresh?'new-tail':'known-old-window',eligibleForReply:fresh};
      });
      return {messages,contact,conversation:{id,isGroup:contact.isGroup},chronology:'oldest-first',latestEndVerified:true};
    }
    const service=Object.assign(Object.create(ChatService.prototype),{
      stateDir,policy,policyFile:file('chat-policy.json'),watermarkFile:file('chat-watermarks.json'),
      stopFile:file('chat-stop.request.json'),guardFile:file('chat-control.guard'),logFile:file('chat-events.jsonl'),
      events:[],watermarks:{version:1,contacts:{},days:{}},running:true,runId:'offline',
      abort:new AbortController(),incomingPriority:new Set(),replyQualifications:new Map(),
      supersededQualifications:new Map(),outbound:new OutboundCoordinator({stateDir}),
      assertOwned(){},requestPoll(){},async collectReplyMedia(){return [];},
      agent:{async reply(input) {
        asked.push(input);
        if (input.quotedReply) {
          assert.deepEqual(input.replyToIds,[input.messages.at(-1).id]);
          assert.deepEqual(input.outputCatalog,[]);
        }
        const hook=hooks.model; delete hooks.model; hook?.();
        return {text:'模拟短回复'};
      }},
      browser:{async readConversation(){return snapshot();},
        async sendMessage(recipientId,text,{authorize,quoteTarget}) {
          authorize({recipientId,phase:'prepare'});
          const release=authorize.beginDispatch();
          try {
            authorize({recipientId,phase:'before-click'});
            attempts.push(quoteTarget?.id);
            const outcome=hooks.send; delete hooks.send;
            if (outcome==='zero') return {confirmed:false,deliveryUncertain:false};
            const m=append(text,'outgoing');
            sent.push(quoteTarget?.id);
            if (outcome==='uncertain') return {confirmed:false,deliveryUncertain:true};
            return {confirmed:true,messageId:m.id,deliveryUncertain:false};
          } finally {release();}
        }},
    });
    const mark=()=>service.watermarks.contacts[id];
    function restart(initial=false) {
      const old=initial?null:JSON.parse(fs.readFileSync(service.watermarkFile,'utf8')).contacts[id];
      const view=snapshot(true);
      service.clearReplyQualifications();
      service.watermarks.contacts[id]=service.conversationBaseline(contact,old,view,view.messages);
      service.persist();
    }
    async function poll(n=1) {
      for (let i=0;i<n;i++) {
        await service.poll();
        assert.equal(mark().status,'ready',mark().reason);
      }
    }
    append('历史来信');
    restart(true);
    return {append,asked,sent,attempts,hooks,mark,poll,restart,rows,service,snapshot};
  }
  {
    const f=fixture();
    f.append('单独的一条来信能否照常回答？');
    await f.poll(2);
    assert.deepEqual(f.sent,[undefined]);
    assert.equal(f.asked[0].quotedReply,undefined);
    const burst=[f.append('同文'),f.append('同文'),f.append('最后一条')];
    await f.poll();
    assert.deepEqual(f.sent.slice(1),[burst[0].id]);
    f.restart();
    await f.poll(4);
    assert.deepEqual(f.sent.slice(1),burst.map(m=>m.id));
    assert.ok(f.asked.slice(1).every(input=>input.quotedReply===true));
    assert.equal(new Set(f.mark().unanswered.map(x=>x.autoHandledProof.messageId)).size,3);
    console.log('PASS single message, identical bodies, one target per receipt and restart');
  }
  {
    const f=fixture();
    const video={type:'shared-work',videoId:'123',resources:[]};
    const metadata={type:'unknown',understandingScope:'visible-message-metadata-only'};
    const batch=[];
    for (const [i,media] of [video,metadata,metadata,video,null,metadata,null].entries()) {
      batch.push(f.append(media?'':'文字'+i,'incoming',media&&{...media,label:'模拟'+i}));
    }
    const view=f.snapshot();
    const records=[];
    let first=1;
    for (const count of [1,1,1,2,2]) {
      const incoming=view.messages.slice(first,first+count);
      first+=count;
      records.push({archiveId:'fixture-'+first,phase:'model',at:iso(),incoming,
        generatedText:'旧合并结果不能使用',recoveryEvidence:{version:1,contact,beforeDispatch:true,
          expectedContent:messageContent(view.messages.slice(0,first)),qualifiedAt:iso(),
          qualifiedIncoming:incoming.map(message=>({message,qualified:true,originalEligibleForReply:true,fingerprint:messageFingerprint(message)}))}});
    }
    f.mark().unanswered=[...records,...Array.from({length:7},(_,i)=>({archiveId:'unmapped'+i,phase:'unsupported-media',incoming:[{id:'old'+i}]}))];
    f.mark().autoBacklog={version:1,source:'authorized-unsent-backlog-v1',state:'waiting',retryCount:1,
      generationAttempts:3,archiveIds:records.map(x=>x.archiveId),key:'old',text:'旧结果',nextRetryAt:iso()};
    f.service.persist();
    f.restart();
    await f.poll(2);
    f.restart();
    await f.poll(7);
    assert.deepEqual(f.sent,batch.map(m=>m.id));
    assert.deepEqual(f.asked.map(q=>q.replyToIds),batch.map(m=>[m.id]));
    assert.equal(f.service.autoRecords(f.mark()).length,7);
    assert.equal(f.mark().unanswered.filter(r=>r.autoHandled===true).length,7);
    console.log('PASS 5 existing archives, 7 eligible messages, 7 unrelated records untouched');
  }
  {
    const f=fixture();
    const share=f.append('','incoming',{type:'shared-work',videoId:'1234567',resources:[],identityConflict:false});
    const next=f.append('接着问一条'), last=f.append('接着问第二条');
    const old=f.snapshot().messages;
    const archive=(incoming,archiveId)=>({archiveId,phase:'model',at:iso(),incoming,
      recoveryEvidence:{version:1,contact,beforeDispatch:true,expectedContent:messageContent(old),qualifiedAt:iso(),
        qualifiedIncoming:incoming.map(message=>({message,qualified:true,originalEligibleForReply:true,
          fingerprint:messageFingerprint(message)}))}});
    const records=[archive(old.slice(1,3),'video-and-next'),archive(old.slice(3),'last')];
    const originalFingerprint=messageFingerprint(old[1]);
    Object.assign(share,{kind:'unknown',unavailableWorkId:'1234567',
      media:{type:'unknown',understandingScope:'visible-message-metadata-only',contentStatus:'unavailable'}});
    const current=f.snapshot().messages;
    for (const record of records)
      assert.equal(mapBacklogMessages(record,current).reason,'complete-context-suffix-unavailable');
    const remap=(recs,rows,index=1,receipts=new Set())=>
      mapQuotedBacklog(recs[index],{unanswered:recs},rows,contact,receipts);
    const original=JSON.stringify([records,current]);
    assert.ok(remap(records,current).canSend);
    const videoTarget=remap(records,current,0).targets[0];
    assert.equal(videoTarget.message,current[1]);
    assert.equal(videoTarget.fingerprint,messageFingerprint(current[1]));
    assert.notEqual(videoTarget.fingerprint,originalFingerprint);
    assert.equal(original,JSON.stringify([records,current]));
    const deny=[
      (a,r)=>r[1].unavailableWorkId='1234568', (a,r)=>delete r[1].unavailableWorkId,
      (a,r)=>r[1].id='msg:'+'9'.repeat(64), (a,r)=>r[1].nativeCreatedAt=new Date(Date.now()-1000).toISOString(),
      (a,r)=>r[1].nativeServerMessageBound=false, (a,r)=>r[1].latestEndVerified=false,
      (a,r)=>r[1].text='附带文字', (a,r)=>r[1].reference={text:'其他引用'},
      (a,r)=>r[1].nonReplyableNotice=true, (a,r)=>r[1].kind='recalled', (a,r)=>r[1].pending=true,
      (a,r)=>r[1].direction=r[1].sender='outgoing', (a,r)=>r[2].text='其他内容也已改变',
      a=>a[0].recoveryEvidence.contact={...contact,id:'conv:'+'b'.repeat(64),identityHash:'b'.repeat(64)},
      a=>a[0].recoveryEvidence.contact={...contact,identityBinding:'binding:'+'f'.repeat(64)},
      a=>a[0].phase='superseded',a=>a[1].phase='unqualified',a=>a[0].autoAttempt={state:'uncertain'},
      a=>a[1].autoAttempt={state:'reserved'},a=>a[0].recoveryEvidence.beforeDispatch=false,
      a=>a[1].recoveryEvidence.beforeDispatch=false,a=>a[0].recoveryEvidence.qualifiedIncoming[0].qualified=false,
      a=>a[0].recoveryEvidence.qualifiedIncoming[0].message.media.videoId='1234568',
      a=>a[0].quotedBatch='different-batch',a=>a[0].handledByUserAt=iso(),
    ];
    for (const mutate of deny) {
      const [copies,rows]=structuredClone([records,current]);
      mutate(copies,rows);
      assert.ok(!remap(copies,rows).canSend,mutate.toString());
    }
    // A placeholder already in waiting-evidence becomes verifiable without a
    // fingerprint change. The reply to this card is confirmed before restart.
    f.mark().unanswered=records;
    delete share.unavailableWorkId;
    f.service.persist();
    f.restart();
    await f.poll();
    assert.equal(f.mark().autoBacklog.state,'waiting-evidence');
    assert.equal(f.asked.length,0);
    share.unavailableWorkId='1234567';
    await f.poll();
    assert.deepEqual(f.sent,[share.id]);
    assert.equal(f.asked[0].messages.at(-1).media.type,'unknown');
    assert.equal(f.mark().unanswered[0].recoveryEvidence.qualifiedIncoming[0].fingerprint,originalFingerprint);
    const children=f.mark().unanswered;
    assert.equal(children.length,3);
    assert.ok(!remap(children,current).canSend,'unverified sibling receipt');
    assert.ok(remap(children,current,1,new Set([children[0].autoHandledProof.messageId])).canSend);
    f.restart();
    await f.poll(4);
    assert.deepEqual(f.sent,[share.id,next.id,last.id]);
    assert.equal(f.mark().unanswered.filter(item=>item.autoHandled).length,3);
    console.log('PASS confirmed unavailable share, restored siblings and '+deny.length+' rejected mappings');
  }
  {
    const f=fixture(), a=f.append('问题 A'), b=f.append('问题 B');
    let c;
    f.hooks.model=()=>{ c=f.append('问题 C'); };
    await f.poll();
    assert.deepEqual(f.sent,[]);
    advance(6000);
    await f.poll(5);
    assert.deepEqual(f.sent,[a.id,b.id,c.id]);
    console.log('PASS late arrival during generation retained, stale generation discarded');
  }
  {
    const f=fixture(), a=f.append('第一条');
    f.append('第二条');
    await f.poll();
    f.hooks.model=()=>f.append('我来接手','outgoing');
    await f.poll();
    f.restart();
    advance(301000);
    await f.poll(3);
    assert.deepEqual(f.sent,[a.id]);
    assert.equal(f.service.autoRecords(f.mark()).length,0);
    console.log('PASS owner takeover during generation prevents remaining replies');
  }
  {
    const f=fixture();
    f.append('本人发言','outgoing');
    const a=f.append('问一'),b=f.append('问二');
    await f.poll(2);
    f.restart();
    advance(299999);
    await f.poll();
    assert.equal(f.asked.length,0);
    advance(1);
    await f.poll(3);
    assert.deepEqual(f.sent,[a.id,b.id]);
    console.log('PASS five-minute silence, restart and queue continuation');
  }
  {
    const f=fixture(), a=f.append('重试一'),b=f.append('重试二');
    f.hooks.send='zero';
    await f.poll();
    assert.equal(f.sent.length,0);
    advance(6000);
    f.restart();
    await f.poll(3);
    assert.deepEqual(f.sent,[a.id,b.id]);
    assert.deepEqual(f.attempts,[a.id,a.id,b.id]);
    assert.equal(f.asked.length,2);
    console.log('PASS explicit zero-click retries same target once, no regeneration');
  }
  {
    const f=fixture(), a=f.append('回执不明一');
    f.append('回执不明二');
    f.hooks.send='uncertain';
    await f.poll();
    f.restart();
    advance(301000);
    await f.poll(4);
    assert.deepEqual(f.attempts,[a.id]);
    assert.equal(f.mark().unanswered[0].autoAttempt.state,'uncertain');
    assert.equal(f.service.autoRecords(f.mark()).length,2);
    assert.ok(!f.mark().unanswered.some(x=>x.autoHandled));
    console.log('PASS uncertain send retained without retry or false confirmation');
  }
  for (const reason of ['missing','edited','binding','revoked']) {
    const f=fixture(), a=f.append('原消息');
    f.append('下一条');
    f.hooks.model=()=>{
      if (reason==='missing') f.rows.splice(0,2);
      if (reason==='edited') a.text='被改动';
      if (reason==='binding') a.nativeServerMessageBound=false;
      if (reason==='revoked') write('chat-policy.json',{...policy,enabled:false});
    };
    await f.poll();
    write('chat-policy.json',policy);
    assert.equal(f.asked.length,1);
    assert.deepEqual(f.attempts,[],reason);
  }
  console.log('PASS target removed from virtual window, changed body, loss of binding and revoked permission');
  {
    const f=fixture(), a=f.append('模型暂时不可用'), b=f.append('另一条来信');
    for (let i=0;i<4;i++) {
      f.hooks.model=()=>{throw new Error('offline fixture temporary error');};
      await f.poll();
      advance(60000);
    }
    assert.equal(f.asked.length,3);
    assert.deepEqual(f.sent,[]);
    delete f.hooks.model;
    f.restart();
    advance(1800000);
    await f.poll(3);
    assert.deepEqual(f.sent,[a.id,b.id]);
    console.log('PASS three model attempts per context, recovery after cooldown');
  }
  {
    Object.assign(contact,{isGroup:true,authorizationKind:'existing-group'});
    write('chat-policy.json',policy);
    const f=fixture(), a=f.append('大肥鱼 群聊一'),b=f.append('大肥鱼 群聊二');
    await f.poll(2);
    assert.deepEqual(f.sent,[undefined]);
    assert.deepEqual(f.asked.map(q=>q.replyToIds),[[a.id,b.id]]);
    assert.equal(f.asked[0].quotedReply,undefined);
    console.log('PASS group mentions stay on original merged path');
  }
  console.log('PASS quoted service ('+(installed===patched?'installed':'candidate')+')');
} catch (error) {
  console.error(error.stack?.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/gu,'chat-service.mjs')||error.message);
  process.exitCode=1;
} finally {
  mock.timers.reset();
  for (const [key,value] of previous) if (value===undefined) delete process.env[key]; else process.env[key]=value;
  assert.equal(dirname(stateDir),root);
  fs.rmSync(stateDir,{recursive:true,force:true});
}
