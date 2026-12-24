import assert from 'node:assert/strict';
import {receiptService} from './quote-receipt-patch.mjs';
import {windowService} from './quote-window-patch.mjs';

// These functions are inserted into the installed service by the builder.
// Never derive reply permission from a visible history row. Keep the original
// proof, chronology and complete conversation watermark on every child.
function stageQuotedReplies(contact,mark,incoming,messages,prior,stopRequest) {
  if (contact.isGroup !== false || !hasStableConversationIdentity(contact)) return false;
  const active = (mark.unanswered || []).find(record => {
    if (!isOpenBacklogRecord(record) || record.legacyUncertain ||
        !matchesAuthorizedContact(record.recoveryEvidence?.contact,contact) ||
        !matchesAuthorizedContact(contact,record.recoveryEvidence?.contact)) return false;
    if (record.quotedBatch && record.incoming.some(x=>messages.some(m=>m.id===x.id))) return true;
    return mapBacklogMessages(record,messages).canSend === true;
  });
  if (incoming.length < 2 && !active) return false;
  const quotedBatch = active?.quotedBatch || randomUUID();
  const at = new Date().toISOString();
  for (const message of incoming) {
    const recovery = recoveryEvidence(contact,[message],messages,prior,stopRequest);
    archivePending(mark,{
      phase:'superseded', incoming:[message], recoveryEvidence:recovery, at,
      quotedBatch, quotedTargetId:message.id,
      ...(ownerQuiet(mark) ? {ownerDeferredUntil:mark.ownerQuietUntil} : {}),
    },'连续来信，按原消息逐条核对和引用回复。');
  }
  delete mark.pending;
  // Wake an inactive evidence scan. Do not erase a live reservation, a receipt
  // awaiting recovery or an active model backoff for the same target.
  const queue=mark.autoBacklog ??= {version:1,source:'authorized-unsent-backlog-v1',retryCount:0};
  if (!active || queue.state==='waiting-evidence') {
    queue.state='waiting';
    queue.nextRetryAt=null;
  }
  if (ownerQuiet(mark)) {
    queue.state='waiting'; queue.reason='owner-quiet';
    queue.nextRetryAt=new Date(Math.max(mark.ownerQuietUntil,Date.parse(queue.nextRetryAt)||0)).toISOString();
  }
  return true;
}

// A successful reply to A must not be interpreted as the owner's answer to B.
// Only remove machine receipts from this very batch, never an arbitrary outgoing
// row, and only for backlog mapping. Dispatch checks always see the full page.
function quotedBacklogRows(record,mark,messages,contact,proofs) {
  if (!record.quotedBatch || contact.isGroup!==false) return messages;
  const known=new Set(record.recoveryEvidence.expectedContent?.map(m=>m.id));
  const receipts=new Set();
  for (const sibling of mark.unanswered) {
    const proof=sibling.autoHandledProof;
    if (sibling.quotedBatch!==record.quotedBatch || !sibling.quotedTargetId ||
        sibling.quotedTargetId===record.quotedTargetId || sibling.autoHandled!==true ||
        proof?.confirmed!==true || !['confirmed-platform-reply','persisted-platform-and-outbound-receipt'].includes(proof.method) ||
        !matchesAuthorizedContact(sibling.recoveryEvidence?.contact,contact) ||
        !matchesAuthorizedContact(contact,sibling.recoveryEvidence?.contact) || known.has(proof.messageId)) continue;
    receipts.add(proof.messageId);
  }
  if (!receipts.size) return messages;
  if (messages.some(m=>receipts.has(m.id) && (!proofs.has(m.id) || m.sender!=='outgoing' ||
      m.failed || m.pending || m.sent===false || m.serverConfirmed===false))) return null;
  return messages.filter(m=>!receipts.has(m.id));
}

