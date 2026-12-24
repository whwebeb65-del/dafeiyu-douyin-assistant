import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

// This helper is embedded in the in-page readers. Only read data properties.
// Never invoke application handlers or use a nickname as a routing identifier.
function replyMetadata(node, composer = false) {
  const ids=new Set(), parents=new Set(), recipients=new Set(), authors=new Set(), videos=new Set();
  let conflict=false;
  const field=(value,key)=>{
    if (!value || typeof value!=='object') return;
    const d=Object.getOwnPropertyDescriptor(value,key);
    if (d && !('value' in d)) conflict=true;
    return d?.value;
  };
  const add=(set,value,zero=false)=>{
    if (value==null || value==='') return;
    if (typeof value!=='string' && !Number.isSafeInteger(value) && typeof value!=='bigint') {conflict=true;return;}
    const id=String(value);
    if(zero&&id==='0')return;
    if (set===authors ? !/^[A-Za-z0-9_-]{5,300}$/.test(id)||id==='self' : !/^[1-9]\d{0,63}$/.test(id)) conflict=true;
    else set.add(id);
  };
  const fields=(set,object,keys,zero)=>{for(const key of keys)add(set,field(object,key),zero)};
  const info=value=>{
    if (!value || typeof value!=='object') return;
    fields(ids,value,['cid','commentId','comment_id']);
    fields(videos,value,['awemeId','aweme_id','videoId']);
    fields(parents,value,['replyId','reply_id','parentCommentId','parent_comment_id'],true);
    fields(recipients,value,['replyToReplyId','reply_to_reply_id'],true);
    fields(authors,field(value,'user'),['secUid','sec_uid']);
  };
  const marker=node.matches('[data-e2e="comment-reply-target"],.PPsJmqBy');
  if(composer) {
    for(const key of ['data-reply-comment-id','data-reply-to-comment-id','data-reply-id','data-parent-comment-id'])add(ids,node.getAttribute(key),true);
    if(marker)for(const key of ['data-comment-id','data-cid'])add(ids,node.getAttribute(key));
  } else {
    add(parents,node.getAttribute('data-parent-comment-id'));
    add(parents,node.getAttribute('data-reply-id'),true);
    add(recipients,node.getAttribute('data-reply-to-reply-id'),true);
  }
  const inspect=p=>{
    if(!p)return;
    if(!composer)info(field(p,'commentInfo'));
    else {
      fields(ids,p,['replyCommentId','replyToCommentId','parentCommentId','replyCid','replyId'],true);
      fields(recipients,p,['replyToReplyId','reply_to_reply_id'],true);
      if(marker)info(field(p,'commentInfo'));
      for(const key of ['replyComment','replyCommentInfo','replyToComment','replyTarget','replyInfo','replyData']) {
        const value=field(p,key);
        info(value); info(field(value,'commentInfo')); info(field(value,'comment'));
      }
    }
  };
  for(const prefix of ['__reactProps$','__reactFiber$']) {
    const keys=Object.getOwnPropertyNames(node).filter(k=>k.startsWith(prefix));
    if(keys.length>1)conflict=true;
    if(keys.length!==1)continue;
    let entry=field(node,keys[0]);
    if(prefix==='__reactProps$')inspect(entry);
    else for(let i=0;entry && i<(composer?8:4);i++,entry=field(entry,'return')) {
      const host=field(entry,'stateNode');
      if(host instanceof Element && host!==node && host.matches('[data-e2e="comment-list"],[data-e2e="comment-item"],[data-e2e="comment-reply-item"],.comment-mainContent'))break;
      inspect(field(entry,'memoizedProps'));
    }
  }
  const one=set=>set.values().next().value;
  return {conflict:conflict||[ids,parents,recipients,authors,videos].some(set=>set.size>1),
    id:one(ids),parent:one(parents),recipient:one(recipients),author:one(authors),video:one(videos)};
}

