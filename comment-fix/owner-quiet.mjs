export const quietMs = 5 * 60_000;
export const ownerQuiet = (mark, now = Date.now()) => Number.isFinite(mark?.ownerQuietUntil) && mark.ownerQuietUntil > now;

function platformTime(m) {
  if (m.identitySource === 'api-message-id' && m.apiServerMessageBound === true &&
      m.serverConfirmed === true && m.timestampMs === Date.parse(m.createdAt)) return m.timestampMs;
  if (m.identitySource === 'dom-message-id' && m.nativeServerMessageBound === true) return Date.parse(m.nativeCreatedAt);
  return NaN; // A display timestamp may have been inherited from a neighbouring bubble.
}

export function observeOwner(mark, id, messages, outbound, now = Date.now()) {
  const previous = Number.isFinite(mark.ownerQuietUntil) ? mark.ownerQuietUntil : 0;
  let until = previous;
  const seen = new Set(mark.seen || []);
  const observed = new Set(mark.ownerObserved || []);
  let confirmed;
  for (const m of messages) {
    if (m.sender !== 'outgoing' || m.direction && m.direction !== 'outgoing' || !m.id ||
        m.failed || m.pending || m.serverConfirmed === false || m.sent === false || m.nonReplyableNotice ||
        ['recalled','withdrawn','system','system-notice'].includes(m.kind || m.type)) continue;
    const sent = platformTime(m);
    const timed = Number.isFinite(sent) && sent <= now;
    if (timed ? sent + quietMs <= now :
        m.arrivalClassification !== 'new-tail' || seen.has(m.id) || observed.has(m.id)) continue;
    // Match the exact receipt, never a similar text or a nearby send time.
    if (!confirmed) {
      const receipts = outbound.history(id);
      confirmed = new Set(receipts.filter(r => r.confirmed === true && r.recipientId === id).map(r => r.messageId));
      for (const item of mark.unanswered || []) {
        const proof = item.autoHandledProof;
        if (proof?.confirmed && ['uncertain-matching-native-outgoing','confirmed-platform-reply'].includes(proof.method))
          confirmed.add(proof.messageId);
      }
    }
    if (confirmed.has(m.id)) continue;
    if (!timed) observed.add(m.id);
    until = Math.max(until, (timed ? sent : now) + quietMs);
  }
  if (observed.size) mark.ownerObserved = [...observed].slice(-64);
  if (until > now) mark.ownerQuietUntil = until;
  else delete mark.ownerQuietUntil;
  return until > previous;
}

// A single scan can contain A (incoming), a manual answer and B (incoming).
// Only B can still require an answer. Never change order or grant eligibility.
export function afterOutgoing(incoming, messages) {
  const last = messages.findLastIndex(m => m.sender === 'outgoing');
  if (last < 0) return incoming;
  const tail = new Set(messages.slice(last + 1).map(m => m.id));
  return incoming.filter(m => tail.has(m.id));
}

// Distinguish a persistent failure to switch chats from a single updating row.
// Accumulate only consecutive failures from separate authorized conversations.
export function snapshotStage(message) {
  if (/会话列表仍在更新|会话列表正在更新|会话列表正在重绘/.test(message)) return 'list';
  if (/会话导航|会话列表暂时被聊天层遮挡|会话列表仍在切换/.test(message)) return 'navigation';
  if (/会话头部/.test(message)) return 'header';
  if (/消息列表正在更新/.test(message)) return 'messages';
  return 'unknown';
}

export function needsListRecovery(service, id, stage, now = Date.now()) {
  if (!['list','navigation'].includes(stage) || now < (service.listRetryAt || 0)) return false;
  const streak = service.listFailures;
  if (!streak || now - streak.at > 120_000) service.listFailures = {at:now, ids:new Set()};
  service.listFailures.ids.add(id);
  if (service.listFailures.ids.size < 3) return false;
  service.listFailures = null;
  service.listRetryAt = now + 120_000;
  return true;
}

// No page reload, tab replacement or conversation click. Returning to the
// list and scrolling are only permitted on the existing managed chat page.
export async function recoverList(browser, signal, authorize) {
  await browser.assertAutomaticPrepareSafe(signal, authorize, false);
  return browser.withPage(async page => {
    const ready = async () => {
      signal.throwIfAborted();
      authorize();
      if (await browser.isForeground(page)) return false;
      return page.evaluate(() => {
        if (location.origin !== 'https://www.douyin.com' || !/^deepseek-douyin-(api|dsh)-chat$/.test(window.name)
            || (document.visibilityState === 'visible' && document.hasFocus())) return false;
        const panels = document.querySelectorAll('[data-e2e="im-dialog"]');
        if (panels.length !== 1 || !panels[0].querySelector('[data-e2e="conversation-item"]')) return false;
        return ![...panels[0].querySelectorAll('[contenteditable=true],input,textarea')].some(e =>
          e.files?.length || e.querySelector('img,video,audio,[data-slate-void=true]') ||
          String(e.value ?? e.textContent ?? '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'').trim());
      });
    };
    if (!await ready()) return false;
    const flags = await browser.dialog(page, signal);
    if (flags.blocked || !await ready()) return false;
    await browser.returnToConversationList(page, signal);
    if (!await ready()) return false;
    const moved = await page.evaluate(() => {
      const lists = document.querySelectorAll('[data-e2e="im-dialog"] :is([data-e2e="conversation-list"],[class*="conversationConversationListwrapper"])');
      if (lists.length !== 1 || !lists[0].querySelector('[data-e2e="conversation-item"]')) return false;
      lists[0].scrollTop = 0;
      return true;
    });
    if (!moved || !await ready()) return false;
    const result = await browser.contactList(page, signal);
    return !result.blocked && result.contacts?.length > 0;
  }, {signal,launch:false,create:false});
}
