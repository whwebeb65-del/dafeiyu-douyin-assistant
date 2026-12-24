import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {snapshotRetryPatch} from './snapshot-retry-patch.mjs';

// Only in-memory fixtures. Neither the browser controller nor a live profile
// is used. Keep both candidate and installed tests on the same runtime code.
const api = new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url);
const dir = fileURLToPath(api), file = join(dir,'chat-browser.mjs');
const candidate = process.argv.includes('--candidate');
const source = candidate ? snapshotRetryPatch(dir).get(file) : readFileSync(file,'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'),
  '9df3e4ef97c3d71b46319a188137ff1ba6787107b9df169a87accea54efc7fab');
const load = async text => {
  const module = text.replace(/from '(\.\/[^']+)'/g, (_,name) => "from '"+new URL(name,api).href+"'");
  return (await import('data:text/javascript;base64,'+Buffer.from(module).toString('base64'))).ChatBrowser;
};
const ChatBrowser = await load(source);
const changed = () => Object.assign(new Error('Fixture redrawn'), {code:'CHAT_SNAPSHOT_CHANGED'});
const row = (id,order,extra={}) => ({
  nativeId:id,order,orderMode:'relative',domPosition:order,latestEndVerified:true,
  sender:'incoming',direction:'incoming',kind:'text',text:'message '+id,...extra,
});
const voice = id => row(id,1,{kind:'voice',text:'',media:{type:'voice',audioSources:[{src:'https://fixture.invalid/'+id}]}});
const first = [row('1',0)];
const second = [...first,row('2',1)];
const options = {allowed:true,backgroundOnly:true};

function fixture(Type=ChatBrowser) {
  const controller = {executionMode:()=> 'background',withPage:callback=>callback({})};
  const browser = new Type({controller,voiceCaptureDir:dir});
  const mock={browser,controller,rows:first,marks:0,reads:0};
  browser.select=async(_,id)=>({flags:{blocked:false},
    contact:{id,nativeId:id,isGroup:false,conversationType:'direct',displayName:'test'}});
  browser.stableConversation=async(_,contact)=>{
    mock.reads++;
    return {...contact,messages:structuredClone(mock.rows),latestEndVerified:true,chronology:'oldest-first'};
  };
  browser.markMessages=async(_,messages)=>{mock.marks++; await mock.onMark?.(messages);};
  mock.read=async(id='chat-a',signal)=>(await browser.readConversation(id,{...options,signal})).messages;
  return mock;
}

async function redraw(Type) {
  const f=fixture(Type);
  const [original]=await f.read();
  assert.equal(original.arrivalClassification,'baseline');
  f.rows=second;
  f.onMark=()=>{if(f.marks===2)throw changed();};
  const [old,tail]=await f.read();
  assert.equal(f.marks,3);
  assert.equal(old.id,original.id);
  assert.equal(old.eligibleForReply,false);
  const next=await f.read();
  assert.equal(next[1].id,tail.id);
  assert.equal(next[1].eligibleForReply,false);
  return tail;
}
if(candidate) {
  const lost = await redraw(await load(readFileSync(file,'utf8')));
  assert.equal(lost.arrivalClassification,'known-old-window');
  console.log('Reproduced discarded new arrival in previous build');
}
const fixed = await redraw(ChatBrowser);
assert.equal(fixed.arrivalClassification,'new-tail');
assert.equal(fixed.eligibleForReply,true);

// A failed initial read must not create a baseline. On a real baseline, even
// the first visible message is historical, regardless of its platform ID.
{
  const f=fixture();
  f.onMark=()=>{throw changed();};
  await assert.rejects(f.read(),{code:'CHAT_SNAPSHOT_CHANGED'});
  assert.equal(f.marks,2);
  assert(Object.values(f.browser.identities).every(map=>!map.has('chat-a')));
  f.rows=second; f.onMark=null;
  assert((await f.read()).every(m=>m.arrivalClassification==='baseline'&&!m.eligibleForReply));
}

// On failure no frontier, provisional vote, allocation counter, history, or
// voice reference may change. Exercise relative/absolute and mode switching.
for (const mode of ['relative','absolute','switch','provisional','synthetic']) {
  const f=fixture();
  const project=(rows,initial)=>rows.map(m=>({...m,
    nativeId:mode==='synthetic'?null:m.nativeId,
    orderMode:mode==='absolute'||(mode==='switch'&&!initial)?'absolute':'relative',
    latestEndVerified:mode!=='provisional'||!initial}));
  f.rows=project(mode==='synthetic'?second:[...first,voice('2')],true);
  await f.read();
  const state=()=>[Object.entries(f.browser.identities),f.browser.mediaResources];
  const before=structuredClone(state());
  f.rows=mode==='provisional'?project([...first,voice('2')],false):
    project([...first,row('2',1),{...voice('3'),order:2,domPosition:2}],false);
  f.onMark=()=>{assert.deepEqual(state(),before);throw changed();};
  await assert.rejects(f.read(),{code:'CHAT_SNAPSHOT_CHANGED'});
  assert.deepEqual(state(),before);
  f.onMark=null;
  const next=await f.read();
  if(mode==='switch'||mode==='provisional')assert(next.every(m=>!m.eligibleForReply));
  else {
    assert.equal(next.at(-1).arrivalClassification,'new-tail');
    assert.equal(f.browser.mediaResources.size,1);
    assert(f.browser.mediaResources.has(next.at(-1).media.resources[0].resourceRef));
  }
}

for (const failAt of ['mark','aborted','release','after-page']) {
  const f=fixture(), cancel=new AbortController();
  await f.read();
  f.rows=second;
  const original=f.controller.withPage;
  f.onMark=()=>{
    if(failAt==='mark')throw Error('Test failure');
    if(failAt==='aborted')cancel.abort();
  };
  f.controller.withPage=async callback=>{
    const value=await original(callback);
    if(failAt==='release')throw Error('Test failure');
    if(failAt==='after-page')cancel.abort();
    return value;
  };
  await assert.rejects(f.read('chat-a',cancel.signal),cancelled=>cancelled.name==='AbortError'||cancelled.message==='Test failure');
  assert.equal(f.marks,2);
  f.controller.withPage=original;
  f.onMark=null;
  assert.equal((await f.read())[1].arrivalClassification,'new-tail');
}

// An independent successful read must survive another read failing or
// finishing late. A stale result for the same chat may never roll it back.
for (const race of ['other-commits','other-fails','same']) {
  const f=fixture(), a='chat-a', b=race==='same'?a:'chat-b';
  await f.read(a);
  if(b!==a)await f.read(b);
  f.rows=second;
  f.onMark=async()=>{
    f.onMark=null;
    f.rows=[...second,row('3',2)];
    const inner=await f.read(b);
    assert.equal(inner.at(-1).arrivalClassification,'new-tail');
    if(race==='other-fails')throw Error('Test failure');
  };
  if(race==='same')await assert.rejects(f.read(a),{code:'CHAT_SNAPSHOT_CHANGED'});
  else if(race==='other-fails')await assert.rejects(f.read(a),/Test failure/);
  else assert.equal((await f.read(a))[1].arrivalClassification,'new-tail');
  assert((await f.read(b)).every(m=>!m.eligibleForReply));
  if(b!==a) {
    f.rows=second;
    assert.equal((await f.read(a))[1].eligibleForReply,race==='other-fails');
  }
}
console.log('PASS: redraw, failed reads, cancellation, initial history, resource isolation, identity tracking and races');