function composerBound(scope,target) {
  const box=scope.closest('.comment-input-container')||scope;
  if(!box.isConnected||box.closest('[data-e2e="comment-list"],[data-e2e="im-dialog"],[data-e2e="comment-item"],[data-e2e="comment-reply-item"],[data-e2e="danmaku-container"]'))return false;
  const inputs=[...box.querySelectorAll('[contenteditable="true"],textarea')];
  const markers=[...box.querySelectorAll('[data-e2e="comment-reply-target"],.PPsJmqBy')];
  if(inputs.length>1 || markers.length>1 || target && inputs.length!==1)return false;
  if(markers.some(el=>el.closest('[contenteditable="true"],textarea')))return false;
  if(target&&markers.length){
    const r=markers[0].getBoundingClientRect();
    if(!(r.width>0&&r.height>0&&r.left<innerWidth&&r.right>0&&r.top<innerHeight&&r.bottom>0))return false;
    for(let n=markers[0];n;n=n.parentElement)if(getComputedStyle(n).visibility!=='visible'||Number(getComputedStyle(n).opacity)===0)return false;
  }
  const label=inputs.some(e=>['aria-label','placeholder','aria-placeholder','data-placeholder'].some(k=>/^回复\s*[@＠]/.test(e.getAttribute(k)||'')));
  if(!target&&(markers.length||label))return false;
  const ids=new Set();
  for(const node of new Set([scope,box,...inputs,...markers,...box.querySelectorAll('.comment-input-inner-container')])){
    const m=replyMetadata(node,true);
    if(m.conflict||m.parent||m.recipient||m.video&&m.video!==target?.videoId||m.author&&m.author!==target?.authorProfile)return false;
    if(m.id)ids.add(m.id);
    if(target&&['data-video-id','data-aweme-id','data-e2e-vid'].some(k=>node.hasAttribute(k)&&node.getAttribute(k)!==target.videoId))return false;
  }
  return target ? ids.size===1&&ids.has(target.commentId) : !ids.size;
}

function ownReplyButton(row) {
  const rows='[data-e2e="comment-item"],[data-e2e="comment-reply-item"]';
  const controls=[...row.querySelectorAll('[data-e2e="comment-reply"],[data-e2e="comment-reply-button"],button,[role="button"],span,div')].filter(el=>{
    if(el.closest(rows)!==row||el.closest('a,input,textarea,[contenteditable],[data-e2e="comment-content"],.comment-item-content,.FduGc_lz > .Sh1Da424,[data-comment-content],[aria-disabled="true"],[disabled],[data-e2e="comment-reply-expand"]'))return false;
    if((el.innerText||el.getAttribute('aria-label')||'').trim()!=='回复')return false;
    if(!el.matches('button,[role="button"],[data-e2e="comment-reply"],[data-e2e="comment-reply-button"]')&&getComputedStyle(el).cursor!=='pointer')return false;
    const r=el.getBoundingClientRect();
    if(!(r.width>1&&r.height>1&&r.left<innerWidth&&r.right>0&&r.top<innerHeight&&r.bottom>0))return false;
    for(let n=el;n;n=n.parentElement)if(getComputedStyle(n).visibility!=='visible'||Number(getComputedStyle(n).opacity)===0)return false;
    const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return hit&&el.contains(hit);
  });
  const unique=controls.filter(el=>!controls.some(other=>el!==other&&el.contains(other)));
  return unique.length===1?unique[0]:null;
}

function targetPresent(snapshot,target) {
  if(!snapshot?.receiptReady)return false;
  const hits=snapshot.rows.filter(r=>r.commentId===target.commentId);
  return hits.length===1&&hits[0].replyEligible&&hits[0].text===target.text&&
    hits[0].authorProfile===target.authorProfile&&hits[0].videoId===target.videoId;
}

