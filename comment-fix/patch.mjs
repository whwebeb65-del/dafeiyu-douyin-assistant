import { createHash } from 'node:crypto';

// These functions also run in the page. Never infer the active work from a nearby feed item.
function activeFeedId() {
  const feeds = [...document.querySelectorAll('[data-e2e="feed-active-video"]')].filter(item =>
    !item.closest('[data-e2e="im-dialog"],[data-e2e="conversation-item"],[data-e2e="comment-item"],[data-e2e="danmaku-container"]')
    && [...item.querySelectorAll('video')].some(visible));
  if (!feeds.length) return null;
  if (feeds.length !== 1) return false;
  const id = feeds[0].getAttribute('data-e2e-vid');
  if (!id) return null;
  if (location.origin !== 'https://www.douyin.com' || !/^\d{1,64}$/.test(id)) return false;
  return ['data-video-id', 'data-aweme-id', 'data-e2e-aweme-id'].every(name =>
    !feeds[0].hasAttribute(name) || feeds[0].getAttribute(name) === id) ? id : false;
}

async function openFeedComments(page, expectedVideoId, check, signal) {
  stop(signal);
  await check();
  if (!/^\d{1,64}$/.test(expectedVideoId)) throw new Error('评论作品编号无效。');
  const feed = page.locator('[data-e2e="feed-active-video"][data-e2e-vid]');
  if (!await feed.count()) return false;
  const trigger = feed.locator('[data-e2e="feed-comment-icon"]').filter({ visible: true });
  const status = () => page.evaluate(({expected, editors}) => {
    const visible = node => {
      const r = node.getBoundingClientRect(), s = getComputedStyle(node);
      if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && s.visibility === 'visible')) return false;
      for (let n = node; n; n = n.parentElement) if (Number(getComputedStyle(n).opacity) === 0) return false;
      return true;
    };
    // ACTIVE_FEED_ID
    const matching = document.querySelectorAll('[data-e2e="feed-active-video"][data-e2e-vid]');
    if (activeFeedId() !== expected || matching.length !== 1 || matching[0].getAttribute('data-e2e-vid') !== expected) return 'unsafe';
    const hits = node => {
      const r = node.getBoundingClientRect();
      return visible(node) && r.width > 24 && r.height > 8 && node.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
    };
    const excluded = '[data-e2e="im-dialog"],[data-e2e="conversation-item"],[data-e2e="danmaku-container"],[data-e2e="comment-item"],[data-e2e="comment-list"]';
    const boxes = [...document.querySelectorAll('.comment-input-inner-container,' + editors)].filter(e => !e.closest(excluded));
    if (boxes.some(hits)) return 'open';
    // Douyin can keep a clipped, 10 px wide composer attached after closing the drawer.
    if (boxes.some(n => visible(n) && n.getBoundingClientRect().width > 24) ||
        [...document.querySelectorAll('.comment-mainContent,[data-e2e="comment-list"]')].some(hits)) return 'busy';
    const icons = [...matching[0].querySelectorAll('[data-e2e="feed-comment-icon"]')].filter(visible);
    const icon = icons[0];
    if (icons.length !== 1 || !hits(icon) || icon.closest(excluded + ',a,[contenteditable],[aria-disabled="true"],[disabled],[data-e2e="comment-post"],[data-e2e="comment-submit"]') ||
        icon.querySelector('a,button,input,textarea,[contenteditable]')) return 'unsafe';
    return 'closed';
  }, {expected: expectedVideoId, editors: EDITORS});
  const first = await status();
  if (first === 'unsafe') throw new Error('推荐页作品或评论入口无法唯一核对，未操作。');
  if (first === 'open') return true;
  if (first === 'closed') {
    await check();
    if (await status() === 'closed') {
      // Pin the locator itself to the expected video across any Playwright retries.
      const button = page.locator('[data-e2e="feed-active-video"][data-e2e-vid="' + expectedVideoId + '"] [data-e2e="feed-comment-icon"]').filter({visible:true});
      if (await trigger.count() !== 1 || await button.count() !== 1) throw new Error('推荐页评论入口已改变，未操作。');
      stop(signal);
      await button.click({timeout:1800});
    }
  }
  let stable = 0;
  const ready = await waitCommentState(async () => {
    const state = await status();
    if (state === 'unsafe') throw new Error('推荐页作品或评论入口已改变，未继续。');
    stable = state === 'open' ? stable + 1 : 0;
    return stable >= 3;
  }, check, signal, 3200);
  if (!ready) throw Object.assign(new Error('评论区未能展开或不可评论，未填写。'), {needsUserAction:true});
  await check();
  return true;
}

