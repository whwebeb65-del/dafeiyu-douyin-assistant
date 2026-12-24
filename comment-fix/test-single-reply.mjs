import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {mock} from 'node:test';
import {patchSingleReply} from './single-reply-patch.mjs';

// All policy, lock and receipt files belong to this disposable fixture.
// The model and browser use arrays. No application, browser or worker starts.
const root=resolve(tmpdir());
const stateDir=fs.mkdtempSync(join(root,'dfy-single-reply-'));
const file=name=>join(stateDir,name);
const env={DOUYIN_RUNTIME_LOCATION_FILE:file('location.json'),DOUYIN_STATE_DIR:stateDir,
  DEEPSEEK_SHARED_MEMORY_DB:file('memory.sqlite'),DOUYIN_PERSONA_FILE:file('persona.md')};
const oldEnv=Object.keys(env).map(k=>[k,process.env[k]]);
const api=new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url);
try {
  Object.assign(process.env,env);
  mock.timers.enable({apis:['Date'],now:Date.parse('2026-01-15T12:00:00Z')});
  const installed=fs.readFileSync(new URL('chat-service.mjs',api),'utf8');
  const updated=installed.includes('const multipleArrivals=') ? installed : patchSingleReply(installed);
  const src=updated.replace(/from '(\.\/[^']+)'/g,(_,relative)=>"from '"+new URL(relative,api).href+"'");
  const {ChatService}=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
  const {OutboundCoordinator}=await import(new URL('outbound-send.mjs',api));
  const {messageContent,messageFingerprint}=await import(new URL('chat-message.mjs',api));
  const now=()=>new Date().toISOString();
  const advance=ms=>mock.timers.setTime(Date.now()+ms);
  const id='conv:'+'a'.repeat(64);
  const contact={id,name:'Offline contact',isGroup:false,followed:true,authorizationKind:'following',
    identityVerified:true,identityBinding:'binding:'+'a'.repeat(64),identityVersion:2,
    identityKind:'native-conversation',identityHash:'a'.repeat(64),verifiedAt:now()};
  const policy={version:1,enabled:true,allowlist:[contact]};
  for (const [name,value] of [['chat-policy',policy],['friend-interactions-policy',{version:1,enabled:true}],
      ['friend-outreach-policy',{version:1,enabled:false,bindings:[]}]]) {
    fs.writeFileSync(file(name+'.json'),JSON.stringify(value));
  }
  let sequence=0;
  function fixture() {
    const rows=[],reads=new Set(),sent=[],generated=[];
    function add(text,sender='incoming') {
      const m={id:'msg:'+(++sequence).toString(16).padStart(64,'0'),text,sender,direction:sender,kind:'text',
        identitySource:'dom-message-id',nativeCreatedAt:now(),nativeServerMessageBound:true,latestEndVerified:true,
        pending:false,failed:false,serverConfirmed:true};
      rows.push(m);
      return m;
    }
    function snapshot(baseline=false) {
      const messages=rows.map(row=>{
        const fresh=!baseline&&!reads.has(row.id);
        reads.add(row.id);
        return {...row,arrivalClassification:baseline?'baseline':fresh?'new-tail':'known-old-window',eligibleForReply:fresh};
      });
      return {messages,contact,conversation:{id,isGroup:false},chronology:'oldest-first',latestEndVerified:true};
    }
    const service=Object.assign(Object.create(ChatService.prototype),{
      stateDir,policy,policyFile:file('chat-policy.json'),watermarkFile:file('chat-watermarks.json'),
      stopFile:file('chat-stop.request.json'),guardFile:file('chat-control.guard'),logFile:file('chat-events.jsonl'),
      watermarks:{version:1,contacts:{},days:{}},running:true,runId:'simulation',events:[],
      abort:new AbortController(),incomingPriority:new Set(),replyQualifications:new Map(),supersededQualifications:new Map(),
      outbound:new OutboundCoordinator({stateDir}),assertOwned(){},requestPoll(){},
      agent:{async reply({quotedReply,replyToIds}){
        generated.push({quote:quotedReply===true,ids:replyToIds});
        return {text:'Offline reply'};
      }},
      browser:{
        async readConversation(){return snapshot();},
        async sendMessage(recipientId,text,{quoteTarget,authorize}) {
          authorize({recipientId,phase:'prepare'});
          const release=authorize.beginDispatch();
          try {
            authorize({recipientId,phase:'before-click'});
            sent.push(quoteTarget?.id);
            return {confirmed:true,deliveryUncertain:false,messageId:add(text,'outgoing').id};
          } finally {release();}
        },
      },
    });
    const mark=()=>service.watermarks.contacts[id];
    function restart(initial=false) {
      const previous=initial?null:JSON.parse(fs.readFileSync(service.watermarkFile,'utf8')).contacts[id];
      const view=snapshot(true);
      service.clearReplyQualifications();
      service.watermarks.contacts[id]=service.conversationBaseline(contact,previous,view,view.messages);
      service.persist();
    }
    function archive(row) {
      const message={...row,eligibleForReply:true,arrivalClassification:'new-tail'};
      mark().unanswered.push({archiveId:'offline-'+mark().unanswered.length,phase:'model',at:now(),incoming:[message],
        recoveryEvidence:{version:1,contact,beforeDispatch:true,expectedContent:messageContent(rows),qualifiedAt:now(),
          qualifiedIncoming:[{message,qualified:true,originalEligibleForReply:true,fingerprint:messageFingerprint(message)}]}});
      service.persist();
    }
    async function poll(count=1) {
      for(let i=0;i<count;i++) {
        await service.poll();
        assert.equal(mark().status,'ready',mark().reason);
      }
    }
    function check(...expectations) {
      assert.deepEqual(sent,expectations.map(([row,quote])=>quote?row.id:undefined));
      assert.deepEqual(generated,expectations.map(([row,quote])=>({quote,ids:[row.id]})));
    }
    add('Historical baseline');
    restart(true);
    return {add,restart,archive,poll,check,mark};
  }
  {
    const f=fixture(),one=f.add('Only one ordinary message?');
    await f.poll(2);
    f.check([one,false]);
    console.log('PASS ordinary single has no quote');
  }
  for (const mode of ['single','duplicate-archive','duplicate-arrival']) {
    const f=fixture(), one=f.add('One historical target?');
    f.archive(one);
    if (mode==='duplicate-archive') f.archive(one);
    if (mode!=='duplicate-arrival') f.restart();
    await f.poll(3);
    f.check([one,false]);
    assert.ok(f.mark().unanswered.every(r=>r.autoHandled && !r.quotedBatch));
    console.log('PASS one unquoted reply for '+mode);
  }
  {
    const f=fixture(),first=f.add('Repeated text'),last=f.add('Repeated text');
    await f.poll();
    f.check([first,true]);
    f.restart();
    await f.poll(2);
    const newSingle=f.add('New standalone message after the batch?');
    await f.poll(2);
    f.check([first,true],[last,true],[newSingle,false]);
    console.log('PASS distinct identical bodies, final quote after restart, then normal single');
  }
  for (const mode of ['single','pair','owner-takeover','recalled']) {
    const f=fixture();
    f.add('Human message','outgoing');
    const a=f.add('First held message?');
    const b=['owner-takeover','recalled'].includes(mode)?f.add('Second held message?'):null;
    await f.poll();
    f.check();
    advance(1000);
    if (mode==='owner-takeover') f.add('I already answered both','outgoing');
    if (mode==='recalled') for(const m of [a,b]) Object.assign(m,{kind:'recalled',text:'',nonReplyableNotice:true});
    const c=mode==='single'?null:f.add('Later arrival?');
    await f.poll();
    f.check();
    f.restart();
    advance(301000);
    await f.poll(4);
    if (mode==='single') f.check([a,false]);
    else if (mode==='pair') f.check([a,true],[c,true]);
    else f.check([c,false]);
    console.log('PASS five-minute owner quiet with '+mode);
  }
  console.log('PASS single reply ('+(installed===updated?'installed':'candidate')+')');
} catch (error) {
  console.error(error.stack?.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/gu,'chat-service.mjs')||error.message);
  process.exitCode=1;
} finally {
  mock.timers.reset();
  for (const [key,value] of oldEnv) if (value===undefined) delete process.env[key]; else process.env[key]=value;
  assert.equal(dirname(stateDir),root);
  fs.rmSync(stateDir,{recursive:true,force:true});
}