// The input may be rerendered after selecting Reply. Reacquire it and demand
// positive evidence that the new editor is bound to exactly the selected cid.
async function selectPublicReply(page,root,target,ownProfileId,check,signal) {
  const input={expectedVideoId:target.videoId,ownProfileId,replyMode:true};
  const button=await page.evaluateHandle(({input,target})=>{
    let found;
    const snapshot=readCommentDom(input,(row,element)=>{if(row.commentId===target.commentId)found=element;});
    return targetPresent(snapshot,target)?found:null;
  },{input,target});
  try{
    if(!button.asElement())throw new Error('无法核对原评论和对应的回复按钮，未填写。');
    await check();
    if(!await root.evaluate(replyComposerCheck,null))throw new Error('输入框已有回复目标，未切换。');
    const empty=await root.evaluate(box=>{
      const inputs=box.querySelectorAll('textarea,[contenteditable="true"]');
      return inputs.length===1&&!String(inputs[0].value??inputs[0].innerText).trim()&&
        !inputs[0].querySelector('img,video,audio,a,[data-slate-void="true"]')&&
        ![...box.querySelectorAll('input[type=file]')].some(n=>n.files?.length||n.value);
    });
    if(!empty)throw new Error('已有草稿或媒体内容，未切换回复目标。');
    stop(signal);
    await button.asElement().click({timeout:1500});
  } finally {await button.dispose();}
  let consecutive=0;
  const ready=await waitCommentState(async()=>{
    const editors=page.locator(EDITORS).filter({visible:true});
    const selected=await editors.count()===1?await findCommentSubmit(editors,target.videoId):null;
    const ok=selected?.root&&!selected.invalid&&!selected.ambiguous&&await selected.root.evaluate(replyComposerCheck,target);
    consecutive=ok?consecutive+1:0;
    return consecutive>=2;
  },check,signal,1500);
  if(!ready)throw new Error('无法确认回复输入框绑定的原评论编号，未填写或发成普通评论。');
}