export function patch(original) {
  if (createHash('sha256').update(original).digest('hex') !== 'ac5364e4dd845eb2da7177ce5baf500888f230a2d2f4ebe1890821a19e14fecd') throw Error('Only Dafeiyu 1.5.0 is supported');
  let source = original.toString('utf8');
  function replace(needle, value) {
    if (source.split(needle).length !== 2) throw Error('Unexpected source: ' + needle);
    source = source.replace(needle, () => value);
  }
  const helper = activeFeedId.toString();
  const fn = 'async function activateCommentEditor(page, expectedVideoId, check, signal) {';
  replace(fn, openFeedComments.toString().replace('// ACTIVE_FEED_ID', helper) + '\n\n' + fn +
    '\n  await openFeedComments(page, expectedVideoId, check, signal);');
  replace('if (!current.panelVisible) {','if (!current.panelVisible && !await openFeedComments(page, videoId, check, signal)) {');
  replace('return routeId === input.expectedVideoId || candidates[0]?.id === input.expectedVideoId;',
    helper + '\n        const active = activeFeedId();\n        if (active !== null && active !== input.expectedVideoId) return false;\n        return routeId === input.expectedVideoId || candidates[0]?.id === input.expectedVideoId || active === input.expectedVideoId;');
  replace('const pageVideoIds = new Set();', helper + '\n  const active = activeFeedId();\n  if (active !== null && active !== expectedVideoId) return { rows: [] };\n  const pageVideoIds = new Set(active ? [active] : []);');
  return source;
}

// Public comments have their own system prompt, separate from private replies.
function isNaturalShortComment(text) {
  const chars = [...text.trim()];
  if (chars.length > 30 || chars.length < 2) return false;
  if (/结合.{0,5}(几帧|画面|来看)|从.{0,6}(画面|镜头|采样|截图|帧).{0,4}(看|判断)|这几帧|采样画面|画面只给|画面中|给到的画面|视频中|标题却|因果还缺|引发深思|值得深思|不禁让人|淋漓尽致|生动地?展现|深刻地?揭示|体现了|展现了|突出了|充分说明|细节拉满|氛围感拉满|作为.{0,5}(AI|助手)|[；：]|不仅.+还|不是.+而是/iu.test(text)) return false;
  if (/^(?:太棒了|学到了|绝了|真不错|好看|说得好|支持|精彩|笑死我了|哈哈+|666+)[\s\p{P}\p{Extended_Pictographic}]*$/u.test(text)) return false;
  return !/[。！？!?][^。！？!?…\s]/u.test(text);
}

