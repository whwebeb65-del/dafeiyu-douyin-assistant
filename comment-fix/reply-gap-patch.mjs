import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {snapshotRetryPatch} from './snapshot-retry-patch.mjs';

// These functions are inserted in the service's scope. A read-only review
// candidate is never a reply grant. The only retrospective send allowed here
// is explicitly selected by a local operator for an exact unchanged tail.
function tailHash(input) {
  return createHash('sha256').update(input).digest('hex');
}
function tailSeal(contact,message) {
  return tailHash(JSON.stringify([contact.id,contact.identityBinding,message.id,message.nativeCreatedAt,messageFingerprint(message)]));
}
function reviewableTail(contact,mark,snapshot,messages) {
  const ev=snapshot.dayEvidence??snapshot, tail=messages.at(-1);
  return contact.isGroup===false && hasStableConversationIdentity(contact) &&
    ev.latestEndVerified===true && ev.chronology==='oldest-first' &&
    tail?.sender==='incoming' && tail.latestEndVerified===true &&
    !tail.pending && !tail.failed && tail.identitySource==='dom-message-id' &&
    tail.nativeServerMessageBound===true && Number.isFinite(Date.parse(tail.nativeCreatedAt)) &&
    isReplyableMessage(tail) && !messages.some(x=>x.sender==='unknown') &&
    !mark.pending && !mark.recoveryQueue && !(mark.unanswered||[]).some(r=>r.incoming?.some(x=>x.id===tail.id));
}

function takeTailReview(stateDir) {
  const digest=process.env.DFY_REVIEWED_TAIL_DIGEST;
  if (!/^[0-9a-f]{64}$/.test(digest||'')) return null;
  delete process.env.DFY_REVIEWED_TAIL_DIGEST;
  const file=path.join(stateDir,'chat-reviewed-tails.once.json');
  if (!fs.existsSync(file)) return null;
  const s=fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.size>2048) return null;
  const bytes=fs.readFileSync(file);
  if (tailHash(bytes)!==digest) return null;
  const plan=JSON.parse(bytes);
  if (plan.version!==1 || !Number.isSafeInteger(plan.approvedAt) || plan.approvedAt>Date.now() ||
      Date.now()-plan.approvedAt>20*60000 || !Array.isArray(plan.tickets) ||
      !plan.tickets.length || plan.tickets.length>3 ||
      plan.tickets.some(x=>!/^[a-f0-9]{64}$/.test(x?.recipient)||!/^[a-f0-9]{64}$/.test(x?.seal)) ||
      new Set(plan.tickets.map(x=>x.recipient)).size!==plan.tickets.length) return null;
  // Single worker owns the chat lock. Consume before any generation/dispatch.
  fs.unlinkSync(file);
  return {approvedAt:plan.approvedAt,expiresAt:plan.approvedAt+20*60000,
    targets:new Map(plan.tickets.map(t=>[t.recipient,t.seal]))};
}

