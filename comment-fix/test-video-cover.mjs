import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {videoCoverPatch} from './video-cover-patch.mjs';
import * as installed from '../Dafeiyu-local/resources/api-runtime/chat-message.mjs';

let chat=installed;
if(process.argv.includes('--candidate')){
  const dir=fileURLToPath(new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url));
  const src=videoCoverPatch(dir).get(join(dir,'chat-message.mjs'));
  chat=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
}
const now=Date.now(),iso=offset=>new Date(now+offset).toISOString();
const meta={type:'shared-work',videoId:'12345',url:'https://www.douyin.com/video/12345',title:null,
  author:'模拟作者',imageCount:0,resources:[],identityConflict:false,isPhotoGallery:false,
  publicUrlSource:'rendered-message-item-id',understandingScope:'card-cover-and-dom-metadata'};
const earlier=[{id:'one',kind:'text',text:'看这个',sender:'incoming',latestEndVerified:true},
  {id:'two',kind:'text',text:'哪个',sender:'outgoing',latestEndVerified:true}];
const card={id:'msg:'+'a'.repeat(64),text:'',sender:'incoming',direction:'incoming',kind:'video',media:meta,
  identitySource:'dom-message-id',nativeCreatedAt:iso(-17000),timestamp:iso(-17000),latestEndVerified:true,
  nativeServerMessageBound:true,failed:false,pending:false,arrivalClassification:'ambiguous-new',eligibleForReply:false};
const contact={id:'conv:'+'d'.repeat(64),isGroup:false,name:'模拟会话',identityVerified:true,
  identityBinding:'binding:'+'d'.repeat(64),identityKind:'native-conversation',identityVersion:2,
  identityHash:'d'.repeat(64),verifiedAt:iso(-300000),authorizationKind:'following',followed:true};
const evidence={chronology:'oldest-first',latestEndVerified:true};
const record={phase:'unqualified',at:iso(0),incoming:[{id:card.id,text:'',fingerprint:chat.messageFingerprint(card)}]};
const initial=[...earlier,card];
record.recoveryEvidence=chat.qualifyNativeUnanswered(record,{startedAt:iso(-300000),context:initial},initial,evidence,contact,null,now);
assert.ok(record.recoveryEvidence);
const loaded=structuredClone(initial);
loaded[2].media.imageCount=1;
loaded[2].media.resources.push({resourceRef:'media:'+'c'.repeat(64),label:null});
loaded[2].arrivalClassification='known-old-window';
const snapshot=JSON.stringify([record,loaded]);
assert.equal(chat.mapBacklogMessages(record,initial,now).canSend,true);
if(chat!==installed)assert.equal(installed.mapBacklogMessages(record,loaded).ready,false);
const match=chat.mapBacklogMessages(record,loaded,now+15000);
assert.equal(match.canSend,true);
assert.equal(match.targets[0].mapping,'native-video-cover-loaded');
assert.equal(match.targets[0].message,loaded[2]);
assert.equal(match.targets[0].fingerprint,chat.messageFingerprint(loaded[2]));
assert.notEqual(match.targets[0].fingerprint,chat.messageFingerprint(card));
assert.equal(JSON.stringify([record,loaded]),snapshot);
const watermark=chat.messageWatermark(loaded,evidence);
assert.equal(chat.compareMessageWatermark(watermark,initial,evidence).matches,false);
assert.equal(chat.compareMessageWatermark(watermark,loaded,evidence).matches,true);
const negatives=[
  (r,m,x)=>x.id='different', (r,m,x)=>x.nativeCreatedAt=iso(-18000),
  (r,m,x)=>x.nativeServerMessageBound=false, (r,m,x)=>x.identitySource='other',
  (r,m,x)=>x.direction=x.sender='outgoing', (r,m,x)=>x.latestEndVerified=false,
  (r,m,x)=>x.text='正文变更', (r,m,x)=>x.media.title='标题变更', (r,m,x)=>x.media.author='另一位',
  (r,m,x)=>x.media.videoId='12346', (r,m,x)=>x.media.url+='6',
  (r,m,x)=>x.media.identityConflict=true, (r,m,x)=>x.media.publicUrlSource='dom-link',
  (r,m,x)=>x.media.isPhotoGallery=true, (r,m,x)=>x.media.type='image', (r,m,x)=>x.pending=true,
  (r,m,x)=>x.failed=true, (r,m,x)=>x.media.resources[0].resourceRef='invalid',
  (r,m,x)=>x.media.resources.push({...x.media.resources[0]}), (r,m,x)=>x.reference={text:'变更'},
  (r,m)=>m[1].text='上下文变化', (r,m,x)=>m.push({...x}), (r,m)=>m.push({...earlier[1],id:'sent'}),
  r=>r.autoAttempt={state:'uncertain'},r=>r.autoAttempt={state:'reserved'},r=>r.legacyUncertain=true,
  r=>r.recoveryEvidence.beforeDispatch=false,r=>r.recoveryEvidence.contact.isGroup=true,
  r=>r.autoHandled=true,r=>r.incoming[0].fingerprint='0'.repeat(64)
];
for(const mutate of negatives){
  const [r,m]=structuredClone([record,loaded]);
  mutate(r,m,m.at(-1));
  assert.ok(!chat.mapBacklogMessages(r,m,now+10000).canSend,mutate.toString());
}
for(const t of [now-1,now+300001,NaN])assert.ok(!chat.mapBacklogMessages(record,loaded,t).canSend);
console.log('PASS: late cover, current watermark, original evidence, '+(negatives.length+3)+' negative checks');

// Exercise the installed queue without constructing a live service, opening a browser
// or accessing a real model. A repeated scan must not dispatch a second time.
if(chat===installed){
  const {ChatService}=await import('../Dafeiyu-local/resources/api-runtime/chat-service.mjs');
  const mark={status:'ready',unanswered:[structuredClone(record)]};
  const view={...evidence,contact,conversation:{id:contact.id}};
  const calls=[],generated=[];
  const service=Object.assign(Object.create(ChatService.prototype),{
    running:true,runId:'offline',watermarks:{days:{}},assertOwned(){},persist(){},
    async collectReplyMedia(){return []},
    agent:{async reply(input){generated.push(input.replyToIds);return {text:'模拟回复'}}},
    async deliverReply(_contact,state,_reply,rows,_signal,proof,options){
      calls.push({targets:state.pending.backlogAuthorization.targets,backlog:options.backlog,
        checked:chat.compareMessageWatermark(state.autoBacklog.watermark,rows,proof).matches});
      return {confirmed:true,messageId:'simulation'};
    }
  });
  const scan=()=>service.processAutoBacklog(contact,mark,view,loaded,new AbortController().signal);
  await scan();
  await scan();
  assert.deepEqual(generated,[[card.id]]);
  assert.deepEqual(calls,[{targets:[{id:card.id,fingerprint:chat.messageFingerprint(loaded[2])}],backlog:true,checked:true}]);
  assert.equal(mark.unanswered[0].autoHandled,true);
  console.log('PASS: two offline queue scans, one generation and one simulated dispatch');
}
