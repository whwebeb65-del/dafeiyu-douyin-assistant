import assert from 'node:assert/strict';
import {receiptBrowser} from './quote-receipt-patch.mjs';
import {windowBrowser} from './quote-window-patch.mjs';

// Runs only inside the already bound chat page. Compare the actual rendered
// message object of the bubble, the reply control and the draft, even for two
// identical messages. Never invoke renderer handlers or change its state.
function checkReplySurface({id,server,mode}) {
  const own=(o,k)=>o && Object.getOwnPropertyDescriptor(o,k)?.value;
  const field=(o,k)=>own(o,k)??(o && own(Object.getPrototypeOf(o),k));
  const rows=document.querySelectorAll('[data-e2e="im-dialog"] [data-deepseek-message-id="'+id+'"]');
  if(rows.length!==1)return false;
  const row=rows[0], scope=row.closest('[class*="StackLayoutpagespageRoot"],[data-e2e="chat-page"]');
  const keys=Object.getOwnPropertyNames(row).filter(k=>k.startsWith('__reactProps$'));
  const children=keys.length===1&&own(own(row,keys[0]),'children');
  const model=own(own(Array.isArray(children)?own(children,'0'):children,'props'),'message');
  if(!scope||!model||field(model,'serverId')!==server)return false;
  const binds=element=>{
    const fibers=Object.getOwnPropertyNames(element).filter(k=>k.startsWith('__reactFiber$'));
    let f=fibers.length===1 && own(element,fibers[0]);
    for(let i=0;f&&i<5;i++,f=own(f,'return')){
      const message=own(own(f,'memoizedProps'),'message');
      if(message)return message===model;
    }
    return false;
  };
  const previews=scope.querySelectorAll('[data-e2e="msg-input"] .MsgInputReferenceref_box');
  const menus=scope.querySelectorAll('.MessageOperatePopBodywrapper');
  if(mode==='row')return !previews.length && !menus.length;
  if(mode==='menu')return !previews.length && menus.length===1 && binds(menus[0]);
  return previews.length===1 && binds(previews[0]);
}

function nativeReferenceId(model,dataField) {
  const raw=dataField(dataField(model,'referenceInfo'),'referenced_message_id');
  if(typeof raw==='string' && /^[1-9]\d{0,63}$/.test(raw))return raw;
  if(Number.isSafeInteger(raw)&&raw>0)return String(raw);
  const low=dataField(raw,'low'),high=dataField(raw,'high');
  if(![low,high].every(n=>Number.isInteger(n)&&n>=-2147483648&&n<=2147483647))return null;
  const big=(BigInt(high>>>0)<<32n)+BigInt(low>>>0);
  return big>0n?String(big):null;
}

// Preserve the original pending record's content digest. These UI details are
// verified separately with every read and never interpreted as instructions.
function describeReplyCard(node,parsed,own,readableText,ownNode) {
  const filtered=ownNode('.FilteredFilteredMessagefiltered'), work=own(parsed,'itemId');
  if(filtered && /无法查看/.test(filtered.innerText||'') && !/撤回/.test(filtered.innerText||'') &&
      typeof work==='string' && /^[1-9]\d{0,63}$/.test(work))
    return {unavailableWorkId:work,quoteDetail:'这张作品卡片当前显示无法查看。'};
  const card=ownNode('.MessageItemCommentSharecontainer');
  if(card) {
    const comment=ownNode('.MessageItemCommentSharecommentTextInner');
    const visible=comment&&card.contains(comment)&&comment.getClientRects().length&&getComputedStyle(comment).visibility==='visible';
    const body=visible?readableText(comment,true).trim().slice(0,900):'';
    if(body)return {quoteDetail:'对方分享的评论原文为「'+body+'」。这是被分享的内容。'};
    if(card.querySelector('.MessageItemCommentSharecommentCover'))
      return {quoteDetail:'对方分享了一条图片评论，当前只能看到图片评论卡片，未读到图中内容。'};
  }
  const bullet=ownNode('.BulletBulletVideocontainer');
  if(bullet) {
    const author=bullet.querySelector('.BulletBulletVideoauthorName');
    return {quoteDetail:'对方分享了一个视频卡片，未看到视频内容。'+(author?'卡片作者为「'+readableText(author).slice(0,60)+'」。':'')};
  }
  return {};
}

