import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {ownerOutreachPatch} from './owner-outreach-patch.mjs';

export function patchOwnerChat(input) {
  let src=input.toString('utf8');
  assert.equal(createHash('sha256').update(src).digest('hex'),
    '95139e32ef2e4991ab41158217ed1f0465246308fde18fe0dcf4e30a7b90f171','Unexpected chat service build');
  function edit(anchor,updated) {
    assert.equal(src.split(anchor).length,2,'Unexpected anchor '+anchor);
    src=src.replace(anchor,()=>updated);
  }
  function before(anchor,code) { edit(anchor,code+'\n'+anchor); }
  function after(anchor,code) { edit(anchor,anchor+'\n'+code); }

  src="import { observeOwner, ownerQuiet, afterOutgoing, snapshotStage, needsListRecovery, recoverList } from './owner-quiet.mjs';\n"+src;
  before('    recheckSupportedBacklog(next.autoBacklog, messages);',`    if (ownerQuiet(old)) next.ownerQuietUntil = old.ownerQuietUntil;
    if (old?.ownerObserved) next.ownerObserved = old.ownerObserved.slice(-64);
    observeOwner(next, contact.id, messages, this.outbound);`);
  after('          contact = this.refreshAuthorizedContact(contact, verified);',`          this.listFailures = null;
          if (mark.reason === '消息列表正在更新，等待下一次可靠快照。') delete mark.reason;
          if (observeOwner(mark, contact.id, messages, this.outbound)) {
            this.persist();
            this.log('reply.owner_quiet', {recipientId:contact.id, until:new Date(mark.ownerQuietUntil).toISOString()});
          }`);
  edit('autoDue(mark) { return Boolean(mark &&', 'autoDue(mark) { return Boolean(mark && !ownerQuiet(mark) &&');
  before('    const previous = mark.autoBacklog;',`    if (ownerQuiet(mark)) return;`);
  edit('try { await considerOpening(this,contact,mark,snapshot,messages,signal); }',
       'try { if (!ownerQuiet(mark)) await considerOpening(this,contact,mark,snapshot,messages,signal); }');
  edit('          const incoming = addressed.filter(canReply);','          let incoming = addressed.filter(canReply);');
  before('          const lastIncoming = messages.findLastIndex((item) => incoming.some((freshItem) => freshItem.id === item.id));',
    `          const tail = afterOutgoing(incoming, messages);
          if (tail.length) incoming = tail;`);

  // Preserve the original first-seen evidence, not a speculative model output.
  // The normal backlog rechecks exact context, identity and later outgoing rows.
  before('          const date = dayKey();',`          if (ownerQuiet(mark)) {
            for (let i=0; i<incoming.length; i+=8) {
              const batch=incoming.slice(i,i+8);
              const recovery=recoveryEvidence(contact,batch,messages,restoreEvidence,load(this.stopFile,null));
              archivePending(mark,{phase:'superseded',incoming:batch,recoveryEvidence:recovery,
                at:new Date().toISOString(),ownerDeferredUntil:mark.ownerQuietUntil},
                '本人刚发过消息，静默结束后再核对是否仍需回复。');
            }
            const queue = mark.autoBacklog ??= {version:1,source:'authorized-unsent-backlog-v1',retryCount:0};
            queue.state='waiting'; queue.reason='owner-quiet';
            queue.nextRetryAt=new Date(Math.max(mark.ownerQuietUntil,Date.parse(queue.nextRetryAt)||0)).toISOString();
            delete mark.pending;
            this.persist();
            this.log('reply.deferred_for_owner',{recipientId:contact.id,count:incoming.length,until:queue.nextRetryAt});
            continue;
          }`);

  // A second phone message can arrive while the model or outbound lock is busy.
  after('        assertConversationSnapshot(contact, current);',`        observeOwner(mark, contact.id, messages, this.outbound);
        if (ownerQuiet(mark)) {
          if (!backlog) this.queueSuperseded(contact,mark,mark.pending?.incoming || [],messages);
          this.persist();
          return {confirmed:false,deliveryUncertain:false,superseded:true};
        }`);
  edit('const checkAuthorization=phase=>{signal.throwIfAborted();this.assertOwned();const policy=',
       "const checkAuthorization=phase=>{signal.throwIfAborted();this.assertOwned();if(ownerQuiet(mark))throw new Error('本人刚发过消息，未继续发送。');const policy=");

  edit("            this.log('message.snapshot_changed', { recipientId: contact.id, message: mark.reason });",`            const stage=snapshotStage(error.message);
            this.log('message.snapshot_changed', {recipientId:contact.id,message:mark.reason,stage});
            if (needsListRecovery(this,contact.id,stage)) {
              const authorize=()=>{
                signal.throwIfAborted(); this.assertOwned();
                const policy=validatePolicy(load(this.policyFile,this.policy));
                if (!this.running || !policy.enabled || !readFriendInteractionsEnabled(this.stateDir) ||
                    !matchesAuthorizedContact(contact,policy.allowlist.find(c=>c.id===contact.id))) throw revokeError(this.stateDir);
              };
              try {
                const recovered=await recoverList(this.browser,signal,authorize);
                if (recovered) this.lastFullScanAt=0;
                this.log('message.list_recheck',{stage,recovered:Boolean(recovered)});
              } catch {
                signal.throwIfAborted(); this.assertOwned();
                this.log('message.list_recheck',{stage,recovered:false});
              }
            }`);
  return src;
}

export function ownerPatch(seed,changes=new Map()) {
  const chat=join(seed,'chat-service.mjs');
  changes.set(chat,patchOwnerChat(changes.get(chat)??readFileSync(chat)));
  changes.set(join(seed,'owner-quiet.mjs'),readFileSync(new URL('./owner-quiet.mjs',import.meta.url),'utf8'));
  return ownerOutreachPatch(seed,changes);
}
