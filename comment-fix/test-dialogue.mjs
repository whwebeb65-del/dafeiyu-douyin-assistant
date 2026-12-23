import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {outreachCue,rankInterests,stateFor,rhythm,settleMs,alignSpeech,sampleSpeech,boundSpeech} from './dialogue.mjs';
import {install} from '../memory-bank/bank.mjs';
import {MemoryStore} from '../Dafeiyu-local/resources/api-runtime/memory.mjs';
import {ChatAgent} from '../Dafeiyu-local/resources/api-runtime/chat-agent.mjs';
import {createRuntimeConversationMemory} from '../Dafeiyu-local/resources/api-runtime/runtime-conversation-memory.mjs';
const contact={name:'虚构好友',id:'conv:'+'c'.repeat(64),isGroup:false,identityVerified:true,identityKind:'native-conversation',identityVersion:2,identityHash:'c'.repeat(64),identityBinding:'binding:'+'c'.repeat(64),verifiedAt:new Date().toISOString(),authorizationKind:'manual'};
async function run(old,latest) {
 const store=new MemoryStore(':memory:',{qqMemoryPath:null});install(store.db);
 const filler=['哈哈','确实','刚吃完饭','吃的啥','牛肉面','哪家','学校旁边','哦哦','晚上上线不','九点吧','行','到时候喊我','收到','雨停了','好耶','那出门了','慢点','嗯嗯'];
 const all=[...old,...filler,...latest].map((text,i)=>({text,id:'msg'+i,nativeCreatedAt:new Date(Date.now()-3600000*(old.length+filler.length+latest.length-i)).toISOString(),sender:i<old.length||i>=old.length+filler.length||(i-old.length)%2===0?'incoming':'outgoing'}));
 const session=createRuntimeConversationMemory({store,contact,messages:all}).session;
 let report;
 const agent=new ChatAgent({config:{},personaMemory:{snapshot:()=>({manualText:"原人格\n### 热梗世界书 3.1 · 蛋挞（仅供好友单聊）\n测试不能出现的口头禅\n说回朋友眼前这句话。没合适的梗，直接聊细节。",interests:[]})},conversationMemory:session,replyProvider:async({system,messages})=>{

  assert.ok(latest.every(t=>messages.some(m=>m.content===t)));
  assert.ok(system.includes('原人格')&&!system.includes('测试不能出现的口头禅'));
  report=system;return {text:'离线单元测试'};},fetchImpl:()=>{throw Error('offline')}});
 try {
   await agent.reply({messages:all.slice(-12),conversation:{displayName:contact.name,isGroup:false},replyToIds:all.slice(-latest.length).map(m=>m.id)});
   return report;
 }finally{store.close();}
}
const interview='我下周一去面试，下周就出结果了';
for (const q of ['面试过了！','过了！！！','我拿到offer了'])assert.ok((await run([interview],[q])).includes(interview),q);
const uncertain=await run([interview,'我周末要去考试'],['过了！！！']);
assert.match(uncertain,/有多个可能/);
assert.ok(!uncertain.includes(interview));
for(const q of ['我最喜欢喝什么？','那我现在点什么咖啡？']){
  const result=await run(['我最喜欢喝冰美式','我改口了，以后只喝热拿铁，不喝冰的了'],[q]);
  assert.match(result,/热拿铁/);assert.doesNotMatch(result,/冰美式|【梗义/);
}
const name=await run(['以后叫我阿梨','别叫阿梨了，改叫我小鹿'],['还记得我让你叫我什么吗']);
assert.match(name,/小鹿/);assert.doesNotMatch(name,/以后叫我阿梨/);
const serious=await run([],['我今天','算了','其实有点难受']);
assert.match(serious,/先理会/);assert.match(serious,/连发/);assert.doesNotMatch(serious,/【梗义/);
assert.doesNotMatch(await run([],['别开玩笑了','我真的有点难受']),/【梗义|疯狂星期四/);
assert.match(await run([],['烂手回冬啥意思']),/越帮越忙/);
assert.doesNotMatch(await run(['我朋友最喜欢吃辣','我最喜欢火锅，手机号13800000000'],['我喜欢吃什么？']),/13800000000|我朋友最喜欢/);
assert.match(await run([],['你觉得我只有一块胸肌对吗']),/独立判断/);
assert.equal(settleMs([{text:'我跟你说'}]),1250);
assert.equal(settleMs([{text:'我有点难受'}]),0);
assert.equal(stateFor([{text:'嗯'}],['我今天很难受']).serious,true);
assert.equal(stateFor([{text:'没事了'}],['我今天很难受']).serious,false);
assert.equal(outreachCue([{kind:'text',sender:'incoming',text:'别找我了'}]).skip,true);
assert.match(outreachCue([{kind:'text',sender:'incoming',text:'明天去面试'}]).hint,/进展/);
assert.equal(rankInterests([{topic:'运动',evidenceCount:5},{topic:'足球',evidenceCount:2}],'看足球吗')[0].topic,'足球');
const date=Date.now()-1000000,receipts=[{at:new Date(date).toISOString(),messageId:'r0'}];
const samples=Array.from({length:5},(_,i)=>({localMessageKey:createHash('sha256').update(JSON.stringify('r'+(i+1))).digest('hex'),
 metadata:{role:'assistant',timeBasis:'native-created-at'},content:'自己说过的短句',createdAt:date+200000+12000*i}));
const style=rhythm(samples,receipts);
assert.match(style,/偏短句/);assert.doesNotMatch(style,/自己说过的/);
assert.equal(rhythm(samples,[...receipts,{at:new Date(date).toISOString(),messageId:'r1'}]),'');
const folder=mkdtempSync(join(tmpdir(),'dfy-audio-'));
try{
 let reads=0;
 const adapter={settings:async()=>({enabled:true,backend:'local-whisper'}),transcribeAudio:async()=>{reads++;return {backend:'local-whisper',kind:'transcription',ok:true,text:'验证内容',segments:[{}]}}};
 const inspector={getMediaAdapter:async()=>adapter,captureAudio:async()=>({data:'dGVzdA==',bytes:4,videoId:'315',beforeTime:1,afterTime:3.7,seconds:2.7,state:{video:{id:'315'}}})};
 const sample=await sampleSpeech(inspector,'315',undefined,()=>{});
 const observed={observation:{videoId:'315',beforeTime:1,afterTime:4},state:{video:{id:'315'}}};
 await alignSpeech(observed,sample,undefined,()=>{},folder);
 assert.equal(boundSpeech(observed,'315').text,'验证内容');
 assert.equal(boundSpeech(observed,'314'),undefined);
 assert.equal(boundSpeech({...observed},'315'),undefined);
 assert.equal(await sampleSpeech(inspector,'314',undefined,()=>{}),undefined);
 await alignSpeech({...observed,observation:{videoId:'315',beforeTime:11,afterTime:14}},sample,undefined,()=>{},folder);
 assert.equal(reads,1);
 adapter.settings=async()=>({enabled:true,backend:'minimax'});
 assert.equal(await sampleSpeech(inspector,'315',undefined,()=>{}),undefined);
 assert.equal(readdirSync(folder).length,0);
}finally{rmSync(folder,{recursive:true,force:true});}
console.log('PASS · 偏好更正、同义话题、事件歧义、情绪、连发、口吻回执、兴趣、隐私、主动开口、音画绑定与降级');
