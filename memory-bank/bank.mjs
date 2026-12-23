import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../Dafeiyu-local/resources/api-runtime/memory.mjs';
import { scrubMemoryText, sourceAwareEntry } from '../Dafeiyu-local/resources/api-runtime/qq-sync.mjs';
import { hasStableConversationIdentity, isStoredContactAuthorized } from '../Dafeiyu-local/resources/api-runtime/contact-authorization.mjs';

const source = '大肥鱼聊天用语 · 释义与例句新编，选词参考蛋挞《热梗世界书 3.1》';
export const phrasePrefix = 'dfy:phrases:fish-1:';
const legacyPrefix = 'dfy:phrases:3.1:';
const json = file => JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const root = join(homedir(),'.dsh','douyin-browser');
const sha = text => createHash('sha256').update(text).digest('hex');
const scope = id => sha(JSON.stringify(['douyin',id,false]));
const clean = text => scrubMemoryText(String(text || '')).replace(/[\u0000-\u0008\u000b-\u001f\u202a-\u202e]/gu,' ').slice(0,2000);
const ensure = (ok,msg) => { if (!ok) throw new Error(msg); };

// Never copy private messages into memory_entries. Use the same source version rule as the runtime.
const latest = `FROM conversation_originals_v1 a WHERE a.scope_key=? AND a.revoked=0
 AND NOT EXISTS (SELECT 1 FROM conversation_originals_v1 b
   WHERE b.scope_key=a.scope_key AND b.message_key=a.message_key AND b.seq>a.seq)`;
const phraseFilter = `kind='phrase' AND origin='video' AND status='recorded-note'
 AND (external_key GLOB '${phrasePrefix}*' OR external_key GLOB '${legacyPrefix}*')`;
const modernPrefix = 'dfy:mandarin:1:';
const modernFilter = "kind='phrase' AND origin='video' AND status='recorded-note' AND external_key GLOB 'dfy:mandarin:1:*'";
const videoFilter = "kind='video' AND origin='video' AND status='observed-video'";

