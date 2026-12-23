import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {dialoguePatch} from './dialogue-patch.mjs';
import {ownerOutreachPatch} from './owner-outreach-patch.mjs';

const root=new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url);
const seed=fileURLToPath(root);
const candidate=process.argv.includes('--candidate');
let files;
if(candidate) {
  // Reproduce the full build's earlier dialogue edits in memory.
  const chat=join(seed,'friend-outreach.mjs'), video=join(seed,'video-forward.mjs');
  const base=new Map([[chat,fs.readFileSync(new URL('./friend-outreach.mjs',import.meta.url),'utf8')]]);
  dialoguePatch(seed,base,'friend-outreach');
  assert.equal(base.get(chat),fs.readFileSync(chat,'utf8'));
  assert.throws(()=>ownerOutreachPatch(seed,new Map([[chat,'invalid']])),/Unexpected source/);
  assert.throws(()=>ownerOutreachPatch(seed,new Map([[video,'invalid']])),/Unexpected source/);
  files=ownerOutreachPatch(seed,base);
  assert.deepEqual(files,ownerOutreachPatch(seed));
}
const load=name=>{
  if(!candidate) return import(new URL(name,root).href);
  const src=files.get(join(seed,name)).replace(/from '(\.\/[^']+)'/g,(_,p)=>"from '"+new URL(p,root).href+"'");
  return import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
};
const {binding,observe,considerOpening,nextOpening,shareOptions}=await load('friend-outreach.mjs');
const {VideoForwarder}=await load('video-forward.mjs');
const dir=fs.mkdtempSync(join(tmpdir(),'dfy-owner-outreach-'));
const write=(name,data)=>fs.writeFileSync(join(dir,name+'.json'),JSON.stringify(data));
const now=Date.parse('2026-12-15T07:30:00Z'), minute=60_000;
const person=k=>({name:'模拟好友',id:'conv:'+k.repeat(64),isGroup:false,verifiedAt:new Date(now).toISOString(),
  identityVerified:true,identityVersion:2,identityHash:k.repeat(64),identityBinding:'binding:'+k.repeat(64),
  identityKind:'rendered-user',authorizationKind:'existing-conversation',relationshipStatus:'unavailable',followed:null});
const a=person('a'),b=person('b'),clear={status:'ready',unanswered:[]};
const until=now+5*minute;
const quiet=()=>write('chat-watermarks',{contacts:{[a.id]:{...clear,ownerQuietUntil:until},[b.id]:clear}});
const reset=()=>write('chat-watermarks',{contacts:{[a.id]:clear,[b.id]:clear}});
const messages=[
  {id:'1',sender:'incoming',kind:'text',text:'单机游戏真好玩',latestEndVerified:true,nativeCreatedAt:new Date(now-360*minute).toISOString()},
  {id:'2',sender:'outgoing',kind:'text',text:'确实',latestEndVerified:true,nativeCreatedAt:new Date(now-300*minute).toISOString()}
];
const snapshot=c=>({contact:c,conversation:{id:c.id,isGroup:false},messages,dayEvidence:{chronology:'oldest-first',latestEndVerified:true}});
const open=(c,t=now,mark=clear)=>nextOpening(dir,c,mark,messages,t);
const shares=t=>shareOptions(dir,t).recipients.map(c=>c.id);
try {
  write('friend-interactions-policy',{version:1,enabled:true});
  write('chat-policy',{version:1,enabled:true,allowlist:[a,b]});
  write('friend-outreach-policy',{version:1,enabled:true,bindings:[binding(a),binding(b)]});
  for(const c of [a,b])observe(dir,c,messages,snapshot(c),now);
  reset();
  assert(open(a));
  assert.deepEqual(shares(now),[a.id,b.id]);
  assert(!open(a,now,{...clear,ownerQuietUntil:until}));
  quiet();
  assert(!open(a,until-1));
  assert(open(b,until-1));
  assert.deepEqual(shares(until-1),[b.id]);
  assert(open(a,until));
  assert.deepEqual(shares(until),[a.id,b.id]);
  let generated=0,entered=0;
  const chat={running:true,stateDir:dir,assertOwned(){},log(){},
    agent:{config:{apiKey:'mock',model:'fake',baseUrl:'https://mock.invalid'},fetchImpl:async()=>{
      generated++;
      quiet();
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'那游戏玩到哪了'}}]})};
    }},
    outbound:{run(){entered++;throw Error('Unexpected dispatch');}}};
  const consider=()=>considerOpening(chat,a,clear,snapshot(a),messages,new AbortController().signal,()=>now);
  await consider();
  assert.equal(generated,0);
  reset();
  await consider();
  assert.equal(generated,1);
  assert.equal(entered,0);

  // Stop at the panel boundary. No browser is constructed or contacted.
  let current,panels=0;
  const boundary=new Error('mock panel reached');
  const forwarder=new VideoForwarder({stateDir:dir,
    videoLimits:{beforeAction:()=>({allowed:true})},
    controller:{withPage:async()=>{panels++;throw boundary;}},
    chatBrowser:{contacts:new Map([[a.id,a]]),listContacts:async()=>({contacts:[a]}),readConversation:async()=>current}
  });
  const input={recipientId:a.id,expectedVideoId:'1234567890123456789'};
  const authorize=Object.assign(()=>true,{beginDispatch(){throw Error('Never dispatch');}});
  const auto=()=>forwarder.forwardAutonomous(input,{authorize});
  const sample=(age,extra={})=>({...snapshot(a),messages:[messages[0],{...messages[1],nativeCreatedAt:new Date(Date.now()-age).toISOString(),...extra}]});
  for(const test of [sample(minute),sample(29*minute),sample(-minute),
    sample(40*minute,{sender:'incoming'}),sample(40*minute,{pending:true}),sample(40*minute,{failed:true}),
    sample(40*minute,{nativeCreatedAt:null}),sample(40*minute,{latestEndVerified:false}),
    {...sample(40*minute),contact:b},{...sample(40*minute),contact:{...a,identityBinding:b.identityBinding}},
    {...sample(40*minute),dayEvidence:{chronology:'unknown',latestEndVerified:true}},
    {...sample(40*minute),dayEvidence:{chronology:'oldest-first',latestEndVerified:false}},
    {...snapshot(a),messages:[]}]){
    current=test;
    const result=await auto();
    assert.equal(result.confirmed,false);
    assert.equal(result.deliveryUncertain,false);
    assert.match(result.reason,/跳过自动分享/);
  }
  assert.equal(panels,0);
  current=sample(30*minute);
  await assert.rejects(auto(),error=>error===boundary);
  current=sample(minute);
  await assert.rejects(forwarder.forward(input,{humanAuthorized:true}),error=>error===boundary);
  assert.equal(panels,2);
  console.log('PASS: per-chat silence, expiry, generation race, automatic share preflight and manual forwarding, offline');
} finally {
  for(const item of fs.readdirSync(dir))fs.unlinkSync(join(dir,item));
  fs.rmdirSync(dir);
}