// A native share can turn into an unavailable placeholder after it was captured.
// Historical comparison alone may use the original card. Both generation and
// dispatch must use the current placeholder and the full, unmodified watermark.
function mapQuotedBacklog(record,mark,rows,contact,receipts) {
  const exact=mapBacklogMessages(record,rows);
  if (exact.reason!=='complete-context-suffix-unavailable' || contact.isGroup!==false ||
      !hasStableConversationIdentity(contact)) return exact;
  const safeModel=item=>{
    const ev=item.recoveryEvidence;
    return item.phase==='model' && !item.legacyUncertain && !item.handledByUserAt &&
      ev?.version===1 && ev.beforeDispatch===true && hasStableConversationIdentity(ev.contact) &&
      matchesAuthorizedContact(ev.contact,contact) && matchesAuthorizedContact(contact,ev.contact) &&
      Array.isArray(ev.qualifiedIncoming) && ev.qualifiedIncoming.length>0 && ev.qualifiedIncoming.length<=8 &&
      ev.qualifiedIncoming.every(q=>q.originalEligibleForReply===true && validBacklogQualification(item,q));
  };
  const unsent=item=>safeModel(item) && isOpenBacklogRecord(item) &&
    (!item.autoAttempt || item.autoAttempt.state==='zero-click');
  if (!unsent(record)) return exact;
  const bound=m=>m?.sender==='incoming' && m.direction==='incoming' && m.identitySource==='dom-message-id' &&
    m.nativeServerMessageBound===true && Number.isFinite(Date.parse(m.nativeCreatedAt)) &&
    m.latestEndVerified===true && !m.failed && !m.pending && !m.memberId && !m.reference &&
    !m.text && !m.nonReplyableNotice && isReplyableMessage(m);
  const evidence=record.recoveryEvidence, changes=[];
  for (const [index,current] of rows.entries()) {
    if (!bound(current) || current.kind!=='unknown' || current.media?.type!=='unknown' ||
        current.media.understandingScope!=='visible-message-metadata-only' ||
        typeof current.unavailableWorkId!=='string' || !/^[1-9]\d{0,63}$/.test(current.unavailableWorkId)) continue;
    const expected=evidence.expectedContent.find(item=>item.id===current.id);
    if (!expected || expected.fingerprint===messageFingerprint(current)) continue;
    const includesCard=item=>item.recoveryEvidence?.expectedContent?.some(m=>
      m.id===expected.id && m.fingerprint===expected.fingerprint);
    // Before the first split, require multiple qualified targets with this
    // exact card in their original snapshots. A lone history row never qualifies.
    if (!record.quotedBatch && evidence.qualifiedIncoming.length===1 &&
        !mark.unanswered.some(item=>item!==record && unsent(item) && includesCard(item) &&
          item.recoveryEvidence.qualifiedIncoming.some(q=>q.message.id!==evidence.qualifiedIncoming[0].message.id))) continue;
    for (const archive of mark.unanswered) {
      if (!safeModel(archive) || !includesCard(archive) ||
          record.quotedBatch!==archive.quotedBatch) continue;
      if (!unsent(archive)) {
        const proof=archive.autoHandledProof;
        if (!record.quotedBatch || archive.quotedTargetId!==current.id || archive.autoHandled!==true ||
            archive.autoAttempt?.state!=='confirmed' || proof?.confirmed!==true ||
            !['confirmed-platform-reply','persisted-platform-and-outbound-receipt'].includes(proof.method) ||
            !receipts?.has(proof.messageId)) continue;
      }
      const entry=archive.recoveryEvidence.qualifiedIncoming.find(q=>q.message.id===current.id &&
        q.fingerprint===expected.fingerprint);
      const original=entry?.message;
      if (!bound(original) || original.nativeCreatedAt!==current.nativeCreatedAt ||
          original.kind!=='video' || original.media?.type!=='shared-work' ||
          original.media.identityConflict===true || original.media.videoId!==current.unavailableWorkId) continue;
      changes.push({index,current,original});
      break;
    }
  }
  if (changes.length!==1) return exact;
  const {index,current,original}=changes[0];
  const comparison=rows.slice();
  comparison[index]=original;
  const retry=mapBacklogMessages(record,comparison);
  if (!retry.ready || !retry.canSend || retry.uncertain || !retry.targets.every(t=>
      t.mapping==='native-id-fingerprint-context' && t.context.start<=index && t.context.end>=index &&
      comparison.slice(t.context.start,t.context.end+1).every((m,i)=>m.id===evidence.expectedContent[t.context.offset+i].id))) return exact;
  return {...retry,quotedUnavailable:true,targets:retry.targets.map(t=>t.index!==index?t:{
    ...t,message:current,fingerprint:messageFingerprint(current),mapping:'verified-unavailable-share',
  })};
}

