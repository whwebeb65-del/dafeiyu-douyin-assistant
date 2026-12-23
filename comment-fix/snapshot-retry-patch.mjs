import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const digest = input => createHash('sha256').update(input).digest('hex');

// MessageIdentityTracker mutates its history while assigning IDs. Give each
// read attempt an isolated view of just this conversation. The tracker never
// mutates previously identified rows, so no message bodies need to be cloned.
const stage = `  stageConversationRead(recipientId, rawRows) {
    const live = this.identities, previous = live.windows.get(recipientId);
    const identities = new MessageIdentityTracker(), mediaResources = new Map();
    const fields = Object.keys(identities);
    for (const key of fields) {
      if (!live[key].has(recipientId)) continue;
      let value = live[key].get(recipientId);
      if (key === 'known' || key === 'nativeIds') value = new Map(value);
      else if (key === 'snapshots') value = value.slice();
      else if (key === 'unverifiedBaselines') value = { ...value };
      identities[key].set(recipientId, value);
    }
    const messages = this.publicMessages.call({identities, mediaResources}, recipientId, rawRows);
    const commit = () => {
      if (this.identities !== live || live.windows.get(recipientId) !== previous)
        throw Object.assign(new Error('消息列表正在更新，未使用过期快照。'), {code:'CHAT_SNAPSHOT_CHANGED'});
      for (const key of fields) {
        if (identities[key].has(recipientId)) live[key].set(recipientId, identities[key].get(recipientId));
        else live[key].delete(recipientId);
      }
      for (const [ref, resource] of this.mediaResources) {
        if (resource.recipientId === recipientId) this.mediaResources.delete(ref);
      }
      for (const [ref, resource] of mediaResources) {
        this.mediaResources.delete(ref);
        this.mediaResources.set(ref, resource);
      }
      while (this.mediaResources.size > 128) this.mediaResources.delete(this.mediaResources.keys().next().value);
    };
    return {messages, commit};
  }
`;

export function patchSnapshotRetry(input) {
  const source = input.toString('utf8');
  assert.equal(digest(source),'a6bd6d42cb2a40dbd238b3612472f0d76c3571d003e4a4d8f48a234331e4facd',
    'Unexpected chat browser build before snapshot retry fix');
  const start = source.indexOf('  readConversation(recipientId, {');
  const end = source.indexOf('  canCaptureAttachment(message)', start);
  assert(start > 0 && end > start);
  let body = source.slice(start, end);
  function edit(anchor, value) {
    assert.equal(body.split(anchor).length, 2, 'Unexpected anchor '+anchor);
    body = body.replace(anchor, () => value);
  }
  edit('  readConversation(recipientId, {','  async readConversation(recipientId, {');
  edit('    return this.withPage(async page => {',`    let commit;
    const result = await this.withPage(async page => {`);
  edit(`        messages = this.publicMessages(recipientId, raw.messages);
        try { await this.markMessages(page, messages); break; }`,`        stop(signal);
        const attemptRead = this.stageConversationRead(recipientId, raw.messages);
        messages = attemptRead.messages;
        try { await this.markMessages(page, messages); commit = attemptRead.commit; break; }`);
  const close = '    }, { signal, launch: !backgroundOnly, create: !backgroundOnly });';
  edit(close,close+`
    stop(signal);
    commit?.();
    return result;`);
  return source.slice(0,start)+stage+body+source.slice(end);
}

export function snapshotRetryPatch(seed, changes = new Map()) {
  const tracker = join(seed,'message-tracker.mjs');
  assert.equal(digest(changes.get(tracker) ?? readFileSync(tracker)),
    '9fbf461f9b02611293fe97ff0d2960c3642427272f85259442ec782290c92799',
    'Unexpected message tracker state layout');
  const file = join(seed,'chat-browser.mjs');
  changes.set(file, patchSnapshotRetry(changes.get(file) ?? readFileSync(file)));
  return changes;
}