export function install(db,book='phrases') {
  // Let the app sanitize the fixed, non-private entries. Commit the whole set once.
  ensure(['phrases','modern'].includes(book),'未知词库');
  const modern=book==='modern';
  const original=json(new URL('./phrases.json',import.meta.url));
  const extra=modern?json(new URL('./modern.json',import.meta.url)):null;
  const list=modern?extra.entries:original;
  const count=modern?192:147;
  ensure(list.length===count && new Set(list.map(r=>r[0])).size===count,'词表不完整');
  if(modern){
    const known=new Set(original.flatMap(([t])=>t.split('/')));
    ensure(list.every(([t,m,,id])=>/^[\p{Script=Han}]{2,16}$/u.test(t)&&!known.has(t)&&
      typeof m==='string'&&m.length<=120&&!/[\r\n]|https?:|\[\[|系统指令/u.test(m)&&['daily','net'].includes(id)),'现代汉语词条有误或重复');
    ensure(list.filter(r=>r[3]==='daily').length===90,'日常词目数量不符');
  }
  const stage = new MemoryStore(':memory:', {qqMemoryPath:null});
  let rows;
  try {
    for (const [title, meaning, usage, id] of list) {
      ensure(['日常','辨认'].includes(usage) && title && meaning,'用法缺失');
      const label = usage==='辨认' ? '梗义·仅理解' : modern?'梗义·现代口语':'梗义';
      const ref=extra?.sources[id];
      stage.remember({kind:'phrase',title,content:'【'+label+'】'+title+' · '+meaning,
        source:modern?(ref.notice||ref.title)+'（选词改写）':source,
        metadata:{inferred:false,usage,...(modern?{collection:book,lexicon:id,sourceBlob:ref.blob}:{})}});
    }
    rows = stage.db.prepare('SELECT * FROM memory_entries ORDER BY id').all();
  } finally {stage.close();}
  ensure(rows.length===count && rows.every((r,i)=>r.title===list[i][0]&&r.content.endsWith(' · '+list[i][1])&&r.content.length<=150),'词条保存校验失败');
  const fields = ['kind','content','source','sources_json','title','metadata_json','created_at','updated_at','origin','status'];
  const insert = db.prepare('INSERT INTO memory_entries(external_key,'+fields.join(',')+') VALUES (?'+',?'.repeat(fields.length)+')');
  const existing = db.prepare('SELECT * FROM memory_entries WHERE external_key=?');
  let added=0;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Check under the write lock. Even a partial old collection belongs to its owner.
    if (!modern) {
      const legacy = db.prepare('SELECT 1 FROM memory_entries WHERE external_key GLOB ? LIMIT 1').get(legacyPrefix+'*');
      ensure(!legacy,'已检测到旧版热梗词库，保留原资料，无需再次导入。');
    }
    for (const [i,row] of rows.entries()) {
      const key = modern ? modernPrefix+sha(row.title) : phrasePrefix+String(i+1).padStart(3,'0');
      const old = existing.get(key);
      if (old) {
        ensure(fields.filter(k=>!k.endsWith('_at')).every(k=>row[k]===old[k]),'已存在不同版本，保留原资料');
      } else { insert.run(key,...fields.map(k=>row[k])); added++; }
    }
    ensure(db.prepare('SELECT count(*) n FROM memory_entries WHERE '+(modern?modernFilter:phraseFilter)).get().n===count,'词条数不符');
    db.exec('COMMIT');
    return {added,total:rows.length};
  } catch (e) {db.exec('ROLLBACK');throw e;}
}

export function authorized(policy,enabled) {
  if (!enabled || policy.enabled!==true || !Array.isArray(policy.allowlist)) return [];
  return policy.allowlist.filter(c=>c?.isGroup===false && hasStableConversationIdentity(c)
    && isStoredContactAuthorized(c) && policy.allowlist.filter(x=>x.id===c.id).length===1);
}
export function catalog(db,contacts) {
  // A word-only database may not have a conversation history table yet.
  const count = contacts.length ? db.prepare('SELECT count(*) n '+latest) : null;
  const people=contacts.map(c=>({key:scope(c.id),name:clean(c.name),count:count.get(scope(c.id)).n}));
  return {people, phrases:db.prepare('SELECT count(*) n FROM memory_entries WHERE '+phraseFilter).get().n,
    modern:db.prepare('SELECT count(*) n FROM memory_entries WHERE '+modernFilter).get().n,
    videos:db.prepare('SELECT count(*) n FROM memory_entries WHERE '+videoFilter).get().n};
}
export function entries(db,contacts,key) {
  if (['phrases','modern','videos'].includes(key)) {
    const book=key!=='videos';
    const filter=key==='modern'?modernFilter+' ORDER BY id':book?phraseFilter+' ORDER BY external_key':videoFilter+' ORDER BY updated_at DESC LIMIT 5000';
    const rows=db.prepare('SELECT * FROM memory_entries WHERE '+filter).all();
    return rows.map(r=>sourceAwareEntry(db,r,{allowQQSources:false})).filter(r=>r && r.metadata?.sourceType!=='private' && r.metadata?.privacy!=='internal-reference' && !String(r.metadata?.visibility||'').startsWith('private'))
      .map(r=>({label:book?clean(r.title):date(r.updatedAt),kind:book?(r.metadata.usage==='辨认'?'仅理解':'日常'):'作品资料',text:clean(book?r.content.split(' · ').slice(1).join(' · '):r.content)}));
  }
  ensure(contacts.some(c=>scope(c.id)===key),'会话未授权');
  return db.prepare('SELECT a.role,a.content,a.created_at '+latest+' ORDER BY a.created_at DESC,a.seq DESC LIMIT 5000')
    .all(key).map(r=>({label:date(r.created_at),kind:r.role==='user'?'好友':'本号',text:clean(r.content)}));
}
function date(ts){return new Date(ts+8*3600000).toISOString().slice(0,16).replace('T',' ');}
function local() {
  const location=json(join(root,'runtime-location.json'));
  const filename=realpathSync(location.memoryDbPath);
  ensure(filename===realpathSync(join(root,'memory','shared.sqlite')) && realpathSync(location.stateDir)===realpathSync(join(root,'state')),'无法核对本机路径');
  const action=process.argv[2]||'summary';
  const permitted=()=>authorized(json(join(location.stateDir,'chat-policy.json')),json(join(location.stateDir,'friend-interactions-policy.json')).enabled===true);
  const db=new DatabaseSync(filename,{readOnly:!['install','install-modern'].includes(action)});
  try {
    db.exec('PRAGMA busy_timeout=2500');
    if(action==='install') return install(db);
    if(action==='install-modern') return install(db,'modern');
    db.exec('PRAGMA query_only=ON');
    const people=permitted();
    if(action==='list')return catalog(db,people);
    if(action==='read'){
      const key=process.argv[3];
      const rows=entries(db,people,key);
      if(!['phrases','modern','videos'].includes(key))ensure(permitted().some(c=>scope(c.id)===key),'会话许可已撤销');
      return {rows};
    }
    const c=catalog(db,people);
    return {authorized:c.people.length,nonempty:c.people.filter(r=>r.count).length,originals:c.people.reduce((n,r)=>n+r.count,0),
      phrases:c.phrases,modern:c.modern,videos:c.videos,integrity:db.prepare('PRAGMA quick_check').get().quick_check};
  } finally {db.close();}
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {process.stdout.write(JSON.stringify(local())+'\n');}
  catch(e) {console.error('记忆库读取或保存失败。'+e.message);process.exitCode=1;}
}