export function patchCommentAgent(original) {
  if (createHash('sha256').update(original).digest('hex') !== '2a0647cca31072e24a56d3d1a3fac54cbd216485f9b39e87cdee83a7b00ad295') throw Error('Unexpected comment model version');
  const base = original.toString('utf8');
  const style = [
    '语气像在评论区顺口接一句话。只挑一个具体的小动作、一句有意思的字幕或一个反差，说第一反应，偶尔问个真想知道的问题。',
    '通常 6 到 18 个字，最多 30 字。只写一句，可以省略主语和句号，语气词、笑声和表情按内容自然使用，不要每条都问问题或玩梗。',
    '不复述剧情，不做镜头分析，不评价叙事手法，不讲道理，不上价值，不总结。不要用“这几帧”“从画面看”“视频中”“标题却”“展现了”“细节拉满”等套话。不要提采样或模型。不要套用统一开头。',
    '例如猫把爪子偷偷缩回去，可以说“爪子收得倒挺快”，两个人相互推门可以说“这门到底谁来开啊”。只学语气，不复用例句。不够确定或没意思就返回空值。'
  ].join('\n');
  const before='export const PUBLIC_COMMENT_PROMPT = ';
  const marker='输出一个 JSON 对象，格式';
  const post='if (text && repeatsPublicDiscussion(text, excerpts))';
  for (const key of [before,marker,post,'最多200字']) if (base.split(key).length!==2) throw Error('Unexpected comment generation code');
  return base.replace(before,()=>isNaturalShortComment.toString()+'\n\n'+before)
    .replace(marker,()=>style+'\n'+marker)
    .replace('最多200字','最多30字')
    .replace(post,()=> "if (text && !isNaturalShortComment(text)) return { text: null, code: 'COMMENT_STYLE_SKIPPED', usage: result.usage || {} };\n      "+post);
}

// A clipped preloaded card can inherit an unrelated link from the whole feed.
// Limit each lookup to its own card; keep all geometric, login and event checks.
export function patchSwitch(original) {
  if (createHash('sha256').update(original).digest('hex') !== '64e855f349b5791c28119512c78876e668fd02efd5622d50bb3eaced69a1be7b') throw Error('Unexpected browser version');
  const base = original.toString('utf8');
  const i = base.indexOf('const inspectSwitchInput=');
  const j = base.indexOf("if(action==='read')return currentIdentity();",i);
  if (i<0 || j<i) throw Error('Unknown switch guard');
  let guard=base.slice(i,j);
  const anchor = 'let root=active;';
  const locator = 'const id=playerId&&activeId&&playerId!==activeId?null:';
  const check = 'if(matches.length!==1||matches[0].video.readyState<2)return null;';
  for (const key of [anchor,locator,check]) if (guard.split(key).length!==2) throw Error('Unexpected video lookup');
  guard=guard.replace(anchor,()=>[
    'const card=video.closest(\'[data-e2e="feed-active-video"],[data-e2e="feed-video"],[data-e2e="feed-live"],[data-e2e="feed-live-card"]\');',
    '          const commentMedia=video.closest(\'[data-e2e="comment-item"],[data-e2e="comment-reply-item"]\');',
    '          let root=commentMedia||card||active;'
  ].join('\n'));
  const priorLine=guard.slice(guard.indexOf(locator),guard.indexOf('\n',guard.indexOf(locator)));
  guard=guard.replace(priorLine,()=>[
    'const declared=commentMedia?null:card?.getAttribute("data-e2e-vid");',
    '          const boundActive=commentMedia?null:activeId;',
    '          const ids=[playerId,boundActive,declared].filter(Boolean);',
    '          const conflict=new Set(ids).size>1||ids.some(x=>!/^\\d{1,64}$/.test(x));',
    '          const scopedLink=[...(root?.querySelectorAll("a[href]")||[])].filter(link=>visible(link)&&!link.closest(privateArea)&&!link.closest(\'[data-e2e="comment-list"],[data-e2e="comment-item"]\')).map(link=>workId(link.href)).find(Boolean);',
    '          const id=conflict?null:playerId||boundActive||declared||scopedLink||(!card&&!commentMedia?workId(location.href):null);'
  ].join('\n'));
  guard=guard.replace('return{video,id:typeof id', 'return{video,conflict,id:typeof id');
  guard=guard.replace(check,()=>check+'\n'+[
    '            if(candidates.some(item=>item.conflict))return null;',
    '            const main=matches[0].video;',
    '            if(main.closest(\'[data-e2e="comment-item"],[data-e2e="comment-reply-item"],[data-e2e="comment-list"]\'))return null;',
    '            const activeCards=[...new Set(candidates.map(item=>item.video.closest(\'[data-e2e="feed-active-video"]\')).filter(Boolean))];',
    '            if(activeCards.length>1||activeCards.length===1&&!activeCards[0].contains(main))return null;',
    '            if(candidates.length>1&&activeCards.length===1){',
    '              const owner=activeCards[0],vid=owner.getAttribute("data-e2e-vid");',
    '              if(vid&&vid!==wanted)return null;',
    '              for(const item of candidates){',
    '                if(item===matches[0])continue;',
    '                const el=item.video;',
    '                const secondary=el.closest(\'[data-e2e="feed-video"],[data-e2e="feed-live"],[data-e2e="feed-live-card"],[data-e2e="comment-item"],[data-e2e="comment-reply-item"]\');',
    '                if(secondary&&(!el.paused&&el.readyState>=2||item.area>matches[0].area*0.25))return null;',
    '              }',
    '            }'
  ].join('\n'));
  return base.slice(0,i)+guard+base.slice(j);
}

