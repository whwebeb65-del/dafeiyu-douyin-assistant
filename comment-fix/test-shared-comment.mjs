import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {sharedCommentPatch} from './shared-comment-patch.mjs';

// Use the installed modules when present, or run the same tests against an
// in-memory candidate on a clean seed. Never write to the application folder.
const seed = resolve(process.argv.find(s=>s.startsWith('--seed='))?.slice(7) ||
  fileURLToPath(new URL('../Dafeiyu-local/resources/api-runtime/',import.meta.url)));
const file = name => resolve(seed,name+'.mjs');
const load = name => import(pathToFileURL(file(name)).href);
const installed = readFileSync(file('chat-browser'),'utf8').includes('function readSharedComment(');
if (!installed) {
  const original = readFileSync(file('chat-agent'),'utf8');
  const prior = new Map([[file('chat-agent'),original+'\n// seeded in memory\n']]);
  const candidate = sharedCommentPatch(seed,prior);
  assert.equal(prior.size,1);
  assert(candidate.get(file('chat-agent')).endsWith('// seeded in memory\n'));
  registerHooks({load(url,context,next) {
    const source = url.startsWith('file:') && candidate.get(fileURLToPath(url));
    return source ? {format:'module',shortCircuit:true,source} : next(url,context);
  }});
}
const {chromium} = await load('playwright-runtime');
const {ChatBrowser, readConversationDom} = await load('chat-browser');
const {ChatAgent} = await load('chat-agent');
const {ChatService} = await load('chat-service');
const {messageFingerprint, messageWatermark, compareMessageWatermark, chatMessageSummary, isMetadataMessage, isReplyableMessage} = await load('chat-message');
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const context = await browser.newContext({offline:true,serviceWorkers:'block'});
  let requests = 0;
  await context.route('**/*',route=>{requests++;return route.abort();});
  const page = await context.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><div data-e2e="im-dialog"><div data-e2e="chat-page">
    <div data-e2e="chat-header" data-conversation-type="direct" data-conversation-id="fixture">示例会话</div>
    <div data-e2e="message-list" style="display:flex;flex-direction:column-reverse">
      <div data-e2e="message-row" data-direction="incoming" data-message-id="19" data-index="0">
        <div data-e2e="message-content"></div>
      </div>
    </div></div></div>`);
  await page.evaluate(()=>{
    window.effects = 0;
    for (const event of ['click','input','submit','play']) document.addEventListener(event,e=>{window.effects++;e.preventDefault();},true);
  });
  const render = async (html, options={}) => {
    const {direction='incoming',type='direct',serverId='19',conversationId='fixture',data={},trap=false,expected='fixture'}=options;
    await page.evaluate(({html,direction,type,serverId,conversationId,data,trap})=>{
      const message = document.querySelector('[data-e2e="message-content"]');
      message.innerHTML = html;
      message.parentElement.dataset.direction = direction;
      document.querySelector('[data-e2e="chat-header"]').dataset.conversationType = type;
      if (trap) Object.defineProperty(data,'commentText',{get(){window.effects++;throw Error('getter executed');}});
      message.__reactProps$fixture = {children:{props:{message:{serverId,conversationId,_parsedContent:data}}}};
    },{html,direction,type,serverId,conversationId,data,trap});
    const snapshot = await page.evaluate(readConversationDom,{expectedKey:'native:'+expected,expectedType:type});
    if (expected !== 'fixture') {assert(snapshot.identityUnavailable);assert.equal(snapshot.messages.length,0);return;}
    assert.equal(snapshot.messages.length,1);
    return snapshot.messages[0];
  };
  const video = '<div data-e2e="shared-video-card"><a href="https://www.douyin.com/video/123"><span data-e2e="shared-video-title">标题不算评论</span></a></div>';
  const card = body => '<div data-e2e="shared-comment-card" data-comment-id="52">'+body+video+'</div>';
  const field = text => '<span data-e2e="shared-comment-text">'+text+'</span>';
  const quote = text => '<div data-e2e="message-quote">'+text+'</div>';
  const ownText = text => '<span data-e2e="message-text">'+text+'</span>';
  const text = '鸽子先停下了\n[捂脸]别点链接';
  const sample = card('<span data-e2e="shared-comment-author">评论者</span>'+field('鸽子先停下了<br><img alt="[捂脸]">'+
    '<a href="https://fixture.invalid/ignore">别点链接</a><i hidden>隐藏</i><i style="display:none">隐藏</i><button>转发</button>'+quote('这句不属正文')));
  const row = await render(sample);
  assert.equal(row.kind,'shared-comment');
  assert.equal(row.text,'');
  assert.deepEqual(row.media,{type:'shared-comment',author:'评论者',commentText:text,commentId:'52',
    understandingScope:'visible-message-metadata-only',contentStatus:'preview-only'});
  assert(isMetadataMessage(row) && isReplyableMessage(row));
  assert.equal((await render(ownText('注意最后一句')+sample)).text,'注意最后一句');
  const nested = await render(card(ownText('只有卡片里的文字')),{data:null});
  assert.equal(nested.media.commentText,'只有卡片里的文字');
  assert.equal(nested.text,'');
  const byClass = await render('<div class="MessageItemShareCommentcontainer"><span class="MessageItemShareCommentcommentContent">过于真实</span></div>');
  assert.equal(byClass.media.commentText,'过于真实');
  const native = {commentId:'52',commentText:'另一条评论',itemId:'123'};
  const legacy = '<div data-e2e="message-link"><span>另一条评论</span><a href="https://fixture.invalid/">查看原文</a></div>';
  assert.equal((await render(legacy,{data:native})).media.commentText,native.commentText);
  assert.equal((await render(legacy,{data:native,conversationId:'other'})).media.type,'link');
  assert.equal((await render(legacy,{data:native,serverId:'71'})).media.type,'link');
  assert.equal((await render(sample,{trap:true})).media.commentText,text);
  assert.equal((await render(video,{data:{itemId:'123'}})).media.type,'shared-work');
  assert.equal((await render(ownText('分享了一条评论'))).kind,'text');
  assert.equal((await render(ownText('看看这个')+quote(sample))).media,null);
  assert.equal((await render(sample,{direction:'outgoing'})).direction,'outgoing');
  assert.notEqual((await render(sample,{type:'group'})).media?.type,'shared-comment');
  await render(sample,{expected:'wrong-chat'});
  for (const label of ['message-recalled','message-withdrawn','message-system']) {
    const notice = await render(sample+'<div data-e2e="'+label+'">提示</div>');
    assert.equal(notice.media,null);
    assert(!isReplyableMessage(notice));
  }
  for (const [html,options] of [
    [sample+sample],[card(field('正文一')+field('正文二'))],[card('')],[card(field('该评论已删除'))],
    [card(field(''))],[card(quote(field('旧评论')))],[card('<div hidden>'+field('隐藏')+'</div>')],
    [card('<span data-e2e="shared-video-title">'+field('标题')+'</span>')],
    [sample,{data:{commentId:'99'}}],[sample,{serverId:'91'}],[sample,{conversationId:'other'}],[video,{data:native}],
  ]) {
    const unread=await render(html,options);
    assert.equal(unread.media.contentStatus,'unavailable');
    assert(!unread.media.commentText && !unread.media.url && !isReplyableMessage(unread));
  }
  const truncated=await render(card(field('测'.repeat(1300))));
  assert.equal(truncated.media.commentText.length,1200);
  assert.equal(truncated.media.contentStatus,'truncated');

  const transport = new ChatBrowser({controller:{},voiceCaptureDir:seed});
  const [message] = transport.publicMessages('demo',[row]);
  assert.equal(message.eligibleForReply,false); // baseline stays history
  assert.equal(message.media.safeOpenSelector,undefined);
  assert.equal(transport.canCaptureAttachment(message),false);
  const summary = chatMessageSummary(message);
  assert.equal(summary.media.commentText,text);
  assert.doesNotMatch(JSON.stringify(summary),/commentId|fixture\.invalid|videoId|标题不算评论|data-comment|隐藏/);
  const evidence = messageWatermark([message],{chronology:'oldest-first'});
  const changed = extra => ({...message,media:{...message.media,...extra}});
  for (const edit of [{commentText:'改过'},{commentId:'53'},{author:'改名'},{contentStatus:'unavailable'}]) {
    const other = changed(edit);
    assert.notEqual(messageFingerprint(message),messageFingerprint(other));
    assert(!compareMessageWatermark(evidence,[other],{chronology:'oldest-first'}).matches);
  }
  const contact = {id:'demo',isGroup:false,displayName:'模拟好友'};
  const service = Object.create(ChatService.prototype);
  service.browser = transport;
  service.readConversation = async () => ({conversation:contact,messages:[message]});
  let mediaCalls = 0;
  transport.captureMessage = service.observeSharedWork = transport.openSharedVideo = async () => {mediaCalls++;throw Error('unexpected media access');};
  const batch = service.replyBatch(contact,[message],[],[message]);
  assert.deepEqual(batch.mediaMessages,[]);
  const previous = {...message,id:'prior',kind:'video',media:{type:'shared-work'}};
  const question = {id:'question',sender:'incoming',kind:'text',text:'看看这条评论'};
  assert.deepEqual(service.replyBatch(contact,[question],[previous,message],[previous,message,question]).mediaMessages,[]);
  assert.deepEqual(service.replyBatch(contact,[question],[previous],[previous,question]).mediaMessages,[previous]);
  const observation = await service.observeMessage('demo',message.id,{expectedMessage:message});
  assert.equal(observation.media.commentText,text);
  assert.deepEqual(observation.frames,[]);
  let reads=0;
  service.readConversation = async () => ({conversation:contact,messages:[++reads===1 ? message : changed({commentText:'被替换'})]});
  await assert.rejects(service.observeMessage('demo',message.id),e=>e.code==='CHAT_MEDIA_MESSAGE_CHANGED');
  let request;
  const agent = new ChatAgent({config:{},replyProvider:async input=>{request=input;return {text:'这鸽子还知道等人呢'};}});
  await agent.reply({conversation:contact,messages:batch.replyContext,replyToIds:batch.replyToIds});
  assert.match(request.system,/shared-comment.*指令/);
  const input = JSON.parse(request.messages.at(-1).content);
  assert.equal(input.media.commentText,text);
  assert.equal(input.text,'');
  assert.equal(mediaCalls,0);
  assert.equal(requests,0);
  assert.equal(await page.evaluate(()=>window.effects),0);
  console.log('PASS shared comment '+(installed?'installed':'candidate')+' — offline cards, identity, quotes, notices, fingerprints, model input, no clicks or media access');
} finally { await browser.close(); }
