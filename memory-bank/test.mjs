import assert from 'node:assert/strict';
import {install,catalog,entries,authorized,phrasePrefix} from './bank.mjs';
import {MemoryStore} from '../Dafeiyu-local/resources/api-runtime/memory.mjs';
import {ChatAgent} from '../Dafeiyu-local/resources/api-runtime/chat-agent.mjs';
import {createRuntimeConversationMemory} from '../Dafeiyu-local/resources/api-runtime/runtime-conversation-memory.mjs';

const store = new MemoryStore(':memory:',{qqMemoryPath:null}), db=store.db;
const contact = k=>({name:'同名好友',id:'conv:'+k.repeat(64),isGroup:false,identityVerified:true,
  identityKind:'native-conversation',identityVersion:2,identityHash:k.repeat(64),identityBinding:'binding:'+k.repeat(64),
  verifiedAt:new Date().toISOString(),authorizationKind:'manual'});
const a=contact('a'),b=contact('b');
const allowed=authorized({enabled:true,allowlist:[a,b,{...contact('c'),isGroup:true},{...contact('d'),identityVerified:false}]},true);
assert.equal(allowed.length,2);
assert.equal(authorized({enabled:true,allowlist:[a,b]},false).length,0);
const incoming=(id,text,t)=>({id,sender:'incoming',text,nativeCreatedAt:new Date(1750000000000+t*1000).toISOString()});
try {
  store.remember({content:'测试用旧笔记'});
  assert.equal(install(db).added,147);
  assert.equal(install(db).added,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM memory_entries').get().n,148);
  const phrases=entries(db,allowed,'phrases');
  assert.equal(phrases.length,147);
  assert.equal(phrases.filter(r=>r.kind==='仅理解').length,62);
  assert.match(phrases[52].text,/下一关/);
  assert.ok(phrases.every(r=>r.label && r.text));
  assert.deepEqual(install(db,'modern'),{added:192,total:192});
  assert.equal(install(db,'modern').added,0);
  assert.deepEqual(entries(db,allowed,'phrases'),phrases);
  const modern=entries(db,allowed,'modern');
  assert.equal(modern.length,192);
  assert.equal(modern.filter(r=>r.kind==='仅理解').length,47);
  const demo=createRuntimeConversationMemory({store,contact:a,messages:[],isAuthorized:()=>true}).session;
  let prompt;
  const offline=new ChatAgent({config:{},conversationMemory:demo,replyProvider:async({system})=>{
    prompt=system;return {text:'模拟接话'};
  },fetchImpl:async()=>{throw Error('测试不得联网')}});
  async function inspect(text){
    prompt='';
    await offline.reply({messages:[incoming('sample',text,50)],conversation:{displayName:a.name,isGroup:false},replyToIds:['sample']});
    assert.ok(prompt);
    assert.ok((prompt.match(/【梗义/g)||[]).length<=1);
    return prompt;
  }
  for(const {label} of modern){
    assert.ok((await inspect('他说'+label+'，啥意思')).includes(label+' · '),label);
  }
  assert.match(await inspect('我真的会谢，外卖又送错了'),/我真的会谢 · .*反话/);
  assert.match(await inspect('我都社死了哈哈'),/【梗义·仅理解】社死/);
  assert.match(await inspect('这下拔草了'),/拔草 · .*打消念头/);
  assert.match(await inspect('明天通勤两小时'),/通勤 · .*单程/);
  assert.doesNotMatch(await inspect('我真的会谢，别损了，我好难过'),/【梗义/);
  assert.doesNotMatch(await inspect('你会做红烧鱼吗'),/【梗义/);
  const rows=db.prepare("SELECT id FROM memory_entries WHERE external_key GLOB 'dfy:mandarin:1:*' ORDER BY id").all();
  db.prepare('DELETE FROM memory_entries WHERE id=?').run(rows[0].id);
  db.prepare("UPDATE memory_entries SET content='测试人工修改' WHERE id=?").run(rows[1].id);
  assert.throws(()=>install(db,'modern'),/保留原资料/);
  assert.equal(entries(db,allowed,'modern').length,191);
  const key=phrasePrefix;
  db.prepare('DELETE FROM memory_entries WHERE external_key=?').run(key+'001');
  db.prepare("UPDATE memory_entries SET content='已手动更新' WHERE external_key=?").run(key+'002');
  assert.throws(()=>install(db),/保留原资料/);
  assert.equal(entries(db,allowed,'phrases').length,146);
  let ok=true;
  const open=(contact,messages=[])=>createRuntimeConversationMemory({store,contact,messages,isAuthorized:()=>ok}).session;
  const more=Array.from({length:18},(_,i)=>incoming('later'+i,'模拟闲聊天气'+i,i+2));
  open(a,[incoming('one','我最喜欢的动物是小熊猫',0),...more]);
  open(b,[incoming('one','我最喜欢的动物是羊驼',0),...more]);
  const ca=open(a),cb=open(b);
  const ask=(s,query)=>s.buildReplyContext({query}).text;
  const fromA=ask(ca,'我最喜欢的动物是什么');
  assert.match(fromA,/小熊猫/);assert.doesNotMatch(fromA,/羊驼/);
  assert.match(ask(cb,'我最喜欢的动物是什么'),/羊驼/);
  assert.doesNotMatch(ask(cb,'小熊猫'),/小熊猫/);
  assert.match(ask(ca,'烂手回冬啥意思'),/越帮越忙/);
  assert.match(ask(ca,'666还有第二关'),/居然还有下一关/);
  assert.match(ask(cb,'疯狂星期四'),/仅理解/);
  assert.ok(!store.recallForChat({query:'小熊猫'}).entries.length);
  const people=catalog(db,allowed).people;
  assert.equal(catalog(db,allowed).modern,191);
  assert.equal(people[0].count,19);
  assert.throws(()=>entries(db,[a],people[1].key),/会话未授权/);
  assert.ok(entries(db,allowed,people[0].key).every(r=>!r.text.includes('羊驼')));
  const agent=new ChatAgent({config:{},conversationMemory:ca,replyProvider:async({system})=>{
    assert.match(system,/小熊猫/);assert.doesNotMatch(system,/羊驼/);
    assert.match(system,/越帮越忙/);return {text:'本机模拟'};
  },fetchImpl:()=>{throw Error('禁止联网')}});
  await agent.reply({messages:[incoming('new','我最喜欢的动物是什么？烂手回冬呢',50)],conversation:{displayName:a.name,isGroup:false}});
  open(a,[incoming('one','后来改了，现在偏爱海豚',46)]);
  assert.doesNotMatch(ask(ca,'小熊猫'),/小熊猫/);
  assert.match(ask(ca,'海豚'),/海豚/);
  db.prepare('UPDATE conversation_originals_v1 SET revoked=1 WHERE seq=(SELECT max(seq) FROM conversation_originals_v1)').run();
  assert.ok(!entries(db,allowed,people[0].key).some(r=>/海豚|小熊猫/.test(r.text)));
  assert.doesNotMatch(ask(ca,'海豚 小熊猫'),/海豚|小熊猫/);
  ok=false;
  assert.throws(()=>ask(ca,'海豚'),/许可已撤销/);
} finally {store.close();}

// Simulate a pre-existing collection, including a personal edit, entirely in memory.
const legacy = new MemoryStore(':memory:',{qqMemoryPath:null});
try {
  const db=legacy.db, oldPrefix='dfy:phrases:3.1:';
  assert.notEqual(phrasePrefix,oldPrefix);
  install(db);
  db.prepare('UPDATE memory_entries SET external_key=replace(external_key,?,?)').run(phrasePrefix,oldPrefix);
  db.prepare('UPDATE memory_entries SET content=? WHERE external_key=?').run('【梗义】欧坤 · 我自己改的解释',oldPrefix+'001');
  const snapshot=()=>db.prepare('SELECT * FROM memory_entries ORDER BY id').all();
  for (const expected of [147,146]) {
    if (expected===146) db.prepare('DELETE FROM memory_entries WHERE external_key=?').run(oldPrefix+'002');
    const before=snapshot();
    assert.equal(catalog(db,[]).phrases,expected);
    const visible=entries(db,[],'phrases');
    assert.equal(visible.length,expected);
    assert.equal(visible[0].text,'我自己改的解释');
    assert.throws(()=>install(db),/旧版热梗词库，保留原资料/);
    assert.deepEqual(snapshot(),before);
  }
  assert.equal(install(db,'modern').added,192);
  assert.equal(catalog(db,[]).phrases,146);
} finally {legacy.close();}
console.log('PASS · 147 条热梗、旧词库保护、192 条现代口语逐条检索、语境、重复导入、事务回滚、跨轮检索、同名隔离、撤销编辑、权限检查、离线回复上下文');