export function patchPublicReplyBrowser(bytes) {
  let s=bytes.toString('utf8');
  assert.equal(createHash('sha256').update(s).digest('hex'),'9f866e90a87f26a826fc03adb65dde9325d534a92e09c206711c64d2c0bca3fb','Unexpected comment browser for public replies');
  const edit=(from,to)=>{
    assert.equal(s.split(from).length,2,'Unexpected public comment code: '+from.slice(0,70));
    s=s.replace(from,()=>to);
  };
  const helpers=[replyMetadata,composerBound].join('\n');
  const composerCode='function replyComposerCheck(scope,target){\n'+helpers+'\nreturn composerBound(scope,target);\n}';
  const reader='export function readCommentDom(input) {';
  edit(reader,'export function readCommentDom(input,action) {\n'+replyMetadata+'\n'+ownReplyButton+'\n  const replyMode=input?.replyMode===true;');
  edit("!['expectedVideoId', 'ownProfileId'].includes(key)","!['expectedVideoId', 'ownProfileId','replyMode'].includes(key)");
  edit('if (receipt && (row.matches(', 'if (receipt && !replyMode && (row.matches(');
  edit('(!detailed && parent)','(!detailed && !replyMode && parent)');
  edit('    const rawId = commentIdOf(row);',`    const meta=replyMode?replyMetadata(row):null;
    const domId=commentIdOf(row);
    const idMarker=row.hasAttribute('data-comment-id')||row.id.startsWith('comment_')||owned('[id^="tooltip_"]').length;
    const rawId=domId||(!idMarker&&meta?.id)||null;
    if(replyMode&&(meta.conflict||meta.id&&meta.id!==rawId||meta.video&&meta.video!==expectedVideoId))return {rows:[]};`);
  edit('    const authorProfile = authors.length === 1 ? profileId(authors[0]) : null;',`    const avatarId=authors.length===1?profileId(authors[0]):null;
    if(replyMode&&meta.author&&avatarId&&meta.author!==avatarId)return {rows:[]};
    const authorProfile=avatarId||meta?.author||null;`);
  edit('    const sent = /^(?:sent|published|success)$/.test(status)',`    if(replyMode&&receipt){
      const nested=parent?commentIdOf(parent)||replyMetadata(parent).id:null;
      if(parent&&!nested||nested&&meta.parent&&nested!==meta.parent)return {rows:[]};
      const isChild=Boolean(parent||meta.parent||meta.recipient||row.hasAttribute('data-parent-comment-id')||row.matches('[data-e2e="comment-reply-item"]'));
      const parentCommentId=meta.parent||nested||null;
      const self=mine&&(!meta.recipient||meta.recipient===parentCommentId)&&(!isChild||Boolean(parentCommentId));
      const sent=self&&!!rawId&&!pending&&!failed&&(!status||/^(?:sent|published|success)$/.test(status));
      const replyEligible=Boolean(!isChild&&!mine&&!selfMarker&&authorProfile&&authorProfile!=='self'&&authorProfile!==trustedOwnProfileId&&
        authors.length<=1&&(!authors.length||avatarId)&&text&&textNode&&visible(textNode)&&rawId&&/^[1-9]\\d{0,63}$/.test(rawId)&&!pending&&!failed&&videoBound);
      const button=replyEligible?ownReplyButton(row):null;
      const item={commentId:rawId,videoId:expectedVideoId,text,mine:self,sent,pending,failed,
        parentCommentId,isChild,replyEligible,canReply:!!button,...(replyEligible?{authorProfile}:{})};
      result.push(item);
      if(button&&typeof action==='function')action(item,button);
      continue;
    }
    const sent = /^(?:sent|published|success)$/.test(status)`);
  edit('    const key = JSON.stringify(ids);',`    const key = JSON.stringify(input.replyMode?snapshot.rows:ids);`);
  const dom=s.slice(s.indexOf('export function readCommentDom(')+7,s.indexOf('export async function readPublicCommentsFromPage'));
  assert(dom.startsWith('function readCommentDom('));
  const select=selectPublicReply.toString().replace('    let found;',()=>dom+'\n'+targetPresent+'\n    let found;');
  const pivot='async function stableCommentWindow(';
  edit(pivot,[composerCode,targetPresent,select,pivot].join('\n\n'));
  edit('mode, expectedDraft, nativeIcon = false','mode, expectedDraft, replyTarget, nativeIcon = false');
  edit('}, { token, mode, expectedVideoId, expectedDraft, ownProfileId:', '}, { token, mode, expectedVideoId, expectedDraft, replyTarget, ownProfileId:');
  const gate=s.split('\n').find(line=>line.includes('scope.querySelectorAll')&&line.includes('draftElement?.getAttribute'));
  edit(gate,`        if(input.replyTarget){
          if(!composerBound(scope,input.replyTarget)||[...scope.querySelectorAll('input[type="file"]')].some(file=>file.files?.length||file.value))return null;
        }else `+gate.trim());
  edit('      entry.readPoint = (heldPoint = null) => {',helpers+'\n      entry.readPoint = (heldPoint = null) => {');
  edit('async discussion(expectedVideoId, { signal } = {})', 'async discussion(expectedVideoId, { signal,replyEnabled=false } = {})');
  edit('      const snapshot = await page.evaluate(readCommentDom, { expectedVideoId, discussion: true });',`      if(replyEnabled===true){
        const self=await page.evaluate(readCommentSelfIdentity);
        const check=async()=>{
          await this.gate(signal);assertVideo(await page.evaluate(readPageState),expectedVideoId);
          const account=await page.evaluate(readCommentSelfIdentity);
          if(!account.ready||account.ownProfileId!==self.ownProfileId)throw new Error('登录状态变化，未选择回复目标。');
        };
        if(!self.ready)return {excerpts:[],targets:[]};
        await check();
        const panel=await page.evaluate(readCommentDom,{expectedVideoId,ownProfileId:self.ownProfileId,replyMode:true});
        if(!panel.receiptReady&&!await openFeedComments(page,expectedVideoId,check,signal)){
          const toggle=page.locator('[data-e2e="video-player-comment"],[data-e2e="video-comment-icon-container"]').filter({visible:true});
          if(await toggle.count()===1&&await toggle.evaluate(el=>!el.closest('[data-e2e="im-dialog"],[data-e2e="comment-item"],[data-e2e="comment-list"],[contenteditable]'))){
            await check();
            await toggle.click({timeout:1500});
          }
        }
        const input={expectedVideoId,ownProfileId:self.ownProfileId,replyMode:true};
        const snapshot=await stableCommentWindow(page,input,check,signal);
        await check();
        const top=snapshot.rows.filter(r=>!r.isChild&&!r.pending&&!r.failed);
        const excerpts=publicDiscussionExcerpts(top.map(r=>r.text));
        const targets=top.filter(r=>r.canReply&&publicDiscussionExcerpts([r.text]).length&&[...r.text].length<=200)
          .slice(0,12).map(({videoId,commentId,text,authorProfile})=>({videoId,commentId,text,authorProfile}));
        return {excerpts,targets};
      }
      const snapshot = await page.evaluate(readCommentDom, { expectedVideoId, discussion: true });`);
  edit('{ signal: parentSignal, authorize, autonomousRunId } = {}) {','{ signal: parentSignal, authorize, autonomousRunId, replyTarget } = {}) {');
  edit('    text = validateCommentText(text);',`    text = validateCommentText(text);
    if(replyTarget!==undefined&&replyTarget!==null) {
      const {videoId,commentId,text:originalText,authorProfile}=replyTarget;
      if(videoId!==expectedVideoId||typeof commentId!=='string'||!/^[1-9]\\d{0,63}$/.test(commentId)||
        typeof originalText!=='string'||!originalText.trim()||[...originalText].length>200||
        typeof authorProfile!=='string'||!/^[A-Za-z0-9_-]{5,300}$/.test(authorProfile)||authorProfile==='self')throw new TypeError('回复目标缺少有效的原评论证据。');
      replyTarget=Object.freeze({videoId,commentId,text:originalText,authorProfile});
    }
    const route=replyTarget?{parentCommentId:replyTarget.commentId}:{};`);
  edit("authorize({ phase, videoId: expectedVideoId })","authorize({ phase, videoId: expectedVideoId, ...route })");
  edit("startedAt: new Date().toISOString(), status: 'clicking'","startedAt: new Date().toISOString(), status: 'clicking', ...route");
  edit('const before = await stableCommentWindow(page, {expectedVideoId,ownProfileId}, checkPage, signal);',`const lookup={expectedVideoId,ownProfileId,...(replyTarget?{replyMode:true}:{})};
        const before = await stableCommentWindow(page, lookup, checkPage, signal);`);
  edit('        let receiptScope;',`        if(replyTarget){
          if(!targetPresent(before,replyTarget))throw new Error('原评论、作者或作品已变化，未回复。');
          await selectPublicReply(page,root,replyTarget,ownProfileId,checkPage,signal);
          const rebound=await findCommentSubmit(editor,expectedVideoId);
          if(rebound.invalid||rebound.ambiguous||!rebound.root||await editors.count()!==1)throw new Error('无法确认回复区域，未填写。');
          root=rebound.root;
          if(cleanDraft(await draft())||await hasFile()||await editor.locator('img,video,audio,a,[data-slate-void="true"]').count())throw new Error('回复区域已有草稿，已保留。');
        }
        let receiptScope;`);
  const checkLine=s.split('\n').find(line=>line.includes('等待期间评论输入、发布目标或草稿发生变化'));
  edit(checkLine,checkLine.replace("await root.locator('[data-e2e=\"comment-reply-target\"],.PPsJmqBy').filter({ visible: true }).count()",
    "(replyTarget?!await root.evaluate(replyComposerCheck,replyTarget):await root.locator('[data-e2e=\"comment-reply-target\"],.PPsJmqBy').filter({ visible: true }).count())")+
    "\n          if(replyTarget&&!targetPresent(await page.evaluate(readCommentDom,lookup),replyTarget))throw new Error('原评论已变化或不可见，未回复。');");
  edit("mode: 'editor', expectedDraft: '', scope: root","mode: 'editor', expectedDraft: '', replyTarget, scope: root");
  edit("mode: 'submit', expectedDraft: text, nativeIcon:", "mode: 'submit', expectedDraft: text, replyTarget, nativeIcon:");
  edit('const finalRead = await page.evaluate(readCommentDom, {expectedVideoId,ownProfileId});',`const finalRead = await page.evaluate(readCommentDom, lookup);
          if(replyTarget&&!targetPresent(finalRead,replyTarget))throw new Error('发布前原评论已变化，未回复。');`);
  edit('const current = await page.evaluate(readCommentDom, {expectedVideoId, ownProfileId});',`const current = await page.evaluate(readCommentDom, {expectedVideoId, ownProfileId,...(operation.parentCommentId?{replyMode:true}:{})});`);
  edit('    const draftEmpty = await scope.evaluate(emptyAfterDispatch, {expectedVideoId, editors:EDITORS});',`    const draftEmpty = await scope.evaluate(emptyAfterDispatch, {expectedVideoId, editors:EDITORS})&&
      (!operation.parentCommentId||await scope.evaluate(replyComposerCheck,null));`);
  edit('    if (candidates.length > 1 || new Set(ids).size !== ids.length) return null;',`    if (candidates.length > 1 || new Set(ids).size !== ids.length) return null;
    if(operation.parentCommentId&&candidates.some(r=>!r.isChild||r.parentCommentId!==operation.parentCommentId))return null;`);
  edit('operationId:operation.operationId,videoId:expectedVideoId,commentId};','operationId:operation.operationId,videoId:expectedVideoId,commentId,...route};');
  return s;
}
