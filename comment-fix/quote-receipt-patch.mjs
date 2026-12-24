import assert from 'node:assert/strict';

// Protobuf Long has a zero default on the prototype. Accept that exact
// default only, never a getter or a second conflicting message number.
function referencedId(info,dataField){
  if(!info || typeof info!=='object')return;
  const key='referenced_message_id';
  const actual=Object.getOwnPropertyDescriptor(info,key);
  const proto=Object.getPrototypeOf(info);
  const fallback=proto&&Object.getOwnPropertyDescriptor(proto,key);
  if(!actual || !Object.hasOwn(actual,'value'))return;
  if(fallback && fallback.value!==actual.value &&
     !(dataField(fallback.value,'low')===0 && dataField(fallback.value,'high')===0))return;
  return actual.value;
}

// An interrupted send may have succeeded. Only reconcile a recent, unique,
// physically present server reply to the original, never send from this path.
async function reconcileNativeQuote(contact,mark,snapshot,messages,signal){
  const q=mark?.autoBacklog;
  if(!q?.quotedReply || q.receipt || !Array.isArray(q.targets) || q.targets.length!==1 ||
     !q.archiveIds?.length || contact.isGroup!==false || !hasStableConversationIdentity(contact) ||
     !matchesAuthorizedContact(contact,snapshot?.contact) || snapshot.conversation?.id!==contact.id ||
     !matchesAuthorizedContact(q.authorizationContact,contact) || !matchesAuthorizedContact(contact,q.authorizationContact) ||
     snapshot.dayEvidence?.latestEndVerified!==true || snapshot.dayEvidence?.chronology!=='oldest-first' ||
     !q.watermark?.content?.length || typeof q.text!=='string' || !q.text) return false;
  const target=q.targets[0],rows=q.archiveIds.map(id=>mark.unanswered.find(r=>r.archiveId===id));
  if(!rows.every(r=>r?.quotedBatch && isOpenBacklogRecord(r) && r.quotedTargetId===target.id &&
      ['uncertain','reserved'].includes(r.autoAttempt?.state) && r.autoAttempt.queueKey===q.key &&
      r.autoAttempt.text===q.text && matchesAuthorizedContact(r.recoveryEvidence?.contact,contact) &&
      r.recoveryEvidence.qualifiedIncoming?.length===1 && validBacklogQualification(r,r.recoveryEvidence.qualifiedIncoming[0]) &&
      r.recoveryEvidence.qualifiedIncoming[0].message.id===target.id &&
      r.recoveryEvidence.qualifiedIncoming[0].fingerprint===target.fingerprint))return false;
  const source=messages.find(m=>m.id===target.id),after=messages.findIndex(m=>m.id===q.watermark.content.at(-1).id);
  if(!source || !source.nativeServerMessageBound || source.sender!=='incoming' || source.unavailableWorkId ||
    source.failed || source.pending || source.nonReplyableNotice || messageFingerprint(source)!==target.fingerprint ||
    after<messages.indexOf(source) || !compareMessageWatermark(q.watermark,messages.slice(0,after+1),snapshot).matches)return false;
  const newer=messages.slice(after+1).filter(m=>m.sender==='outgoing');
  const receipt=newer[0];
  if(newer.length!==1 || !receipt?.nativeServerMessageBound || receipt.identitySource!=='dom-message-id' ||
     receipt.serverConfirmed!==true || receipt.pending || receipt.failed || receipt.quotedMessageId!==source.id ||
     receipt.text!==q.text || q.watermark.content.some(m=>m.id===receipt.id) ||
     !rows.every(r=>Math.abs(Date.parse(receipt.nativeCreatedAt)-Date.parse(r.autoAttempt.at))<=30000))return false;
  const onDisk=load(this.watermarkFile,null)?.contacts?.[contact.id]?.autoBacklog;
  if(onDisk?.key!==q.key || onDisk?.receipt)return false;
  await this.outbound.run({recipientId:contact.id,purpose:'reply',signal},async()=>{
    if(this.runId)this.assertOwned();
    return {confirmed:true,messageId:receipt.id,deliveryUncertain:false};
  });
  q.receipt={confirmed:true,messageId:receipt.id,key:q.key,at:receipt.nativeCreatedAt,archiveIds:q.archiveIds,targets:q.targets};
  if(!this.restoreBacklogReceipt(contact,mark)){delete q.receipt;return false;}
  q.state='complete';q.nextRetryAt=null;q.retryCount=0;delete q.reason;
  if(!mark.seen.includes(receipt.id))mark.seen.push(receipt.id);
  this.persist();
  this.log('reply.quoted_reconciled',{recipientId:contact.id,messageIds:[source.id],messageId:receipt.id});
  return true;
}

function change(s,from,to){
  assert.equal(s.split(from).length,2,'Unexpected quote receipt anchor '+from.slice(0,60));
  return s.replace(from,()=>to);
}
export function receiptBrowser(s){
  s=change(s,"  const raw=dataField(dataField(model,'referenceInfo'),'referenced_message_id');",
    '  '+referencedId.toString()+"\n  const raw=referencedId(dataField(model,'referenceInfo'),dataField);");
  s=change(s,"    await page.waitForTimeout(220);\n    for(let attempt=0;attempt<2;attempt++){",
    "    await page.waitForTimeout(500);\n    for(let attempt=0;attempt<3;attempt++){");
  s=change(s,"      if(await menu.count())break;",[
    "      if(await menu.count()){",
    "        await page.waitForTimeout(300);",
    "        if(await bound('menu') && await reply.count()===1)break;",
    "        if(await bound('menu'))await page.keyboard.press('Escape');",
    "      }",
    "      await page.waitForTimeout(300);",
  ].join('\n'));
  s=change(s,"        stop(signal); clicked = true;", "        const dispatchAt=Date.now();\n        stop(signal); clicked = true;");
  s=change(s,"normalizeReplyBreaks(item.text) === message && item.arrivalClassification === 'new-tail' && !beforeIds.has(item.id)",
    "normalizeReplyBreaks(item.text) === message && (item.arrivalClassification === 'new-tail' || guard && item.nativeServerMessageBound && item.quotedMessageId===guard.id && Math.abs(Date.parse(item.nativeCreatedAt)-dispatchAt)<30000) && !beforeIds.has(item.id)");
  return s;
}
export function receiptService(s){
  const anchor='  async processAutoBacklog(contact, mark, snapshot, messages, signal) {';
  s=change(s,anchor,'  '+reconcileNativeQuote.toString().replace('async function ','async ')+'\n'+anchor);
  for(const [mark,indent] of [['old','          '],['mark','            ']]){
    const line=indent+'this.watermarks.contacts[contact.id] = this.conversationBaseline(contact, '+mark+', snapshot, messages);';
    s=change(s,line,indent+'await this.reconcileNativeQuote(contact,'+mark+',snapshot,messages,signal);\n'+line);
  }
  const owner='          if (observeOwner(mark, contact.id, messages, this.outbound)) {';
  s=change(s,owner,'          await this.reconcileNativeQuote(contact,mark,snapshot,messages,signal);\n'+owner);
  return s;
}