// Split only items already cleared by the stock qualification, uncertainty and
// outgoing checks. A generated answer for a merged batch is never reused.
function selectQuotedTarget(ready,mark) {
  const ids=new Set(ready.flatMap(item=>item.mapped.targets.map(t=>t.message.id)));
  const parent=ready.find(item=>item.record.quotedBatch);
  if (ids.size<2 && !parent && !ready.some(item=>item.mapped.quotedUnavailable)) return ready;
  const quotedBatch=parent?.record.quotedBatch || randomUUID();
  const split=[];
  for (const {record,mapped} of ready) {
    const evidence=record.recoveryEvidence;
    if (evidence.qualifiedIncoming.length!==mapped.targets.length) throw new Error('待答资格数量不一致，未拆分。');
    const children=mapped.targets.map((target,i)=>{
      const source=evidence.qualifiedIncoming[i];
      const original=record.incoming.find(m=>m.id===source.message.id);
      if (!original) throw new Error('待答缺少原来信，未拆分。');
      const child=mapped.targets.length===1 ? record : {
        ...record, archiveId:i===0?record.archiveId:randomUUID(), originalArchiveId:record.archiveId,
        incoming:[original], archiveKey:JSON.stringify([record.phase,[original]]),
        recoveryEvidence:{...evidence,qualifiedIncoming:[source]},
      };
      child.quotedBatch=quotedBatch;
      child.quotedTargetId=target.message.id;
      split.push({record:child,mapped:{...mapped,targets:[target]}});
      return child;
    });
    if (children.length>1) {
      const index=mark.unanswered.indexOf(record);
      if (index<0) throw new Error('待答已变化，未拆分。');
      mark.unanswered.splice(index,1,...children);
    }
  }
  split.sort((a,b)=>a.mapped.targets[0].index-b.mapped.targets[0].index);
  const first=split[0].record.quotedTargetId;
  // Duplicate archives of the same source are discharged by the same receipt.
  return split.filter(item=>item.record.quotedTargetId===first);
}

