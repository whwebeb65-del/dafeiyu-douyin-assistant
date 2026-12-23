import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contacts } from './contacts.mjs';
import { binding, nextOpening, observe, shareOptions } from '../Dafeiyu-local/resources/api-runtime/friend-outreach.mjs';

const home = mkdtempSync(join(tmpdir(), 'dfy-contacts-'));
const root = join(home, '.dsh', 'douyin-browser'), dir = join(root, 'state');
const location = join(root, 'runtime-location.json');
const outreach = join(dir, 'friend-outreach-policy.json');
const chat = join(dir, 'chat-policy.json'), master = join(dir, 'friend-interactions-policy.json');
const history = join(dir, 'friend-outreach-history.json'), ledger = join(dir, 'share-ledger.json');
const marks = join(dir, 'chat-watermarks.json');
const write = (file, value) => writeFileSync(file, JSON.stringify(value));
const read = file => readFileSync(file, 'utf8');
const now = Date.parse('2026-12-15T07:30:00Z');
const friend = key => ({
  id: 'conv:' + key.repeat(64), name: 'private-fixture', isGroup: false, followed: true,
  verifiedAt: new Date(now - 8 * 3600000).toISOString(), authorizationKind: 'following',
  identityVersion: 2, identityKind: 'rendered-user', identityVerified: true,
  identityHash: key.repeat(64), identityBinding: 'binding:' + key.repeat(64)
});
const a = friend('a'), b = { ...friend('b'), authorizationKind: 'existing-conversation',
  followed: null, relationshipStatus: 'unavailable' };
const group = { ...friend('c'), isGroup: true, identityKind: 'rendered-group', authorizationKind: 'existing-group' };
const legacy = { name: 'legacy', id: 'legacy', isGroup: false, verifiedAt: a.verifiedAt, authorizationKind: 'manual' };
const policy = { version: 1, enabled: true, allowlist: [a, group, legacy, b], dailyReplyLimit: null };
const registered = { version: 1, stateDir: dir };
const run = (...args) => contacts(root, args);
const refused = (...args) => {
  const before = read(outreach);
  assert.throws(() => run(...args));
  assert.equal(read(outreach), before);
};

try {
  mkdirSync(dir, { recursive: true });
  write(location, registered);
  write(chat, policy);
  write(history, { version: 1, rows: [{ at: now - 86400000, key: binding(b), stage: 'sent' }] });
  write(ledger, { version: 1, days: {}, operations: [] });
  const originals = [history, ledger, chat].map(read);
  assert.deepEqual(run(), { eligible: 2, video: 0, chat: 0 });
  assert(!existsSync(outreach));
  assert.deepEqual(run('--bind'), { eligible: 2, video: 2, chat: 0 });
  assert.deepEqual(JSON.parse(read(outreach)), { version: 1, enabled: false, bindings: [binding(a), binding(b)] });

  // Exercise both real, local decision functions. No worker, browser, provider or send call.
  const mark = { status: 'ready', unanswered: [] };
  write(marks, { contacts: { [a.id]: mark } });
  const messages = ['那游戏挺好玩', '确实'].map((text, i) => ({
    id: 'm' + i, text, kind: 'text', sender: i ? 'outgoing' : 'incoming', latestEndVerified: true,
    nativeCreatedAt: new Date(now - (6 - i) * 3600000).toISOString()
  }));
  observe(dir, a, messages, { contact: a, conversation: a, dayEvidence: { chronology: 'oldest-first', latestEndVerified: true } }, now);
  const canChat = () => nextOpening(dir, a, mark, messages, now);
  const videos = () => shareOptions(dir, now).recipients.map(c => c.id);
  assert.deepEqual(videos(), [a.id]);
  assert(!canChat());
  assert.deepEqual(run('--bind-and-chat'), { eligible: 2, video: 2, chat: 2 });
  assert(canChat());
  assert.deepEqual(videos(), [a.id]);
  run('--bind');
  assert(!canChat());
  assert.deepEqual(videos(), [a.id]);
  write(chat, { ...policy, allowlist: [b] });
  run('--bind');
  assert.deepEqual(JSON.parse(read(outreach)).bindings, [binding(b)]);
  write(chat, policy);
  run('--bind-and-chat');

  refused('--unknown');
  refused('--bind', '--clear');
  for (const stateDir of [root, 'state']) {
    write(location, { version: 1, stateDir });
    refused('--bind');
  }
  write(location, registered);
  for (const override of [
    { enabled: false }, { enabled: 1 }, { version: 2 }, { unknown: true },
    { allowlist: [group, legacy] }, { allowlist: [a, a] }, { allowlist: [a, null] },
    { allowlist: [a, { ...b, identityHash: a.identityHash }] },
    { allowlist: [{ ...a, authorizationKind: 'unknown' }] }
  ]) {
    write(chat, { ...policy, ...override });
    refused('--bind');
  }
  write(chat, policy);
  for (const name of ['friend-interactions-settings.guard', 'friend-interactions-control.guard', 'chat-control.guard']) {
    const guard = join(dir, name);
    write(guard, {});
    try { refused('--bind'); } finally { unlinkSync(guard); }
  }
  for (const value of [{ version: 2, enabled: true }, { version: 1, enabled: false }]) {
    write(master, value);
    refused('--bind');
  }
  assert.deepEqual(run('--clear'), { video: 0, chat: 0 });
  write(master, { version: 1, enabled: true });
  assert(!canChat());
  assert.deepEqual(videos(), []);
  assert.deepEqual([history, ledger, chat].map(read), originals);
  const empty = JSON.parse(read(outreach));
  assert.deepEqual(empty, { version: 1, enabled: false, bindings: [] });
  for (const override of [{ version: 2 }, { enabled: 1 }, { unknown: true },
    { bindings: ['bad'] }, { bindings: [binding(a), binding(a)] }]) {
    write(outreach, { ...empty, ...override });
    refused('--bind');
    refused('--clear');
  }

  // Check the CLI only after independently confirming its child process uses our temporary home.
  const options = { windowsHide: true, encoding: 'utf8', env: { HOME: home, USERPROFILE: home } };
  const probe = spawnSync(process.execPath, ['-e', "process.stdout.write(require('node:os').homedir())"], options);
  assert.equal(probe.stdout, home);
  const cli = fileURLToPath(new URL('./contacts.mjs', import.meta.url));
  write(outreach, empty);
  const summary = spawnSync(process.execPath, [cli], options);
  assert.equal(summary.status, 0);
  assert.deepEqual(JSON.parse(summary.stdout), { eligible: 2, video: 0, chat: 0 });
  writeFileSync(outreach, 'private-fixture invalid JSON');
  const failure = spawnSync(process.execPath, [cli, '--bind'], options);
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, '');
  assert(!failure.stderr.includes(home) && !failure.stderr.includes(a.name));
  assert.equal(read(outreach), 'private-fixture invalid JSON');
  console.log('PASS: contacts, video/chat gates, revocation, privacy, guards and history');
} finally {
  for (const file of [outreach, chat, master, history, ledger, marks, location]) {
    if (existsSync(file)) unlinkSync(file);
  }
  for (const path of [dir, root, join(home, '.dsh'), home]) rmdirSync(path);
}
