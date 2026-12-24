import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from '../Dafeiyu-local/resources/api-runtime/playwright-runtime.mjs';
import {checkReceiptBaseline} from '../Dafeiyu-local/resources/api-runtime/receipt-baseline.mjs';
import {patchPublicReplyBrowser} from './public-reply-browser-patch.mjs';

const file=new URL('../Dafeiyu-local/resources/api-runtime/comment-browser.mjs',import.meta.url);
const installed=readFileSync(file,'utf8');
const source=installed.includes('function selectPublicReply(')?installed:patchPublicReplyBrowser(installed);
assert.throws(()=>patchPublicReplyBrowser(source));
const code=source.replaceAll("from './",()=>"from '"+new URL('.',file).href);
const {CommentBrowser}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const videoId='12345678',cid='7615000000000000001',other='7615000000000000002';
const target={videoId,commentId:cid,text:'这个桥在哪儿啊',authorProfile:'commenter_a'};
const payload={expectedVideoId:videoId,text:'桥头那块牌子写的是西湖'};
const fixture=`<!doctype html><meta charset="utf-8"><style>
video{width:300px;height:180px}
[data-e2e="feed-comment-icon"]{width:60px;height:32px}
#drawer{width:10px;overflow:hidden}#drawer.open{width:490px}
[data-e2e="comment-item"]{min-height:32px;background:#eee}
[data-e2e="comment-reply-item"]{margin-left:35px}
.comment-input-inner-container{position:relative;width:100%;min-height:44px;background:#ddd}
[contenteditable]{width:260px;min-height:34px}button{width:60px;height:28px}
[data-e2e="comment-post"]{position:absolute;right:1px;bottom:3px}
</style>
<nav class="tab-user_self"><a href="/user/demo_user">我的</a></nav>
<section data-e2e="feed-active-video" data-e2e-vid="12345678" class="video_12345678">
  <div data-e2e="player-container" class="video_12345678"><video></video></div>
  <div data-e2e="feed-comment-icon">评论</div>
</section>
<div id="drawer"><div data-e2e="comment-list"></div><div class="comment-input-inner-container"></div></div>
<script>
const list=document.querySelector('[data-e2e=comment-list]'),box=document.querySelector('.comment-input-inner-container');
const trigger=document.querySelector('[data-e2e=feed-comment-icon]');
const cid='${cid}',other='${other}';
Object.defineProperty(document.querySelector('video'),'readyState',{value:4});
window.counts={replies:[],submits:0};window.scenario='';
function addRow(id,user,content) {
  const row=document.createElement('div');
  row.dataset.e2e='comment-item'; row.id='comment_'+id;
  row.innerHTML='<span class="comment-item-avatar"><a href="/user/'+user+'">同名</a></span><span data-e2e="comment-content"></span><button data-e2e="comment-reply">回复</button>';
  row.children[1].textContent=content;
  row.lastElementChild.onclick=()=>{
    counts.replies.push(id);
    const marker=document.createElement('div');marker.textContent='回复 @同名';
    marker.className='PPsJmqBy';
    if(scenario==='react'||scenario==='conflict'){
      marker.__reactFiber$fixture={return:{memoizedProps:{replyComment:{cid:id,user:{secUid:user}}}}};
    }
    if(scenario==='getter'){
      const meta=Object.defineProperty({},'replyComment',{get(){counts.calledGetter=true;return {cid:id};}});
      marker.__reactFiber$fixture={memoizedProps:meta};
    }
    if(!['label','react'].includes(scenario))marker.dataset.commentId=['wrong','conflict'].includes(scenario)?other:id;
    box.prepend(marker);
    if(scenario==='draft-after')document.querySelector('[contenteditable]').innerText='选中后已有草稿';
  };
  list.append(row);return row;
}
const topRow=addRow(cid,'commenter_a','这个桥在哪儿啊');
const second=addRow(other,'commenter_b','这个桥在哪儿啊');
addRow('45','demo_user','我写的');
const unverified=addRow('46','unknown','没有用户链接');unverified.firstElementChild.remove();
const child=document.createElement('div');child.dataset.e2e='comment-reply-item';child.dataset.commentId='49';
child.innerHTML='<span data-e2e="comment-content">已经有一个回复</span><button>回复</button>';topRow.append(child);
function publish(text) {
  const row=document.createElement('div');
  row.dataset.e2e='comment-reply-item';row.dataset.commentId='55';row.dataset.isSelf='true';row.dataset.sendStatus='sent';
  row.innerHTML='<span data-e2e="comment-content"></span>';row.firstElementChild.textContent=text;
  if(scenario==='wrong-parent'){row.dataset.parentCommentId=other;list.append(row);}
  else if(scenario==='top-level'){row.dataset.e2e='comment-item';list.append(row);}
  else if(scenario==='react'){
    row.__reactFiber$fixture={memoizedProps:{commentInfo:{cid:'55',replyId:cid,user:{secUid:'demo_user'}}}};
    list.append(row);
  }
  else if(scenario==='old-id'){child.remove();row.dataset.commentId='49';topRow.append(row);}
  else if(scenario==='pending'){row.dataset.sendStatus='reviewing';topRow.append(row);}
  else topRow.append(row);
}
trigger.onclick=()=>{
  document.querySelector('#drawer').classList.add('open');
  box.innerHTML='<div contenteditable="true"></div><button data-e2e="comment-post" hidden>发布</button>';
  const ed=box.firstElementChild,send=box.lastElementChild;
  ed.oninput=()=>{
    send.hidden=!ed.innerText.trim();
    if(scenario==='switched')box.firstElementChild.dataset.commentId=other;
    if(scenario==='edited')topRow.children[1].innerText='后来改了原文';
  };
  send.onpointerdown=()=>{if(scenario==='pointer')box.firstElementChild.dataset.commentId=other};
  send.onclick=()=>{
    ++counts.submits;
    const text=ed.innerText;ed.innerText='';box.querySelector('.PPsJmqBy')?.remove();
    if(scenario==='delay')setTimeout(()=>publish(text),450);else publish(text);
  };
};
</script>`;
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',route=>route.request().isNavigationRequest()&&route.request().url()==='https://www.douyin.com/'?
    route.fulfill({contentType:'text/html; charset=utf-8',body:fixture}):route.abort());
  const run=async scenario=>{
    const page=await ctx.newPage(),dir=mkdtempSync(join(tmpdir(),'dfy-public-reply-'));
    const service=new CommentBrowser({controller:{withPage:f=>f(page)},videoLimits:{state:()=>({allowed:true})},stateDir:dir});
    try{
      await page.goto('https://www.douyin.com/');
      await page.evaluate(name=>{
        window.scenario=name;
        if(name==='react'){
          topRow.removeAttribute('id');topRow.querySelector('.comment-item-avatar').remove();
          topRow.__reactFiber$fixture={memoizedProps:{commentInfo:{cid,awemeId:'12345678',user:{secUid:'commenter_a'}}}};
        }
      },scenario);
      const {targets,excerpts}=await service.discussion(videoId,{replyEnabled:true});
      assert.deepEqual(targets,[target,{...target,commentId:other,authorProfile:'commenter_b'}],scenario);
      assert(excerpts.includes(target.text));assert(!excerpts.includes('已经有一个回复'));
      assert(Array.isArray(await service.discussion(videoId)));
      await page.evaluate(()=>{
        if(scenario==='draft')document.querySelector('[contenteditable]').innerText='我写到一半';
        if(scenario==='preselected')box.insertAdjacentHTML('afterbegin','<div class="PPsJmqBy" data-comment-id="'+other+'">回复 @同名</div>');
        if(scenario==='reordered')list.insertBefore(second,topRow);
        if(scenario==='author')topRow.querySelector('a').href='/user/commenter_b';
        if(scenario==='deleted')topRow.remove();
        if(scenario==='duplicate')topRow.append(topRow.querySelector('button').cloneNode(true));
      });
      const authorize=Object.assign(async ({parentCommentId})=>{assert.equal(parentCommentId,cid);return true;},{beginDispatch:async()=>()=>{}});
      const opts={authorize,replyTarget:targets[0]};
      const out=await service.post(payload,opts);
      const {replies,submits,calledGetter}=await page.evaluate(()=>counts);
      assert(!calledGetter,'DOM metadata getters must not be invoked');
      const sent=['reordered','react','delay'].includes(scenario);
      const uncertain=['wrong-parent','top-level','old-id','pending','pointer'].includes(scenario);
      assert.equal(out.confirmed,sent,scenario+' '+JSON.stringify(out));
      assert.equal(out.deliveryUncertain,uncertain,scenario+' '+JSON.stringify(out));
      assert.equal(submits,Number((sent||uncertain)&&scenario!=='pointer'),scenario);
      assert.deepEqual(replies,['draft','preselected','author','deleted','duplicate'].includes(scenario)?[]:[cid],scenario);
      if(sent||uncertain){
        const [receipt]=service.receipts().operations;
        assert.equal(receipt.parentCommentId,cid);
        assert.equal(receipt.status,sent?'confirmed':'uncertain');
        assert(checkReceiptBaseline(receipt,'public-comment').available);
        assert(receipt.baseline.knownIds.includes('49'));
        if(sent){assert.equal(out.parentCommentId,cid);assert.equal(out.commentId,'55');}
        assert.match((await service.post(payload,opts)).reason,/同一作品/);
        assert.equal(await page.evaluate(()=>counts.submits),submits);
      }else assert.equal(service.receipts().operations.length,0);
      const draft=await page.locator('[contenteditable]').innerText();
      if(scenario==='draft')assert.equal(draft,'我写到一半');
      if(scenario==='draft-after')assert.equal(draft,'选中后已有草稿');
      if(['label','wrong','conflict','getter','duplicate','author','deleted','preselected'].includes(scenario))assert.equal(draft,'');
      console.log(scenario,'OK');
    }finally{
      await page.close();
      const receipts=join(dir,'comment-browser-receipts.json');
      if(existsSync(receipts))unlinkSync(receipts);
      rmdirSync(dir);
    }
  };
  for(const batch of [['reordered','react','delay'],['draft','preselected','draft-after','author'],['label','wrong','conflict','getter','duplicate','deleted'],['switched','edited','pointer'],['wrong-parent','top-level','old-id','pending']]){
    for(const scenario of batch)await run(scenario);
  }
} finally {await browser.close();}