export function patchQuotedService(source) {
  let src=source.toString('utf8');
  const edit=(anchor,replacement)=>{
    assert.equal(src.split(anchor).length,2,'Unexpected quoted service anchor '+anchor.slice(0,76));
    src=src.replace(anchor,()=>replacement);
  };
  const before=(anchor,code)=>edit(anchor,code+'\n'+anchor);
  const after=(anchor,code)=>edit(anchor,anchor+'\n'+code);
  before('export class ChatService {',[stageQuotedReplies,quotedBacklogRows,mapQuotedBacklog,selectQuotedTarget].map(fn=>fn.toString()).join('\n\n')+'\n');
  edit('message.pending, message.failed, message.sent]),',
    'message.pending, message.failed, message.sent, ...(message.unavailableWorkId?[message.unavailableWorkId]:[])]),');
  before('          if (ownerQuiet(mark)) {\n            for (let i=0; i<incoming.length; i+=8) {',`          if (stageQuotedReplies(contact,mark,incoming,messages,restoreEvidence,load(this.stopFile,null))) {
            this.persist();
            this.log('reply.quoted_queued',{recipientId:contact.id,count:incoming.length});
            if (!ownerQuiet(mark)) await this.processAutoBacklog(contact,mark,snapshot,messages,signal);
            continue;
          }`);
  before('    for (const record of records) {',`    const quotedBatches=new Set(allRecords.filter(r=>r.quotedBatch &&
      (r.legacyUncertain || r.recoveryEvidence?.beforeDispatch===false ||
       ['sending','delivery-uncertain'].includes(r.phase) || ['reserved','uncertain'].includes(r.autoAttempt?.state))).map(r=>r.quotedBatch));
    const quoteReceipts=contact.isGroup===false && records.some(r=>r.quotedBatch)
      ? new Set(this.outbound.history(contact.id).filter(r=>r.confirmed===true &&
          r.recipientId===contact.id && r.kind==='reply').map(r=>r.messageId)) : null;`);
  edit('      const mapped = mapBacklogMessages(record, messages);',`      if (quotedBatches.has(record.quotedBatch)) { unmappedUncertain=true; continue; }
      const rows=quotedBacklogRows(record,mark,messages,contact,quoteReceipts);
      if (!rows) continue;
      const mapped = mapQuotedBacklog(record,mark,rows,contact,quoteReceipts);`);
  edit('      const outgoing = backlogOutgoingReadback(record, mapped, messages, expectedText);',`      // A body match cannot prove which original was quoted after a crash.
      // Only a persisted, confirmed receipt can close a reserved quote.
      if (record.quotedBatch && mapped.uncertain) { unmappedUncertain=true; continue; }
      const outgoing = backlogOutgoingReadback(record, mapped, rows, expectedText);
      if (rows!==messages) for (const t of mapped.targets) t.index=messages.indexOf(t.message);
      if (outgoing && record.quotedBatch) {
        record.handledByUserAt=new Date().toISOString(); record.handledMethod='later-outgoing-no-resend';
        continue;
      }`);
  before('    const archiveIds = ready.map(item => item.record.archiveId);',`    if (contact.isGroup===false) ready=selectQuotedTarget(ready,mark);
    const quotedReply=contact.isGroup===false && Boolean(ready[0].record.quotedBatch);
    if (quotedReply) this.persist();`);
  edit('    if (queue?.key !== key) queue = mark.autoBacklog =',`    if (queue?.key !== key || quotedReply && !queue.quotedReply) queue = mark.autoBacklog =`);
  before('    const cachedMatches = queue.text && queue.watermark',`    if (quotedReply) queue.quotedReply=true;`);
  edit('      if (targets.length === 1 && targets.at(-1).index === lastIncoming', '      if (!quotedReply && targets.length === 1 && targets.at(-1).index === lastIncoming');
  edit('this.agent.reply({ messages: replyContext, replyToIds, mediaObservations, conversation:', 'this.agent.reply({ messages: replyContext, replyToIds, ...(quotedReply?{quotedReply:true,outputCatalog:[]}:{}), mediaObservations, conversation:');
  edit("mark.pending = { phase: 'auto-backlog', incoming:", "mark.pending = { phase: 'auto-backlog', ...(quotedReply?{quotedReply:true}:{}), incoming:");
  after("      queue.state = 'complete'; queue.nextRetryAt = null; queue.retryCount = 0;",`      if (quotedReply && this.autoRecords(mark).some(item=>item.quotedBatch===ready[0].record.quotedBatch)) {
        this.incomingPriority.add(contact.id); this.requestPoll();
      }
      if (quotedReply) this.log('reply.quoted_confirmed',{recipientId:contact.id,messageIds:[targets[0].message.id],messageId:delivery.messageId});`);
  after('        const incoming = mark.pending?.incoming || [];',`        const quoteTarget=mark.pending?.quotedReply ? incoming[0] : undefined;
        if (mark.pending?.quotedReply && (!backlog || contact.isGroup!==false || incoming.length!==1 ||
            !quoteTarget || mark.autoBacklog.targets.length!==1 || mark.autoBacklog.targets[0].id!==quoteTarget.id ||
            latest.some(old=>old.unavailableWorkId && !messages.some(m=>m.id===old.id &&
              m.unavailableWorkId===old.unavailableWorkId && m.nativeCreatedAt===old.nativeCreatedAt &&
              m.nativeServerMessageBound===true && m.sender==='incoming')) ||
            !messages.some(m=>m.id===quoteTarget.id && m.sender==='incoming' && !m.failed && !m.pending &&
              m.identitySource===quoteTarget.identitySource && m.nativeCreatedAt===quoteTarget.nativeCreatedAt &&
              (quoteTarget.nativeServerMessageBound!==true || m.nativeServerMessageBound===true) &&
              messageFingerprint(m)===messageFingerprint(quoteTarget)))) {
          return {confirmed:false,deliveryUncertain:false,superseded:true};
        }`);
  edit('        return this.browser.sendMessage(contact.id, reply.text, args);',`        if (!quoteTarget) return this.browser.sendMessage(contact.id, reply.text, args);
        const result=await this.browser.sendMessage(contact.id,reply.text,{...args,quoteTarget});
        if (result?.confirmed===false && result.deliveryUncertain===false) return result;
        if (result?.confirmed!==true || !result.messageId || messages.some(m=>m.id===result.messageId) ||
            this.outbound.history(contact.id).some(r=>r.messageId===result.messageId))
          return {...result,confirmed:false,deliveryUncertain:true};
        return result;`);
  return windowService(receiptService(src));
}