// The virtualized list updates the scroll position before it mounts the new
// conversation rows. Read no messages and perform no clicks during this wait.
async function waitForChatViewport(page, origin, target, signal, deadline, initial = false) {
  const fail = () => Object.assign(new Error('会话列表仍在更新，等待下一次可靠检查。'), { code: 'CHAT_SNAPSHOT_CHANGED' });
  let previous = null;
  const until = Math.min(deadline, Date.now() + 4500);
  while (Date.now() < until) {
    stop(signal);
    const state = await page.evaluate(({selector, index, target}) => {
      const list = document.querySelectorAll(selector)[index];
      if (!list || !list.isConnected || !list.closest('[data-e2e="im-dialog"]') || list.clientHeight < 1) return null;
      const max = Math.max(0, list.scrollHeight - list.clientHeight);
      if (Math.abs(list.scrollTop - Math.max(0, Math.min(target,max))) > 2) return null;
      const top = list.getBoundingClientRect().top + list.clientTop;
      const bottom = top + list.clientHeight;
      const rows = [...list.querySelectorAll('[data-e2e="conversation-item"]')];
      if (!rows.length) return null;
      const layout = [];
      let edge = top;
      for (const row of rows) {
        const r = row.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.bottom <= top || r.top >= bottom) continue;
        if (max > 1 && r.top > edge + 10) return null;
        const name = row.querySelector('.conversationConversationItemtitle,[data-e2e="conversation-name"]');
        if (!name?.textContent?.trim()) return null;
        layout.push([Math.round(r.top - top), Math.round(r.height), name.textContent.trim(),
          row.getAttribute('data-conversation-id') || row.getAttribute('data-conversation-short-id')]);
        edge = Math.max(edge, r.bottom);
      }
      if (!layout.length || max > 1 && edge < bottom - 10) return null;
      return JSON.stringify([list.scrollHeight, list.clientHeight, Math.round(list.scrollTop), layout]);
    }, {selector:origin.selector, index:origin.index, target});
    stop(signal);
    // A pre-existing page can be read immediately if its viewport is filled.
    // For scrolling (or a redraw already in progress), require two equal samples.
    if (state && (initial || previous === state)) return;
    initial = false;
    previous = state;
    await page.waitForTimeout(95);
  }
  stop(signal);
  throw fail();
}

