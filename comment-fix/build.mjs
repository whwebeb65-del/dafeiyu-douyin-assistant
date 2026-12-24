import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {patch, patchCommentAgent, patchSwitch, patchChatContacts, patchReplyFormatting} from './patch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'Dafeiyu-local');
const app = path.join(dir, 'resources/app');
const seed = path.join(dir, 'resources/api-runtime');
const sha = value => createHash('sha256').update(value).digest('hex');
const check = (file, hash) => assert.equal(sha(fs.readFileSync(file)), hash, path.basename(file));
const official = 'bf38a5d2c20129823201a3f9c153fbe63c0979036ab4ab4daf6cc9fd2b75675a';
const exeDigest = 'a45568939889109230e8ecc72ff1dc04b0d6c7ce4714204e981df59dd76a1207';
const tree = (folder) => {
  const hash = createHash('sha256');
  let files = 0;
  function visit(base, prefix) {
    for (const e of fs.readdirSync(base, {withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
      const file = path.join(base,e.name);
      const rel = prefix+e.name;
      assert(!e.isSymbolicLink() && (e.isFile()||e.isDirectory()), 'Unexpected link or special file');
      // Chromium may append a plain-text Crashpad pipe diagnostic beside the EXE.
      // Permit only that format at the top level. The API runtime still hashes every file.
      if(folder===dir && rel==='debug.log' && e.isFile() && fs.statSync(file).size<=65536) {
        const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);
        if(lines.every(line=>!line || /^\[\d{4}\/\d{6}\.\d+:ERROR:third_party\\crashpad\\crashpad\\util\\win\\registration_protocol_win\.cc:\d+\] TransactNamedPipe: [^\x00-\x1f]{1,180} \(0x[\da-fA-F]+\)$/.test(line))) continue;
      }
      if (e.isDirectory()) visit(file,rel+'/');
      else { hash.update(rel).update('\0').update(fs.readFileSync(file)).update('\0'); files++; }
    }
  }
  assert(!fs.lstatSync(folder).isSymbolicLink());
  visit(folder,'');
  return {runtimeId:hash.digest('hex'),files};
};

check(path.join(root,'Dafeiyu-Douyin-API-1.5.0-win-x64.exe'), official);
if(process.argv[2] === '--verify'){
  const result = tree(dir);
  assert.equal(result.runtimeId,process.argv[3],'Local build failed verification');
  console.log('OK', result.files);
  process.exit(0);
}
function refreshFeatures(chatOnly = false) {
  const features = chatOnly ? [] : [
    ['public-comment-agent.mjs',patchCommentAgent],
    ['core.mjs',patchSwitch]
  ];
  features.push(['chat-browser.mjs',patchChatContacts]);
  const modified = features.map(([file, transform])=> {
    const location = path.join(seed,file);
    return [location,transform(fs.readFileSync(location))];
  });
  for(const [location,source] of modified) fs.writeFileSync(location,source);
}
function addOutreach() {
  const changes = new Map();
  function edit(name, before, after) {
    const location=path.join(seed,name+'.mjs');
    const code=changes.get(location)??fs.readFileSync(location,'utf8');
    assert.equal(code.split(before).length,2,'Unexpected '+name+' source at '+before.slice(0,44));
    changes.set(location,code.replace(before,()=>after));
  }
  edit('chat-service','import { bindMemoryContact }',`import { observe, considerOpening } from './friend-outreach.mjs';
import { bindMemoryContact }`);
  edit('chat-service','          contact = this.refreshAuthorizedContact(contact, verified);\n          if (mark.baselinePending)',`          contact = this.refreshAuthorizedContact(contact, verified);
          try { observe(this.stateDir,contact,messages,snapshot); } catch { /* Never block a normal reply. */ }
          if (mark.baselinePending)`);
  edit('chat-service','if (!fresh.length) {await this.processAutoBacklog(contact,mark,snapshot,messages,signal);continue;}',`if (!fresh.length) {
            await this.processAutoBacklog(contact,mark,snapshot,messages,signal);
            try { await considerOpening(this,contact,mark,snapshot,messages,signal); }
            catch { signal.throwIfAborted(); this.assertOwned(); }
            continue;
          }`);
  edit('autonomous-share','import { readFriendInteractionsEnabled,',`import { limitShare, shareOptions } from './friend-outreach.mjs';
import { readFriendInteractionsEnabled,`);
  edit('autonomous-share','return { enabled: readFriendInteractionsEnabled(this.stateDir) && state.enabled',
    'return limitShare(this.stateDir,{ enabled: readFriendInteractionsEnabled(this.stateDir) && state.enabled');
  edit('autonomous-share',"processedRecipients, deliveryType: 'native-card', currentObservedVideoOnly: true };",
    "processedRecipients, deliveryType: 'native-card', currentObservedVideoOnly: true }, this.now());");
  edit('autonomous-share',"if (!policy.enabled) throw fail('自主分享尚未启用。');",`if (!policy.enabled) throw fail('自主分享尚未启用。');
    if (!shareOptions(this.stateDir,this.now(),operationId).recipients.some(c=>c.id===input.recipientId))
      throw fail('这位好友今天不适合再主动分享，已跳过。',403);`);
  edit('api-agent','valid ? value.recipients.map(({ id, name }) => ({ id, name })) : [];',
    'valid ? value.recipients.map(({ id, name, topics }) => ({ id, name, topics })) : [];');
  edit('api-agent','；多位对象使用recipientIds数组，例如 {"action":"share","recipientIds":["许可ID甲","许可ID乙"],"reason":"适合分享的具体内容","topics":[],"reflection":"依据实际采样"}。两种收件人字段不能同时出现，只能选宿主许可名单中的ID，宿主会逐个处理并去重。',
    '。每条视频最多选一位，填许可名单里的一个 recipientId。遇到适合聊的有趣片段可以主动分享。好友的 topics 只是宽泛的话题线索，优先匹配，切勿猜测私人信息。跳过广告、低俗、争议或涉及隐私的内容，不要为了凑数转发。');
  edit('autonomous-watch','const recipients = decision.recipientIds ?? [decision.recipientId];',
    'const recipients = (decision.recipientIds ?? [decision.recipientId]).slice(0,1);');
  // A user who keeps the model key only in memory should not lose today's scheduled
  // watch round to an empty-key error in the time between startup and key entry.
  edit('app','  server.watchSchedule.start();','  if (config.apiKey) server.watchSchedule.start();');
  edit('app','    void friendInteractions.reconcile();\n    return publicApiConfig(config);',
    '    void friendInteractions.reconcile();\n    if (config.apiKey) watchSchedule.start();\n    return publicApiConfig(config);');
  changes.set(path.join(seed,'friend-outreach.mjs'),fs.readFileSync(path.join(root,'comment-fix/friend-outreach.mjs'),'utf8'));
  return changes;
}
function addReplyFix(changes=new Map()) {
  for(const name of ['chat-agent','chat-message','chat-browser']){
    const location=path.join(seed,name+'.mjs');
    changes.set(location,patchReplyFormatting(name,changes.get(location)??fs.readFileSync(location)));
  }
  changes.set(path.join(seed,'friend-outreach.mjs'),fs.readFileSync(path.join(root,'comment-fix/friend-outreach.mjs'),'utf8'));
  return changes;
}
async function receiptChanges() {
  const {patchReceiptReader,patchReviewCard}=await import('./receipt-patch.mjs');
  return new Map([['comment-browser.mjs',patchReceiptReader],['public/app.js',patchReviewCard]].map(([file,transform])=>{
    const location=path.join(seed,file);
    return [location,transform(fs.readFileSync(location))];
  }));
}
async function sharedReadingChanges() {
  const {sharedCommentPatch}=await import('./shared-comment-patch.mjs');
  const {sharedReadingPatch}=await import('./shared-reading-patch.mjs');
  const shared=sharedCommentPatch(seed);
  const ready=sharedReadingPatch(seed,shared);
  return ready;
}
function increaseVideoSharing() {
  // Run after the identity, receipt and owner-quiet patches in both build paths.
  const changes=new Map();
  function replaceOnce(file,from,to) {
    const target=path.join(seed,file);
    const source=fs.readFileSync(target,'utf8');
    assert.equal(source.split(from).length,2,'Unexpected sharing logic in '+file);
    changes.set(target,source.replace(from,()=>to));
  }
  replaceOnce('friend-outreach.mjs','const left=2-count+(current?1:0);','const left=3-count+(current?1:0);');
  replaceOnce('api-agent.mjs','遇到适合聊的有趣片段可以主动分享。好友的 topics 只是宽泛的话题线索，优先匹配，切勿猜测私人信息。',
    '有分享许可时，遇到和某位好友的 topics 明显匹配、能聊出具体话题的精彩片段，优先选 share。好友的 topics 只是宽泛的话题线索，切勿猜测私人信息。');
  return changes;
}
if (!process.argv[2]) throw new Error('请先使用根目录的构建脚本。');
const base = path.resolve(process.argv[2]);
const bin = path.join(base,'大肥鱼抖音助手.exe');
const archive = path.join(base,'resources/app.asar');
check(bin,exeDigest);
check(archive,'f15473d1ae7be9750138cb0db56501e95462b26d51ccd9bf9569ab94c2251c81');
const raw = fs.readFileSync(archive);
const data = JSON.parse(raw.toString('utf8',16,16+raw.readUInt32LE(12)));
const start = 8+raw.readUInt32LE(4);
const read = item => raw.subarray(start+Number(item.offset),start+Number(item.offset)+item.size);
const manifest = JSON.parse(read(data.files.app.files['build-manifest.json']));
const original = path.join(base, 'resources/api-runtime');
assert.deepEqual(tree(original),{runtimeId:manifest.runtimeId, files:manifest.files});
check(path.join(base,'resources/runtime/node/node.exe'),'c6335d08331c23d68b9f2b18adb102002d76ef150b47248e954c507e0d033664');
assert(!fs.existsSync(dir), '已有构建目录。请换一个空目录构建，避免覆盖现有应用。');
fs.mkdirSync(dir,{recursive:true});
for(const e of fs.readdirSync(base,{withFileTypes:true})){
  if(e.name === 'resources') continue;
  assert(!e.isSymbolicLink());
  if(e.isDirectory()) { assert.equal(e.name,'locales'); tree(path.join(base,e.name)); }
  fs.cpSync(path.join(base,e.name),path.join(dir,e.name===path.basename(bin)?'Dafeiyu.exe':e.name),{recursive:true});
}
fs.cpSync(original, seed,{recursive:true});
fs.cpSync(path.join(base,'resources/runtime/node'),path.join(dir,'resources/runtime/node'),{recursive:true});
function unpack(folder, items) {
  fs.mkdirSync(folder,{recursive:true});
  for (const [name, entry] of Object.entries(items)) {
    assert(name !== '.' && name !== '..' && !/[\\/:]/.test(name));
    const file = path.join(folder,name);
    if(entry.files) unpack(file,entry.files);
    else { assert(!entry.link && !entry.unpacked); fs.writeFileSync(file,read(entry)); }
  }
}
unpack(app,data.files);
const moduleFile = path.join(seed,'comment-browser.mjs');
fs.writeFileSync(moduleFile,patch(fs.readFileSync(moduleFile)));
for(const [location,src] of await receiptChanges())fs.writeFileSync(location,src);
refreshFeatures();
const {dialoguePatch}=await import('./dialogue-patch.mjs');
const {videoCoverPatch}=await import('./video-cover-patch.mjs');
const {chatViewportPatch}=await import('./chat-viewport-patch.mjs');
const {ownerPatch}=await import('./owner-patch.mjs');
const {gapPatch}=await import('./reply-gap-patch.mjs');
const priorFixes=videoCoverPatch(seed,dialoguePatch(seed,addReplyFix(addOutreach())));
for(const [location,src] of gapPatch(seed,ownerPatch(seed,chatViewportPatch(seed,priorFixes))))fs.writeFileSync(location,src);
const main = path.join(app,'app/main.mjs');
const originalMain = fs.readFileSync(main,'utf8');
assert(originalMain.includes('大肥鱼抖音助手 · 独立 API 版'));
fs.writeFileSync(main,originalMain.replace('大肥鱼抖音助手 · 独立 API 版','大肥鱼抖音助手 · 本地评论修复版'));
const {campusPatch}=await import('./campus-api-patch.mjs');
for(const [location,src] of campusPatch(seed,app))fs.writeFileSync(location,src);
for(const [location,src] of increaseVideoSharing())fs.writeFileSync(location,src);
const {allDaySharingPatch}=await import('./all-day-sharing-patch.mjs');
for(const [location,src] of allDaySharingPatch(seed))fs.writeFileSync(location,src);
const {quotedRepliesPatch}=await import('./quoted-replies-patch.mjs');
const {interactionPatch}=await import('./interaction-patch.mjs');
const finalChanges=interactionPatch(seed,quotedRepliesPatch(seed,await sharedReadingChanges()));
for(const [location,src] of finalChanges)fs.writeFileSync(location,src);
// Set the reference budget only on a new local profile. Keep automatic
// watching disabled until the operator enables it inside the app.
const limitsFile=path.join(seed,'video-limits.mjs');
const initial=fs.readFileSync(limitsFile,'utf8');
const limitAnchor='dailyMinutes: 10, dailyRequests:30';
assert.equal(initial.split(limitAnchor).length,2);
fs.writeFileSync(limitsFile,initial.replace(limitAnchor,'dailyMinutes: 30, dailyRequests:1000'));
const updated = tree(seed);
assert.equal(updated.files,manifest.files+4);
assert.notEqual(updated.runtimeId,manifest.runtimeId);
fs.writeFileSync(path.join(app,'app/build-manifest.json'),JSON.stringify({...manifest,...updated},null,2)+'\n');
console.log('Local runtime:',updated.runtimeId);
console.log('Local build:',tree(dir).runtimeId);

