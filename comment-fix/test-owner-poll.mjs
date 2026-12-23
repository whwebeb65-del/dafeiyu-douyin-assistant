import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {mock} from 'node:test';
import {createHash} from 'node:crypto';

// Exercise the installed poll, backlog, final read and receipt paths. No browser,
// model, live profile or worker is started. The only transport is an array.
const root = resolve(tmpdir());
const stateDir = fs.mkdtempSync(join(root,'dfy-owner-poll-'));
const file = name => join(stateDir,name);
const write = (name, value) => fs.writeFileSync(file(name),JSON.stringify(value));
const start = Date.parse('2026-01-10T21:00:00.000Z');
const at = ms => mock.timers.setTime(start+ms);
const iso = () => new Date().toISOString();
const overrides = {
  DOUYIN_RUNTIME_LOCATION_FILE:file('runtime-location.json'), DOUYIN_STATE_DIR:stateDir,
  DEEPSEEK_SHARED_MEMORY_DB:file('scratch.sqlite'), DOUYIN_PERSONA_FILE:file('mock-card.md')
};
const previous = Object.entries(overrides).map(([key])=>[key,process.env[key]]);
try {
  Object.assign(process.env,overrides);
  mock.timers.enable({apis:['Date'],now:start});
  const {ChatService} = await import('../Dafeiyu-local/resources/api-runtime/chat-service.mjs');
  const {OutboundCoordinator} = await import('../Dafeiyu-local/resources/api-runtime/outbound-send.mjs');
  const contacts = ['a','b'].map(key=>({
    id:'conv:'+key.repeat(64),name:'模拟会话'+key,isGroup:false,identityVerified:true,
    identityVersion:2,identityKind:'native-conversation',identityHash:key.repeat(64),
    identityBinding:'binding:'+key.repeat(64),followed:true,authorizationKind:'following',verifiedAt:iso()
  }));
  const [a,b] = contacts.map(c=>c.id);
  const policy = {version:1,enabled:true,allowlist:contacts};
  write('chat-policy.json',policy);
  write('friend-interactions-policy.json',{version:1,enabled:true});
  write('friend-outreach-policy.json',{version:1,enabled:false,bindings:[]});
  const rows = new Map(contacts.map(c=>[c.id,[]]));
  const reads = new Set(), generated = [], sent = [];
  let sequence = 0, duringGeneration;
  function append(recipient,sender,text) {
    const id = 'msg:'+(++sequence).toString(16).padStart(64,'0');
    rows.get(recipient).push({id,kind:'text',text,sender,direction:sender,
      identitySource:'dom-message-id',nativeCreatedAt:iso(),timestamp:iso(),
      nativeServerMessageBound:true,latestEndVerified:true,serverConfirmed:true,
      failed:false,pending:false});
    return id;
  }
  const owner = name => append(a,'outgoing',name);
  const incoming = (recipient,name) => append(recipient,'incoming',name+'这条消息你看到了吗？');
  function snapshot(id,baseline=false) {
    const messages = rows.get(id).map(row=>{
      const fresh = !baseline && !reads.has(row.id);
      reads.add(row.id);
      return {...row,arrivalClassification:baseline?'baseline':fresh?'new-tail':'known-old-window',
        eligibleForReply:fresh};
    });
    return {contact:contacts.find(c=>c.id===id),conversation:{id,isGroup:false},
      chronology:'oldest-first',latestEndVerified:true,messages};
  }
  const browser = {
    async readConversation(id) { return snapshot(id); },
    async sendMessage(recipientId,text,{authorize}) {
      authorize({recipientId,phase:'prepare'});
      const release = authorize.beginDispatch();
      try {
        authorize({recipientId,phase:'before-click'});
        sent.push(recipientId);
        const messageId = append(recipientId,'outgoing',text);
        return {confirmed:true,deliveryUncertain:false,messageId};
      } finally { release(); }
    }
  };
  const agent = {
    async reply({replyToIds}) {
      generated.push([...replyToIds]);
      const hook = duringGeneration;
      duringGeneration = undefined;
      hook?.();
      return {text:'模拟回复'+generated.length};
    }
  };
  const service = Object.assign(Object.create(ChatService.prototype),{
    browser,agent,stateDir,policy,policyFile:file('chat-policy.json'),
    watermarkFile:file('chat-watermarks.json'),stopFile:file('chat-stop.request.json'),
    guardFile:file('chat-control.guard'),logFile:file('chat-events.jsonl'),events:[],
    watermarks:{version:1,contacts:{},days:{}},running:true,runId:'offline',
    abort:new AbortController(),incomingPriority:new Set(),replyQualifications:new Map(),
    supersededQualifications:new Map(),outbound:new OutboundCoordinator({stateDir}),
    assertOwned(){},requestPoll(){} // The test drives every poll explicitly.
  });
  for (const c of contacts) {
    incoming(c.id,'旧消息');
    const initial = snapshot(c.id,true);
    service.watermarks.contacts[c.id] = service.conversationBaseline(c,null,initial,initial.messages);
  }
  service.persist();
  async function poll() {
    await service.poll();
    for (const mark of Object.values(service.watermarks.contacts)) {
      assert.equal(mark.status,'ready',mark.reason);
    }
  }

  owner('本人开始聊天');
  await poll();
  at(1000);
  const held = incoming(a,'暂缓'), direct = incoming(b,'另一会话');
  await poll();
  assert.deepEqual(generated,[[direct]],'本人发言后只允许另一会话请求模型');
  assert.deepEqual(sent,[b]);
  at(2000);
  assert.equal(service.outbound.history(b)[0].messageId,rows.get(b).at(-1).id);
  const followup = incoming(b,'机器回执之后');
  await poll();
  assert.deepEqual(generated,[[direct],[followup]],'确认的自动回复不能触发本人静默');
  // Simulate a normal restart while the first conversation is on hold.
  at(60000);
  const saved=JSON.parse(fs.readFileSync(file('chat-watermarks.json'),'utf8'));
  const initial=snapshot(a,true);
  service.clearReplyQualifications();
  service.watermarks.contacts[a]=service.conversationBaseline(contacts[0],saved.contacts[a],initial,initial.messages);
  service.persist();
  at(299999);
  await poll();
  assert.deepEqual(sent,[b,b]);
  assert.equal(generated.length,2);
  at(300000);
  await poll();
  at(301000);
  await poll();
  assert.deepEqual(generated,[[direct],[followup],[held]],'应重新核对仍待答的来信');
  assert.deepEqual(sent,[b,b,a],'延期后同一来信只模拟发送一次');
  console.log('PASS: independent contacts, machine receipt, five-minute boundary and duplicate scan');

  at(400000);
  owner('本人又开始聊天');
  await poll();
  at(401000);
  incoming(a,'稍后由本人回答');
  await poll();
  at(640000);
  owner('本人已经回答');
  await poll();
  at(650000);
  const after = incoming(a,'本人回答之后的新问题');
  await poll();
  for (const ms of [700000,939999]) {
    at(ms);
    await poll();
    assert.equal(generated.length,3,'本人再次发言应延长静默');
    assert.equal(sent.length,3);
  }
  at(940000);
  await poll();
  await poll();
  assert.deepEqual(generated.slice(3),[[after]],'不得补回本人已回答的消息');
  assert.deepEqual(sent.slice(3),[a]);
  console.log('PASS: restarted quiet period, already answered message excluded');

  at(1000000);
  const race = incoming(a,'模型生成期间本人接管');
  duringGeneration = ()=>{ at(1001000); owner('我来回答这个问题'); };
  await poll();
  at(1002000);
  await poll();
  assert.deepEqual(generated.slice(4),[[race]]);
  assert.equal(sent.length,4,'发前复查应阻止已经生成的回复');
  const next = incoming(a,'接管后新问题');
  await poll();
  at(1300999);
  await poll();
  assert.equal(generated.length,5);
  assert.equal(sent.length,4);
  at(1301000);
  await poll();
  await poll();
  assert.deepEqual(generated.slice(5),[[next]]);
  assert.deepEqual(sent.slice(4),[a]);
  console.log('PASS: owner takeover during generation, no stale dispatch');

  at(1500000);
  incoming(a,'本轮已答');
  owner('这条由我回答');
  const mixed=incoming(a,'新问题');
  await poll();
  assert.equal(sent.length,5);
  at(1800000);
  await poll();
  await poll();
  assert.deepEqual(generated.slice(6),[[mixed]]);
  assert.equal(sent.length,6);
  console.log('PASS: manual answer inside a mixed incoming batch');

  const {messageFingerprint}=await import('../Dafeiyu-local/resources/api-runtime/chat-message.mjs');
  const hash=input=>createHash('sha256').update(input).digest('hex');
  const ticket=c=>{
    const m=rows.get(c.id).at(-1);
    return {recipient:hash(c.id),seal:hash(JSON.stringify([c.id,c.identityBinding,m.id,m.nativeCreatedAt,messageFingerprint(m)]))};
  };
  const planFile='chat-reviewed-tails.once.json';
  const approve=(tickets,time=Date.now())=>{
    write(planFile,{version:1,approvedAt:time,tickets});
    process.env.DFY_REVIEWED_TAIL_DIGEST=hash(fs.readFileSync(file(planFile)));
  };
  browser.listContacts=async()=>({contacts});
  Object.assign(service,{config:{apiKey:'mock'},lockFile:file('chat-loop.lock'),
    acquire(){},control(fn){return fn()},release(){},state(){return {}}});
  at(2200000);
  const target=incoming(a,'启动前的未答'), other=incoming(b,'同一批但本人已回复');
  const ta=ticket(contacts[0]),tb=ticket(contacts[1]);
  at(2201000);
  await service.begin(false);await poll();
  assert.equal(sent.length,6,'不能仅因最后是来信就自动回复启动前消息');
  approve([ta,tb]);
  append(b,'outgoing','已手动答复');
  at(2202000);
  await service.begin(false);await poll();await poll();
  assert(!fs.existsSync(file(planFile)));
  assert.deepEqual(generated.slice(7),[[target]]);
  assert(!generated.flat().includes(other));
  assert.deepEqual(sent.slice(6),[a]);
  at(2600000);
  incoming(a,'内容变化');approve([ticket(contacts[0])]);
  rows.get(a).at(-1).text='改变后的新内容';
  await service.begin(false);await poll();
  assert.equal(sent.length,7);
  approve([ticket(contacts[0])],Date.now()-21*60000);
  await service.begin(false);await poll();
  assert.equal(sent.length,7);
  approve([ticket(contacts[0])]);
  duringGeneration=()=>owner('生成时我已回复');
  await service.begin(false);await poll();await poll();
  assert.equal(sent.length,7);
  assert.equal(generated.length,9);
  console.log('PASS: isolated baseline, one-shot consent, changed content, expiry and human takeover');
} finally {
  mock.timers.reset();
  for (const [key,value] of previous) {
    if (value===undefined) delete process.env[key];
    else process.env[key]=value;
  }
  assert.equal(dirname(stateDir),root);
  fs.rmSync(stateDir,{recursive:true,force:true});
}