function sameQuotedSource(a,b) {
  return !!a && !!b && a.id===b.id && a.sender==='incoming' && b.sender==='incoming' &&
    a.identitySource==='dom-message-id' && b.identitySource===a.identitySource &&
    a.nativeServerMessageBound===true && b.nativeServerMessageBound===true &&
    !b.failed && !b.pending && !b.nonReplyableNotice && !['recalled','withdrawn','system'].includes(b.kind) &&
    !!a.nativeCreatedAt && a.nativeCreatedAt===b.nativeCreatedAt && a.quoteDetail===b.quoteDetail &&
    a.unavailableWorkId===b.unavailableWorkId && messageFingerprint(a)===messageFingerprint(b);
}

async function clickReplyPart(page,locator,button='left') {
  if(await locator.count()!==1)throw new Error('引用控件数量发生变化。');
  const pt=await locator.evaluate(e=>{
    const r=e.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
    if(!e.isConnected||!e.contains(document.elementFromPoint(x,y))||r.width<2||r.height<2)return null;
    return {x,y};
  });
  if(!pt)throw new Error('引用控件被遮挡。');
  await page.mouse.click(pt.x,pt.y,{button});
}

async function prepareNativeReply(page,guard,signal) {
  const row=page.locator('[data-deepseek-message-id="'+guard.id+'"]');
  const scope=page.locator('[data-e2e="im-dialog"] [class*="StackLayoutpagespageRoot"],[data-e2e="im-dialog"] [data-e2e="chat-page"]').filter({has:row});
  const menu=scope.locator('.MessageOperatePopBodywrapper');
  const reply=menu.locator('.MessageOperatePopBodybuttonItem').filter({has:page.locator('.MessageOperatePopBodydesc',{hasText:/^回复$/})});
  const bound=mode=>page.evaluate(checkReplySurface,{...guard,mode});
  if(!await bound('row'))throw new Error('引用原消息或草稿状态已变化。');
  // A conversation uses a virtualized, vertically flipped message list.
  // Scroll just the bound bubble into view and return to the newest message.
  const list=page.locator('[data-e2e="im-dialog"] [class*="messageMessageListlist"],[data-e2e="im-dialog"] [data-e2e="message-list"]');
  const anchor=await list.count()===1 ? await list.elementHandle() : null;
  const scroll=anchor && await anchor.evaluate(e=>e.scrollTop);
  try {
    await row.evaluate(e=>e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
    await page.waitForTimeout(220);
    for(let attempt=0;attempt<2;attempt++){
      stop(signal);
      if(!await bound('row'))throw new Error('无法确认引用原消息。');
      await clickReplyPart(page,row,'right');
      await menu.waitFor({state:'visible',timeout:850}).catch(()=>{});
      if(await menu.count())break;
    }
    if(!await bound('menu'))throw new Error('回复菜单未绑定指定消息。');
    await reply.waitFor({state:'visible',timeout:1400}).catch(()=>{});
    await page.waitForTimeout(250);stop(signal);
    if(await reply.count()!==1 || !await bound('menu'))throw new Error('指定消息没有唯一的回复选项。');
    await clickReplyPart(page,reply);
    await scope.locator('.MsgInputReferenceref_box').waitFor({state:'visible',timeout:1600});
    if(!await bound('preview'))throw new Error('引用预览未绑定指定消息。');
  }finally{
    if(await bound('menu').catch(()=>false))await page.keyboard.press('Escape').catch(()=>{});
    if(anchor){
      await anchor.evaluate((e,top)=>{if(e.isConnected)e.scrollTop=top;},scroll).catch(()=>{});
      await anchor.dispose().catch(()=>{});
      await page.waitForTimeout(220);
    }
  }
}

export function patchQuotedBrowser(source) {
  let s=source.toString('utf8');
  const edit=(from,to)=>{
    assert.equal(s.split(from).length,2,'Unexpected quote browser anchor '+from.slice(0,80));
    s=s.replace(from,()=>to);
  };
  const before=(from,text)=>edit(from,text+'\n'+from);
  const after=(from,text)=>edit(from,from+'\n'+text);
  before('export class ChatBrowser {',[checkReplySurface,sameQuotedSource,clickReplyPart,prepareNativeReply].map(f=>f.toString()).join('\n\n')+'\n');
  before('  const renderedMessage = element => {','  '+nativeReferenceId.toString()+'\n  '+describeReplyCard.toString());
  s=s.replaceAll('[class*="QuoteMessage"]\';','[class*="QuoteMessage"],.MessageBoxRefContainerrefTextContainer\';');
  after('      ...(nativeServerMessageBound && modelTimestamp ? { nativeServerMessageBound: true, nativeCreatedAt: modelTimestamp } : {}),',
`      ...(nativeServerMessageBound && direction==='outgoing' && nativeReferenceId(model,dataField) ? {nativeQuote:nativeReferenceId(model,dataField)} : {}),
      ...(nativeServerMessageBound && direction==='incoming' && identity.isGroup===false && !nonReplyableNotice && kind==='unknown' ? describeReplyCard(node,parsed,own,readableText,ownNode) : {}),`);
  edit('      const { member, clientId, ...rest } = row;',`      const { member, clientId, nativeQuote, ...rest } = row;
      if(nativeQuote)rest.quotedMessageId=this.identities.nativeIdentity(recipientId,{nativeId:nativeQuote});`);
  edit('sendMessage(recipientId, message, { allowed = false, expectedContact,','sendMessage(recipientId, message, { allowed = false, quoteTarget, expectedContact,');
  after('      const initialMessages = this.publicMessages(recipientId, before.messages);',`      const quoteIndex=quoteTarget ? initialMessages.findIndex(m=>m.id===quoteTarget.id) : -1;
      const quoteServer=before.messages[quoteIndex]?.nativeId;
      if(quoteTarget && (contact.isGroup!==false || !expectedContact || !authorize ||
        !/^msg:[a-f0-9]{64}$/.test(quoteTarget.id) || !/^[1-9]\\d{0,63}$/.test(quoteServer||'') ||
        !sameQuotedSource(quoteTarget,initialMessages[quoteIndex]) ||
        this.identities.nativeIdentity(recipientId,{nativeId:quoteServer})!==quoteTarget.id))
        return {confirmed:false,deliveryUncertain:false,failureCode:'CHAT_QUOTE_SOURCE_CHANGED'};
      const unavailable=!!quoteTarget?.unavailableWorkId;
      const guard=quoteTarget && !unavailable ? {id:quoteTarget.id,server:quoteServer} : null;
      if(unavailable)message='「无法查看的作品」\\n'+message;
      if([...message].length>1000)return {confirmed:false,deliveryUncertain:false,failureCode:'CHAT_QUOTE_TOO_LONG'};
      const keepQuote=messages=>!quoteTarget || sameQuotedSource(quoteTarget,messages.find(m=>m.id===quoteTarget.id));`);
  edit('guardDiagnostic = result.diagnostic; return result.matches;','guardDiagnostic = result.diagnostic; return result.matches && keepQuote(messages);');
  before("      let clicked = false, monitoring = false, monitor, polling, releaseDispatch, failureStage = 'fill', precheckFailureCode;",`      const preview=page.locator('[data-e2e="im-dialog"] [data-e2e="msg-input"] .MsgInputReferenceref_box');
      const draftBound=async()=>guard?await page.evaluate(checkReplySurface,{...guard,mode:'preview'}):await preview.count()===0;
      if(await preview.count())throw new Error('已有引用草稿，保留原内容。');
      let attemptedQuote=false, wrote=false;`);
  before('        await editor.fill(message);',`        failureStage='quote';
        if(guard){
          await this.markMessages(page,initialMessages);
          attemptedQuote=true;
          await prepareNativeReply(page,guard,signal);
        }
        if(!await draftBound() || readableDraft(await editor.innerText()) || await editor.locator('img,video,audio,[data-slate-void="true"]').count())
          throw new Error('发送前引用或草稿发生变化。');
        stop(signal);failureStage='fill';wrote=true;`);
  edit('if (!matches(ready) || readableDraft(await editor.innerText())', 'if (!matches(ready) || !await draftBound() || readableDraft(await editor.innerText())');
  edit('const installed = await sendMarker.evaluate((marker, { token, groupRequired, recipientId }) => {',
    'const installed = await sendMarker.evaluate((marker, { token, groupRequired, recipientId, guard }) => {\n          '+checkReplySurface.toString());
  edit('groupRequired: contact.isGroup === true && ready.groupPrototypeIdentity === true, recipientId });','groupRequired: contact.isGroup === true && ready.groupPrototypeIdentity === true, recipientId, guard });');
  before('            if (groupRequired && (entry.groupBlocked || safeGroupWitness() !== initialGroupWitness))',`            let exact=false;
            try {exact=guard?checkReplySurface({...guard,mode:'preview'}):!scope.querySelector('.MsgInputReferenceref_box');}catch{}
            if(!exact||entry.quoteBlocked){entry.quoteBlocked=true;event.preventDefault();event.stopImmediatePropagation();return;}`);
  edit('if (await editor.count() !== 1 || await send.count() !== 1 || readableDraft(await editor.innerText())','if (!await draftBound() || await editor.count() !== 1 || await send.count() !== 1 || readableDraft(await editor.innerText())');
  edit('if (!await inputDispatched()) { if (await page.evaluate(token => window.__deepseekChatInputs?.[token]?.groupBlocked',`if (!await inputDispatched()) { if(await page.evaluate(token=>window.__deepseekChatInputs?.[token]?.quoteBlocked===true,witnessId)){clicked=false;failureStage='quote';throw new Error('引用草稿变化，已拦截发送。');} if (await page.evaluate(token => window.__deepseekChatInputs?.[token]?.groupBlocked`);
  edit('if (sent && sent.serverConfirmed !== false && !sent.failed && !sent.pending) return { ...receipt, confirmed: true, messageId: sent.id, deliveryUncertain: false };',
    `if (sent && sent.serverConfirmed !== false && !sent.failed && !sent.pending &&
              (!guard || sent.quotedMessageId===guard.id) && (!unavailable || !sent.quotedMessageId))
            return { ...receipt, confirmed: true, messageId: sent.id, deliveryUncertain: false,
              ...(quoteTarget?{quotedMessageId:quoteTarget.id,quoteMode:guard?'native':'unavailable-card-label'}:{}) };`);
  edit('          if (readableDraft(await editor.innerText()) === readableDraft(message)) {\n            await editor.press', '          if (wrote && readableDraft(await editor.innerText()) === readableDraft(message)) {\n            await editor.press');
  before("        const failureCode = precheckFailureCode || { fill: 'CHAT_INPUT_FILL_FAILED',",`        if(!clicked && attemptedQuote && !readableDraft(await editor.innerText().catch(()=>'preserve')) && await draftBound().catch(()=>false)){
          await clickReplyPart(page,preview.locator('.MsgInputReferenceclose')).catch(()=>{});
        }`);
  edit("const failureCode = precheckFailureCode || { fill: 'CHAT_INPUT_FILL_FAILED',","const failureCode = precheckFailureCode || { quote:'CHAT_QUOTE_BINDING_FAILED', fill: 'CHAT_INPUT_FILL_FAILED',");
  return windowBrowser(receiptBrowser(s));
}