async function reviewedTail(contact,mark,snapshot,messages,signal) {
  const plan=this.tailReview;
  if (!plan?.targets.size) return false;
  const key=tailHash(contact.id), seal=plan.targets.get(key);
  if (!seal) return false;
  plan.targets.delete(key);
  const tail=messages.at(-1);
  const skip=reason=>{this.log('review.skipped',{recipientId:contact.id,reason});return true;};
  if (ownerQuiet(mark) || Date.now()>plan.expiresAt || mark.status!=='ready' ||
      this.autoRecords(mark).length || !reviewableTail(contact,mark,snapshot,messages) ||
      !mark.seen.includes(tail.id) || tailSeal(contact,tail)!==seal ||
      !['text','emoji'].includes(tail.kind) || Date.parse(tail.nativeCreatedAt)>plan.approvedAt ||
      this.outbound.history(contact.id).some(r=>Date.parse(r.at)>=Date.parse(tail.nativeCreatedAt))) return skip('tail-changed-or-already-answered');
  const expected=messageWatermark(messages,snapshot);
  if (!compareMessageWatermark(expected,messages,snapshot).matches) return skip('unverified');
  const recent=messages.slice(-8).filter(m=>['text','emoji'].includes(m.kind)&&isReplyableMessage(m));
  this.assertOwned();signal.throwIfAborted();
  if (!this.isMemoryScopeAuthorized(contact)) return skip('permission');
  const day=dayKey();
  this.watermarks.days[day]=(this.watermarks.days[day]||0)+1;
  this.persist();
  this.log('review.generating',{recipientId:contact.id});
  let reply;
  try {
    const observations=tail.media ? await this.collectReplyMedia(contact,[tail],signal) : [];
    reply=await this.agent.reply({messages:recent,replyToIds:[tail.id],mediaObservations:observations,
      outputCatalog:[],conversation:{displayName:contact.name,isGroup:false},memoryScopeToken:bindMemoryContact(contact),signal});
    reply={text:normalizeChatReplyText(reply.text),usage:reply.usage};
  } catch (error) {
    signal.throwIfAborted();
    return skip('model-or-media');
  }
  signal.throwIfAborted();this.assertOwned();
  if (Date.now()>plan.expiresAt || ownerQuiet(mark)) return skip('expired');
  mark.pending={phase:'owner-reviewed',at:new Date().toISOString(),incoming:[structuredClone(tail)],
    reviewedSeal:seal,reviewedExpiresAt:plan.expiresAt,generatedText:reply.text};
  this.persist();
  try {
    const delivery=await this.deliverReply(contact,mark,reply,messages,signal,snapshot);
    this.log('review.finished',{recipientId:contact.id,confirmed:delivery?.confirmed===true,uncertain:delivery?.deliveryUncertain===true});
  } finally {
    // No automatic retry of one-shot instructions, even when the sender is busy.
    if (mark.pending?.reviewedSeal===seal && mark.status==='ready') {delete mark.pending;this.persist();}
  }
  return true;
}

export function patchGapService(input) {
  let src=input.toString('utf8');
  assert.equal(tailHash(src),'a7e79447f65870630b8de921d7396d02cedb15f1b0b267cea426b9e911bbbb05');
  function after(anchor,code) {
    assert.equal(src.split(anchor).length,2,'Missing anchor '+anchor);
    src=src.replace(anchor,()=>anchor+'\n'+code);
  }
  after('const maxReplyMessages = 12;', [tailHash,tailSeal,reviewableTail,takeTailReview,reviewedTail].map(fn=>fn.toString()).join('\n\n'));
  after('      }); this.running = true;',`      this.tailReview=null;
      try {this.tailReview=takeTailReview(this.stateDir);}
      catch {this.log('review.unavailable');}
      if (this.tailReview) this.log('review.accepted',{count:this.tailReview.targets.size});`);
  after('    observeOwner(next, contact.id, messages, this.outbound);',`    if (reviewableTail(contact,next,snapshot,messages)) {
      const tail=messages.at(-1);
      this.log('baseline.incoming_tail',{recipientId:contact.id,kind:tail.kind,
        receivedAt:tail.nativeCreatedAt,message:'启动时最后一条是来信，尚无后续发言，仅供核对。'});
    }`);
  after('        assertConversationSnapshot(contact, current);',`        this.rememberReplyQualifications(contact,messages);`);
  after('        observeOwner(mark, contact.id, messages, this.outbound);',`        if (mark.pending?.reviewedSeal && (ownerQuiet(mark) || Date.now()>mark.pending.reviewedExpiresAt ||
            !messages.length || tailSeal(contact,messages.at(-1))!==mark.pending.reviewedSeal ||
            !compareMessageWatermark(expectedWatermark,messages,current).matches)) {
          this.persist();
          return {confirmed:false,deliveryUncertain:false,superseded:true};
        }`);
  after('          if (!fresh.length) {',`            if (await reviewedTail.call(this,contact,mark,snapshot,messages,signal)) continue;`);
  after('          const supported=isReplyableMessage;',`          if (this.tailReview?.targets.delete(tailHash(contact.id))) this.log('review.skipped',{recipientId:contact.id,reason:'new-message'});`);
  return src;
}

export function gapPatch(seed,changes=new Map()) {
  const chat=join(seed,'chat-service.mjs');
  changes.set(chat,patchGapService(changes.get(chat)??readFileSync(chat)));
  return snapshotRetryPatch(seed,changes);
}
