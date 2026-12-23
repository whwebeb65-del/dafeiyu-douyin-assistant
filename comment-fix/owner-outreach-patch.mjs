import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export function ownerOutreachPatch(seed,changes=new Map()) {
  const outreach=join(seed,'friend-outreach.mjs'), forward=join(seed,'video-forward.mjs');
  function baseline(file,hash) {
    const source=(changes.get(file)??readFileSync(file)).toString('utf8');
    assert.equal(createHash('sha256').update(source).digest('hex'),hash,'Unexpected source '+file);
    return source;
  }
  function edit(source,anchor,replacement) {
    assert.equal(source.split(anchor).length,2,'Unexpected anchor '+anchor);
    return source.replace(anchor,()=>replacement);
  }
  let chat=baseline(outreach,'f6823832cd23bc244623d3bd77781d2f863c8acc00e37a06f553ccfbd6ad0609');
  const video=baseline(forward,'25dfaaa30942570668fb3e77865b0dcf561b8241ada86b930aa1585385bd6652');
  // Both the initial recommendation and the dispatch authorizer call suitable().
  chat=edit(chat,"  if(!clear(read(dir,'chat-watermarks').contacts[c.id])) return false;",
    `  const mark=read(dir,'chat-watermarks').contacts[c.id];
  if(!clear(mark) || Number(mark?.ownerQuietUntil)>now) return false;`);
  chat=edit(chat,"    !clear(mark) || !messages.length ||",
    "    !clear(mark) || Number(mark?.ownerQuietUntil)>now || !messages.length ||");

  // The last contact poll may have preceded a manual message. Recheck the
  // existing 30-minute sharing rule on the fresh, bound conversation itself.
  const anchor='      const beforeMessages = before.messages.map(message => ({ id: message?.id })), baselineCapturedAt = new Date().toISOString();';
  const patched=edit(video,anchor,`      if (authorize) {
        const last = before.messages.at(-1), sentAt = Date.parse(last?.nativeCreatedAt);
        const current = before.contact, evidence = before.dayEvidence;
        if (!hasStableConversationIdentity(current) || current.id !== recipientId || current.isGroup
            || current.identityBinding !== contact.identityBinding || current.identityKind !== contact.identityKind
            || evidence?.chronology !== 'oldest-first' || evidence.latestEndVerified !== true
            || last?.latestEndVerified !== true || last.sender !== 'outgoing' || last.pending || last.failed
            || !Number.isFinite(sentAt) || Date.now() - sentAt < 30 * 60_000) {
          return { confirmed: false, deliveryUncertain: false, reason: '会话近期有互动或最新消息无法核实，已跳过自动分享。' };
        }
      }
${anchor}`);
  changes.set(outreach,chat);
  changes.set(forward,patched);
  return changes;
}