export function patchChatContacts(original) {
  if (createHash('sha256').update(original).digest('hex') !== 'e93a40b1ab1affcf9a72ac24846dd7aa36c6fc005b22aa551f46c4c9551b7952') {
    throw new Error('Unexpected 1.5.0 chat browser source');
  }
  let source=original.toString('utf8');
  const replaceOnce=(before,after)=>{
    if(source.split(before).length!==2)throw new Error('Unexpected chat browser method: '+before);
    source=source.replace(before,()=>after);
  };
  const marker='export class ChatBrowser {';
  replaceOnce(marker,waitForChatViewport.toString()+'\n\n'+marker);
  const begin='    await capture();\n    const origin = await page.evaluate(readConversationListDom);';
  replaceOnce(begin,[
    '    const origin = await page.evaluate(readConversationListDom);',
    '    if (origin && origin.scrollHeight > origin.clientHeight + 1) await waitForChatViewport(page, origin, origin.scrollTop, signal, started + 30000, true);',
    '    await capture();'
  ].join('\n'));
  const fixed='      await page.waitForTimeout(150); stop(signal);\n    };\n    try {\n      if (origin && (enumerate || locateId && !found)) {';
  replaceOnce('    const scroll = async top => {', '    const scroll = async (top, restoring = false) => {');
  replaceOnce(fixed,fixed.replace('await page.waitForTimeout(150); stop(signal);','await waitForChatViewport(page, origin, top, signal, restoring ? Date.now()+4500 : started+30000);'));
  replaceOnce('await scroll(origin.scrollTop);','await scroll(origin.scrollTop, true);');
  // Preserve the original "locate" behavior: a successful lookup stays on the
  // target. A full enumeration restores the prior position before handing off.
  replaceOnce("if (attempt || enumerate || locateId) throw Object.assign(new Error('会话列表正在更新，稍后自动检查。'), { code: 'CHAT_CONTACT_LIST_CHANGED' });",
    "if (attempt || enumerate || locateId) throw Object.assign(new Error('会话列表正在更新，稍后自动检查。'), { code: locateId ? 'CHAT_SNAPSHOT_CHANGED' : 'CHAT_CONTACT_LIST_CHANGED' });");
  return source;
}
// Apply the same transport format to agent replies, direct sends and receipt checks.
// Do not normalize newlines in someone else's incoming texts or weaken draft ownership checks.
export function patchReplyFormatting(name,input) {
  let source=input.toString('utf8');
  function replaceExact(before,after,count=1) {
    if(source.split(before).length!==count+1)throw Error('Unexpected reply code in '+name+': '+before.slice(0,40));
    source=source.replaceAll(before,()=>after);
  }
  if(name==='chat-message'){
    if(source.includes('function normalizeReplyBreaks'))throw Error('Reply formatting already installed');
    source+="\n// Douyin folds blank lines inside a private-message bubble.\n"+
      "export function normalizeReplyBreaks(text) {\n"+
      "  return text.replace(/\\r\\n?/gu, '\\n').replace(/\\n(?:[ \\t]*\\n)+/gu, '\\n');\n}\n";
    replaceExact('message.text?.trim() === expectedText.trim()',
      "typeof message.text==='string' && normalizeReplyBreaks(message.text.trim()) === normalizeReplyBreaks(expectedText.trim())");
  } else if(name==='chat-agent'){
    replaceExact("import { chatMessageSummary } from './chat-message.mjs';",
      "import { chatMessageSummary, normalizeReplyBreaks } from './chat-message.mjs';");
    replaceExact("  return text;\n}\n\nconst PROMPT", "  return normalizeReplyBreaks(text);\n}\n\nconst PROMPT");
  } else if(name==='chat-browser'){
    replaceExact("compareMessageWatermark, checkPrivateVideoAccess } from './chat-message.mjs';",
      "compareMessageWatermark, checkPrivateVideoAccess, normalizeReplyBreaks } from './chat-message.mjs';");
    const guard="return Promise.reject(new TypeError('发送内容须为 1 到 1000 字的非空文字。'));";
    replaceExact(guard,guard+"\n    message = normalizeReplyBreaks(message.trim());");
    replaceExact("item.text === message.trim()", "typeof item.text==='string' && normalizeReplyBreaks(item.text) === message",2);
  } else throw Error('Unknown reply module '+name);
  return source;
}

