import {chromium} from '../Dafeiyu-local/resources/api-runtime/playwright-runtime.mjs';
import {patchReceiptReader} from './receipt-patch.mjs';
import {patch} from './patch.mjs';
import {checkReceiptBaseline} from '../Dafeiyu-local/resources/api-runtime/receipt-baseline.mjs';
import assert from 'node:assert/strict';
import {mkdtempSync,unlinkSync,rmdirSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const local = new URL('../Dafeiyu-local/resources/api-runtime/comment-browser.mjs',import.meta.url);
const original = new URL('../.build/upstream/resources/api-runtime/comment-browser.mjs',import.meta.url);
import {patchPublicReplyBrowser} from './public-reply-browser-patch.mjs';
const candidate = patchPublicReplyBrowser(patchReceiptReader(patch(readFileSync(original))));
const preview = process.argv.includes('--candidate');
if (!preview) assert(readFileSync(local).equals(Buffer.from(candidate)),'Installed reader must match patch');
const source = candidate.replaceAll("from './",()=> "from '"+new URL('.',local).href);
const {CommentBrowser,readCommentDom} = await import(preview?'data:text/javascript;base64,'+Buffer.from(source).toString('base64'):local);

// Fresh non-persistent context, offline with every navigation intercepted locally.
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const ctx = await browser.newContext({offline:true,serviceWorkers:'block'});
  const page = await ctx.newPage();
  const fixture = `<!doctype html><meta charset=utf-8><style>
    video{width:320px;height:210px} [data-e2e=feed-comment-icon]{width:60px;height:36px;background:silver}
    #drawer{overflow:hidden;width:10px} #drawer.open{width:380px}
    .comment-input-inner-container{position:relative;width:100%;min-height:44px;background:lightgray}
    [contenteditable]{min-height:32px;width:238px}
    button{position:absolute;right:0;top:0;height:32px;width:80px}
    </style>
    <nav class="tab-user_self"><a href="/user/demo_user">我的</a></nav>
    <section data-e2e="feed-active-video" data-e2e-vid="12345678" class="video_12345678">
      <div data-e2e="player-container" class="video_12345678"><video></video></div><div data-e2e="feed-comment-icon">评论</div>
    </section>
    <div id="drawer"><div data-e2e="comment-list"></div><div class="comment-input-inner-container"></div></div>
    <script>
    const trigger = document.querySelector('[data-e2e=feed-comment-icon]');
    const box = document.querySelector('.comment-input-inner-container');
    const list = document.querySelector('[data-e2e=comment-list]');
    const drawerEl = document.querySelector('#drawer');
    Object.defineProperty(document.querySelector('video'),'readyState',{value:4});
    window.starts=0; window.submits=0;
    function renderRow(text,id='7654321') {
      list.innerHTML='<div data-e2e="comment-item" data-is-self="true" data-send-status="sent"><span data-e2e="comment-content"></span></div>';
      list.firstElementChild.dataset.commentId=id;
      list.firstElementChild.firstElementChild.textContent=text;
    }
    trigger.onclick=()=>{
      ++window.starts;
      drawerEl.classList.toggle('open');
      if(!drawerEl.classList.contains('open'))return;
      box.innerHTML='<span class="RXtfhfhu">留下你的精彩评论吧</span>';
      box.onclick=()=>{
        box.onclick=null;
        box.innerHTML='<div contenteditable="true"></div><button data-e2e="comment-post" hidden>发布</button>';
        const ed=box.firstElementChild, send=box.lastElementChild;
        ed.oninput=()=>{
          send.hidden=!ed.innerText.trim();
          if(window.scenario==='old-id') renderRow('点击以前才出现的旧评论');
          if(window.scenario==='late-duplicate') renderRow('这个转场好自然');
        };
        send.onclick=()=>{
          ++window.submits;
          const text=ed.innerText, s=window.scenario;
          ed.textContent='';
          if(s==='delayed'){setTimeout(()=>renderRow(text),2450);return;}
          renderRow(text);
          const row=list.firstElementChild;
          if(s==='collapsed')box.innerHTML='<span class="RXtfhfhu">留下你的精彩评论吧</span>';
          if(s==='retained')ed.textContent='我的下一条草稿';
          if(s==='review')row.dataset.sendStatus='reviewing';
          if(s==='failed')row.dataset.sendStatus='failed';
          if(s==='other')row.dataset.isSelf='false';
          if(s==='conflicting-authors')row.insertAdjacentHTML('beforeend','<div class="comment-item-avatar"><a href="/user/demo_user">甲</a><a href="/user/other_user">乙</a></div>');
          if(s==='identity')document.querySelector('nav a').href='/user/other_account';
          if(s==='changed-video')trigger.parentElement.dataset.e2eVid='567890';
          if(s==='competing'){
            const extra=row.cloneNode(true); extra.dataset.commentId='8765432';list.append(extra);
          }
          if(s==='nested')row.dataset.parentCommentId='123';
          if(s==='cancel-readback')window.cancelReadback();
        };
      };
    };
    </script>`;
  await ctx.route('**/*',route=>route.request().isNavigationRequest()&&route.request().url()==='https://www.douyin.com/' ?
    route.fulfill({contentType:'text/html; charset=utf-8',body:fixture}) : route.abort());
  let abort;
  await page.exposeFunction('cancelReadback',()=>abort.abort());
  const confirmed=['closed','open','sliver','delayed','collapsed'];
  const uncertain=['competing','identity','changed-video','cancel-readback','old-id','other','conflicting-authors','retained','review','failed','nested'];
  const stopped=['wrong_id','duplicate','draft','switched','private','cancelled','large','playing','unbound','wrong-panel','loading','no-list','late-duplicate','existing'];
  for(const scenario of [...confirmed,...stopped,...uncertain]){
    await page.goto('https://www.douyin.com/');
    const temp=mkdtempSync(join(tmpdir(),'dafeiyu-comment-test-'));
    try{
      const controller={withPage:async fn=>fn(page)};
      abort=new AbortController();
      const service = new CommentBrowser({stateDir:temp,controller,videoLimits:{state:()=>({allowed:true})}});
      const authorize=Object.assign(async ()=>true,{beginDispatch:async()=>()=>{}});
      const payload={expectedVideoId:'12345678',text:'这个转场好自然'};
      await page.evaluate(s=>{
        window.scenario=s;
        const tr=document.querySelector('[data-e2e=feed-comment-icon]'), feed=tr.parentElement;
        if(['sliver','large','playing','unbound'].includes(s)){
          const card=document.createElement('section');
          card.dataset.e2e='feed-video';
          if(s!=='unbound')card.dataset.e2eVid='87654321';
          card.innerHTML='<div data-e2e="player-container" class="video_87654321"><video></video></div>';
          card.style='position:fixed;left:420px;top:'+(s==='large'?-80:-202)+'px';
          if(s==='playing')Object.defineProperty(card.querySelector('video'),'paused',{value:false});
          document.body.append(card);
          window.renderRow('之前的评论','112233');
        }
        if(s==='wrong-panel')document.querySelector('[data-e2e=comment-list]').dataset.videoId='9987';
        if(s==='loading')document.querySelector('[data-e2e=comment-list]').setAttribute('aria-busy','true');
        if(s==='no-list')document.querySelector('[data-e2e=comment-list]').remove();
        if(s==='existing')window.renderRow('这个转场好自然','112233');
        if(s==='open'||s==='draft') tr.click();
        if(s==='draft'){document.querySelector('.comment-input-inner-container').click();document.querySelector('[contenteditable]').innerText='保留原草稿'}
        if(s==='duplicate')feed.append(tr.cloneNode(true));
        if(s==='wrong_id')feed.dataset.e2eVid='88888';
        if(s==='switched')tr.addEventListener('click',()=>feed.dataset.e2eVid='98765');
        if(s==='private'){const im=document.createElement('div');im.dataset.e2e='im-dialog';im.innerText='IM';document.body.append(im)}
      },scenario);
      if(scenario==='cancelled')authorize.beginDispatch=async()=>null;
      const ok=confirmed.includes(scenario), unknown=uncertain.includes(scenario);
      const result=await service.post(payload,{authorize,signal:abort.signal});
      const clicks=await page.evaluate(()=>({starts:window.starts,submits:window.submits}));
      if(ok&&!result.confirmed)console.log(await page.evaluate(readCommentDom,{expectedVideoId:payload.expectedVideoId,ownProfileId:'demo_user'}),await page.locator('[data-e2e=comment-list]').innerText(),await page.locator('[contenteditable]').innerText(),clicks);
      assert.equal(result.confirmed,ok,scenario+' '+JSON.stringify(result));
      assert.equal(result.deliveryUncertain,unknown,scenario+' '+JSON.stringify(result));
      assert.equal(clicks.submits,Number(ok||unknown),scenario);
      if(ok||unknown) {
        assert.equal(clicks.starts,1);
        const records=service.receipts().operations;
        assert.equal(records.length,1);
        assert.equal(records[0].status,ok?'confirmed':'uncertain');
        assert(checkReceiptBaseline(records[0],'public-comment').available);
        if(scenario==='sliver')assert.deepEqual(records[0].baseline.knownIds,['112233']);
        if(scenario==='old-id')assert.deepEqual(records[0].baseline.knownIds,['7654321']);
        assert.match((await service.post(payload,{authorize})).reason,/同一作品/);
        assert.equal(await page.evaluate(()=>window.submits),1);
      }
      if(['large','playing','unbound','wrong-panel','existing','loading','no-list'].includes(scenario))assert.equal(await page.locator('[contenteditable]').innerText(),'');
      if(scenario==='retained')assert.equal(await page.locator('[contenteditable]').innerText(),'我的下一条草稿');
      if(scenario==='late-duplicate')assert.equal(await page.locator('[contenteditable]').innerText(),payload.text);
      if(scenario==='draft')assert.equal(await page.locator('[contenteditable]').innerText(),'保留原草稿');
      if(['wrong_id','duplicate','private'].includes(scenario))assert.equal(clicks.starts,0);
      console.log(scenario,'OK',clicks);
    } finally {
      const receipts=join(temp,'comment-browser-receipts.json');
      if(existsSync(receipts))unlinkSync(receipts);
      rmdirSync(temp);
    }
  }
} finally { await browser.close(); }
