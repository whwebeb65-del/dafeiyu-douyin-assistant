import {chromium} from '../Dafeiyu-local/resources/api-runtime/playwright-runtime.mjs';
import {patchPublicReplyUi} from './public-reply-ui-patch.mjs';
import {patchReviewCard} from './receipt-patch.mjs';
import {patchSettingsUI} from './campus-api-patch.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const root = new URL('../Dafeiyu-local/resources/api-runtime/public/',import.meta.url);
const original = readFileSync(new URL('../.build/upstream/resources/api-runtime/public/app.js',import.meta.url));
const script = patchPublicReplyUi(patchSettingsUI(patchReviewCard(original)));
if (!process.argv.includes('--candidate')) assert(readFileSync(new URL('app.js',root)).equals(Buffer.from(script)),'Installed settings UI must match both patches');
const end = '.render((0,v.jsx)(uL,{}));';
assert.equal(script.split(end).length,2);
// Mount the packaged settings panel with fake state. No real local server or account.
const view = script.replace(end,'.render((0,v.jsx)(Vf,window.fixture));');
const op = {operationId:'operation1',videoId:'1234567890123456789',startedAt:'2026-12-15T16:04:02.809Z',status:'uncertain'};
const text = '模拟评论 <img src=x> & 第二行';
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const ctx = await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:360,height:900}});
  const page = await ctx.newPage();
  const errors = [], network = [];
  page.setDefaultTimeout(4500);
  page.on('pageerror',error=>errors.push(error.message));
  await ctx.route('**/*',request=>{
    const url = new URL(request.request().url());
    if (url.origin === 'https://offline.invalid' && request.request().method()==='GET') {
      if (url.pathname === '/') return request.fulfill({contentType:'text/html; charset=utf-8',body:readFileSync(new URL('index.html',root))});
      if (url.pathname === '/app.js') return request.fulfill({contentType:'text/javascript; charset=utf-8',body:view});
      if (url.pathname === '/app.css') return request.fulfill({contentType:'text/css',body:readFileSync(new URL('app.css',root))});
      if (url.pathname.startsWith('/assets/')) return request.abort();
    }
    network.push(url.pathname);
    return request.abort();
  });
  await ctx.addInitScript(({op,text})=>{
    const params = new URLSearchParams(location.search);
    if (params.has('parent')||params.has('mismatch')) op.parentCommentId='20913001';
    const record = {...op,text};
    if (params.has('mismatch')) record.parentCommentId='20913002';
    if (params.has('wrong')) record.operationId='operation2';
    if (params.has('changed')) record.videoId='5132';
    if (params.has('bad')) op.videoId='123?another=1';
    const recent = params.has('ambiguous') ? [record,record] : [record];
    window.calls = [];
    window.fixture = {
      state:{protocol:'autonomous-comments-v1',policy:{enabled:true,dailyLimit:10,perSessionLimit:1},
        daily:{attempts:1},paused:true,needsReview:[op],recent,busy:params.has('busy')},
      connected:true,busy:new Set(),api:async(path,body)=>window.calls.push({path,body}),run:(id,run)=>run()
    };
  },{op,text});
  for(const q of ['ok','wrong','changed','ambiguous','bad','busy','not-sent','parent','mismatch']){
    await page.goto('https://offline.invalid/?'+q);
    assert.deepEqual(errors,[]);
    const card = page.locator('.paused-contact');
    await card.waitFor();
    const content = await card.innerText();
    assert.equal(content.includes(text),['ok','busy','not-sent','parent'].includes(q));
    assert(content.includes('00:04:02') && content.includes('北京时间') && content.includes('暂时看不到'));
    if(q==='parent'||q==='mismatch')assert(content.includes('回复的原评论编号 20913001'));
    assert.equal(await card.locator('img').count(),0);
    const link = card.getByLabel('原作品链接',{exact:true});
    if (q==='bad') assert.equal(await link.count(),0);
    else {
      await link.click();
      const expected='https://www.douyin.com/video/'+op.videoId;
      assert.equal(await link.inputValue(),expected);
      assert(await link.evaluate(el=>el.readOnly && el.selectionStart===0 && el.selectionEnd===el.value.length));
    }
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
    const buttons = card.locator('button');
    assert.equal(await buttons.count(),2);
    for (const button of await buttons.all()) assert.equal(await button.isDisabled(),q==='busy');
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if (q==='ok'||q==='not-sent') {
      await buttons.nth(q==='ok'?0:1).click();
      assert.deepEqual(await page.evaluate(()=>window.calls),[{path:'/api/comments/resolve',
        body:{operationId:op.operationId,outcome:q==='ok'?'confirmed':'not-sent'}}]);
    }
    console.log('Offline review panel:',q,'OK');
  }
  assert.deepEqual(errors,[]);
  await page.goto('https://offline.invalid/?settings');
  const replies = page.getByRole('switch',{name:'允许回复他人的一级评论',exact:true});
  assert.equal(await replies.getAttribute('aria-checked'),'false');
  assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  for(const replyEnabled of [true,false]) {
    await replies.click();
    await page.waitForFunction(()=>window.calls.length===1);
    assert.deepEqual(await page.evaluate(()=>window.calls.splice(0)),[{path:'/api/comments/configure',
      body:{enabled:true,replyEnabled,dailyLimit:10,perSessionLimit:1}}]);
    assert.equal(await replies.getAttribute('aria-checked'),String(replyEnabled));
  }
  await page.getByRole('switch',{name:'允许自主发布评论',exact:true}).click();
  await page.waitForFunction(()=>window.calls.length===1);
  assert.equal(await replies.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.calls[0].body),{enabled:false,replyEnabled:false,dailyLimit:10,perSessionLimit:1});
  assert.deepEqual(errors,[]);
  assert.deepEqual(network,[]);
  console.log('Offline reply opt-in, limits and revocation OK');
} finally {await browser.close();}
