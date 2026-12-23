import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicJsonWrite, withJsonControlGuard } from '../Dafeiyu-local/resources/api-runtime/atomic-file.mjs';
import { hasStableConversationIdentity, isStoredContactAuthorized } from '../Dafeiyu-local/resources/api-runtime/contact-authorization.mjs';
import { acquireFriendInteractionDispatch, readFriendInteractionsEnabled } from '../Dafeiyu-local/resources/api-runtime/friend-interactions-guard.mjs';
import { binding } from '../Dafeiyu-local/resources/api-runtime/friend-outreach.mjs';
import { normalizeMentionNames } from '../Dafeiyu-local/resources/api-runtime/group-reply-trigger.mjs';

class PolicyError extends Error {}
function check(ok, message = '无法核对本机授权配置，已停止操作。') {
  if (!ok) throw new PolicyError(message);
}

function read(file, fallback) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat && fallback !== undefined) return fallback;
  check(stat?.isFile());
  return JSON.parse(readFileSync(file, 'utf8'));
}

function stateDirectory(root) {
  const location = read(join(root, 'runtime-location.json'));
  const dir = join(root, 'state');
  check(location?.version === 1 && typeof location.stateDir === 'string' && isAbsolute(location.stateDir)
    && lstatSync(dir).isDirectory() && realpathSync(location.stateDir) === realpathSync(dir),
  '无法核对本机状态目录，请先完成大肥鱼的首次设置。');
  return dir;
}

const emptyPolicy = () => ({ version: 1, enabled: false, bindings: [] });
function validate(policy, fields) {
  check(policy?.version === 1 && typeof policy.enabled === 'boolean'
    && Object.keys(policy).every(key => ['version', 'enabled', ...fields].includes(key)));
}

function readOutreach(file) {
  const policy = read(file, emptyPolicy());
  validate(policy, ['bindings']);
  check(Array.isArray(policy.bindings) && policy.bindings.every(key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))
    && new Set(policy.bindings).size === policy.bindings.length);
  return policy;
}

function eligibleBindings(dir) {
  const chat = read(join(dir, 'chat-policy.json'));
  validate(chat, ['allowlist', 'dailyReplyLimit', 'groupMentionNames']);
  normalizeMentionNames(chat.groupMentionNames);
  check(Array.isArray(chat.allowlist) && chat.allowlist.every(isStoredContactAuthorized)
    && new Set(chat.allowlist.map(c => c.id)).size === chat.allowlist.length);
  // The runtime owns the master switch default and also blocks interaction during settings changes.
  if (!readFriendInteractionsEnabled(dir) || !chat.enabled) return [];
  return chat.allowlist.filter(c => c.isGroup === false && typeof c.identityBinding === 'string'
    && hasStableConversationIdentity(c)).map(binding);
}

// The runtime checks bindings for video sharing. Only proactive chat also requires enabled.
function counts(policy) {
  return { video: policy.bindings.length, chat: policy.enabled ? policy.bindings.length : 0 };
}

export function contacts(root, args) {
  const [action] = args;
  check(!args.length || (args.length === 1 && ['--bind', '--bind-and-chat', '--clear'].includes(action)),
    '用法为 contacts.mjs [--bind | --bind-and-chat | --clear]。省略参数只查看人数。');
  const dir = stateDirectory(root);
  const file = join(dir, 'friend-outreach-policy.json');
  if (!action) return { eligible: eligibleBindings(dir).length, ...counts(readOutreach(file)) };

  const release = acquireFriendInteractionDispatch(dir);
  try {
    readOutreach(file); // Never overwrite an unknown format, even when revoking.
    if (action === '--clear') {
      const policy = emptyPolicy();
      atomicJsonWrite(file, policy);
      return counts(policy);
    }
    return withJsonControlGuard(join(dir, 'chat-control.guard'), () => {
      const bindings = eligibleBindings(dir);
      check(bindings.length, '没有可绑定的好友。请检查好友互动、自动回复和已核对的单聊许可名单。');
      const policy = { version: 1, enabled: action === '--bind-and-chat', bindings };
      atomicJsonWrite(file, policy);
      return { eligible: bindings.length, ...counts(policy) };
    }, new PolicyError('聊天设置正在更新，请稍后重试。'));
  } finally {
    release();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(contacts(join(homedir(), '.dsh', 'douyin-browser'), process.argv.slice(2))));
  } catch (error) {
    // Filesystem and JSON parser errors may contain local paths or private data.
    console.error(error instanceof PolicyError ? error.message : '无法读取或更新授权。请检查本机配置，稍后重试。');
    process.exitCode = 1;
  }
}
