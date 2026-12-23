import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// In-page helpers are embedded into the 1.5.0 reader. Only ignore a paused,
// explicitly identified preload at the viewport edge, never another main player.
function clippedPreload(player, id) {
  if (active !== expectedVideoId || !id || id === active) return false;
  const card = player.closest('[data-e2e="feed-video"]');
  if (!card || card.closest('[data-e2e="feed-active-video"]') || card.getAttribute('data-e2e-vid') !== id ||
      ['data-video-id','data-aweme-id','data-e2e-aweme-id'].some(k => card.hasAttribute(k) && card.getAttribute(k) !== id)) return false;
  const mains = [...document.querySelectorAll('[data-e2e="feed-active-video"] [data-e2e="player-container"] video')]
    .filter(v => visible(v) && !v.closest(privateArea + ',[data-e2e="comment-item"],[data-e2e="comment-list"]'));
  if (mains.length !== 1 || mains[0].readyState < 2 ||
      !mains[0].closest('[data-e2e="player-container"]').classList.contains('video_' + active)) return false;
  const area = r => (Math.min(r.right, innerWidth) - Math.max(0, r.left)) *
                    (Math.min(r.bottom, innerHeight) - Math.max(0, r.top));
  const mainArea = area(mains[0].getBoundingClientRect());
  return [...player.querySelectorAll('video')].filter(visible).every(v => {
    const r = v.getBoundingClientRect();
    const height = Math.min(r.bottom,innerHeight) - Math.max(0,r.top);
    return v.paused && (r.top < 0 || r.bottom > innerHeight) &&
      height <= Math.min(64, r.height * 0.1) && area(r) <= mainArea * 0.1;
  });
}

// Reject ambiguous reads before typing. A mounted empty list can have zero
// height. A missing, hidden, unrelated or still loading list cannot be empty.
function receiptPanel() {
  const selector = '.comment-mainContent,[data-e2e="comment-list"]';
  const panels = [...document.querySelectorAll(selector)].filter(el => {
    if (el.closest(privateArea) || el.parentElement?.closest(selector)) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 24 || r.right <= 0 || r.left >= innerWidth || r.top >= innerHeight || r.bottom < 0) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0) return false;
    }
    return r.height > 0 || !el.querySelector('[data-e2e="comment-item"]');
  });
  if (panels.length !== 1) return null;
  const panel = panels[0];
  if (panel.closest('[data-e2e="feed-video"],[aria-busy="true"]') ||
      panel.querySelector('[aria-busy="true"],[data-e2e="comment-loading"]')) return null;
  for (let node = panel; node; node = node.parentElement) {
    if (['data-video-id','data-aweme-id','data-e2e-vid','data-e2e-aweme-id']
      .some(k => node.hasAttribute(k) && node.getAttribute(k) !== expectedVideoId)) return null;
  }
  return panel;
}

// A sent editor can collapse back to a placeholder. Only accept that exact
// empty state inside the original live composer. Never reopen it to check.
function emptyAfterDispatch(scope, {expectedVideoId, editors}) {
  if (!scope.isConnected || scope.closest('[data-e2e="im-dialog"],[data-e2e="comment-item"],[data-e2e="comment-list"],[data-e2e="danmaku-container"]')) return false;
  for (let el = scope; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0 ||
        ['data-video-id','data-aweme-id','data-e2e-vid'].some(k => el.hasAttribute(k) && el.getAttribute(k) !== expectedVideoId)) return false;
  }
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  if (!visible(scope) || scope.querySelector('[data-e2e="comment-reply-target"],.PPsJmqBy') ||
      [...scope.querySelectorAll('input[type="file"]')].some(el => el.files?.length || el.value)) return false;
  const inputs = [...scope.querySelectorAll('[contenteditable="true"],textarea,input:not([type="file"])')];
  const current = [...document.querySelectorAll(editors)].filter(visible);
  const clean = text => (text ?? '').replace(/[\u200B-\u200F\uFEFF]/g,'').trim();
  if (inputs.length) {
    const el = inputs[0];
    return inputs.length === 1 && current.length === 1 && current[0] === el &&
      !/^回复\s*[@＠]/.test(el.getAttribute('aria-label') || '') &&
      !clean(el.value ?? el.textContent) && !el.querySelector('img,video,audio,a,[data-slate-void="true"]');
  }
  const placeholder = scope.querySelector('span.RXtfhfhu');
  return !current.length && scope.matches('.comment-input-inner-container') &&
    scope.querySelectorAll('span.RXtfhfhu').length === 1 && visible(placeholder) &&
    !scope.querySelector('img,video,audio,a,button,[role="button"],[data-slate-void="true"]') &&
    clean(placeholder.textContent) === '留下你的精彩评论吧' && clean(scope.textContent) === '留下你的精彩评论吧';
}

async function stableCommentWindow(page, input, check, signal) {
  const start = Date.now();
  let previous, snapshot;
  const ready = await waitCommentState(async () => {
    snapshot = await page.evaluate(readCommentDom, input);
    const ids = snapshot.rows.map(r => r.commentId);
    if (!snapshot.receiptReady || ids.length > 2000 || ids.some(id => !id) || new Set(ids).size !== ids.length) {
      previous = null;
      return false;
    }
    const key = JSON.stringify(ids);
    const same = previous === key;
    previous = key;
    return same && (ids.length > 0 || Date.now() - start >= 750);
  }, check, signal, 2400);
  if (!ready) throw Object.assign(new Error('评论列表或作品归属尚未核实，未填写或发布。'), {needsUserAction:true});
  return snapshot;
}

async function waitForReceipt(page, operation, text, ownProfileId, scope, checkSelf, signal) {
  const expectedVideoId = operation.videoId;
  const until = Date.now() + 6000;
  const known = new Set(operation.baseline.knownIds);
  let previous;
  for (let attempt = 0; attempt < 28 && Date.now() < until; attempt++) {
    stop(signal);
    assertVideo(await page.evaluate(readPageState), expectedVideoId);
    await checkSelf();
    const current = await page.evaluate(readCommentDom, {expectedVideoId, ownProfileId});
    const draftEmpty = await scope.evaluate(emptyAfterDispatch, {expectedVideoId, editors:EDITORS});
    await checkSelf();
    const ids = current.rows.map(r => r.commentId).filter(Boolean);
    const candidates = current.rows.filter(r => r.mine && r.text === text && !known.has(r.commentId));
    if (candidates.length > 1 || new Set(ids).size !== ids.length) return null;
    if (current.receiptReady && draftEmpty && previous) {
      const result = matchCommentReceiptBaseline(operation, {
        ownProfileId, snapshots:[previous, current], draftEmpty
      });
      if (['candidate-conflict','double-read-mismatch'].includes(result.reasonCode)) return null;
      if (result.confirmed) {
        assertVideo(await page.evaluate(readPageState), expectedVideoId);
        stop(signal);
        return result.commentId;
      }
    }
    previous = current.receiptReady && draftEmpty ? current : null;
    await waitForCommentTick(attempt < 5 ? 150 : 250, undefined, {signal});
  }
  return null;
}

export function patchReceiptReader(bytes) {
  assert.equal(digest(bytes),'2882a461bc38685f29b4157d7c5e0f8cc06d26753960963dd87592d5918a4f5b','Unexpected local comment reader');
  let source = bytes.toString('utf8');
  function edit(before, after) {
    assert.equal(source.split(before).length, 2, 'Unexpected comment reader: ' + before.slice(0,48));
    source = source.replace(before, () => after);
  }
  function section(start, end, replacement) {
    const i = source.indexOf(start), j = source.indexOf(end, i);
    assert(i > 0 && j > i);
    edit(source.slice(i,j), replacement);
  }
  edit('createCommentReceiptBaseline,createShareReceiptBaseline','createCommentReceiptBaseline,matchCommentReceiptBaseline,createShareReceiptBaseline');
  const marker = 'export function readCommentDom(input) {';
  edit(marker, [emptyAfterDispatch,stableCommentWindow,waitForReceipt,marker].join('\n\n'));
  const anchor = '  const pageVideoIds = new Set(active ? [active] : []);';
  edit(anchor, [clippedPreload,receiptPanel,anchor].join('\n'));
  edit('if (id) pageVideoIds.add(id);','if (id && !clippedPreload(player,id)) pageVideoIds.add(id);');
  edit('  const panels = discussion ?', [
    '  const receipt = !discussion && Boolean(trustedOwnProfileId);',
    '  const scope = receipt ? receiptPanel() : null;',
    '  if (receipt && (!scope || pageVideoIds.size !== 1 || location.origin !== "https://www.douyin.com")) return {rows:[]};',
    '  const panels = discussion ?'
  ].join('\n'));
  edit('  const rowSelector = detailed ?', '  const rowSelector = (detailed || receipt) ?');
  edit('  const result = [];\n  for (const row of (discussion ? panels[0] : document).querySelectorAll(rowSelector)) {', [
    '  const result = [];',
    '  for (const row of (discussion ? panels[0] : scope ?? document).querySelectorAll(rowSelector)) {',
    '    if (receipt && (row.matches(\'[data-e2e="comment-reply-item"]\') || row.hasAttribute("data-parent-comment-id"))) continue;',
  ].join('\n'));
  edit('    if (ancestorVideoId && ancestorVideoId !== expectedVideoId) continue;', [
    '    if (receipt) {',
    '      for (let el = row; el && el !== scope; el = el.parentElement) {',
    '        if (["data-video-id","data-aweme-id","data-e2e-vid"].some(k => el.hasAttribute(k) && el.getAttribute(k) !== expectedVideoId)) return {rows:[]};',
    '      }',
    '    }',
    '    if (ancestorVideoId && ancestorVideoId !== expectedVideoId) continue;'
  ].join('\n'));
  edit('    const mine = videoBound &&', [
    '    const authorConflict = authors.length > 1 || authors.length === 1 && !authorProfile ||',
    '      row.getAttribute("data-is-self") === "false" || row.getAttribute("data-author-is-self") === "false";',
    '    const mine = (!receipt || !authorConflict) && videoBound &&'
  ].join('\n'));
  edit('  return detailed ? { panelVisible: true, rows: result } : { rows: result };',
       '  if (receipt) return {receiptReady:true, rows:result};\n  return detailed ? { panelVisible: true, rows: result } : { rows: result };');

  edit('const before = await page.evaluate(readCommentDom, { expectedVideoId, ownProfileId });',
       'const before = await stableCommentWindow(page, {expectedVideoId,ownProfileId}, checkPage, signal);');
  edit('if (repeatsPublicDiscussion(text, discussion.rows.map(row => row.text)))',
       'if (before.rows.some(row => row.text === text) || repeatsPublicDiscussion(text, before.rows.map(row => row.text)) || repeatsPublicDiscussion(text, discussion.rows.map(row => row.text)))');
  section('        operation.baseline = createCommentReceiptBaseline(', '        let monitoring = true,', '        let receiptScope;\n');
  const authorize = "          await authorized('before-click');";
  edit(authorize, [
    '          const finalRead = await page.evaluate(readCommentDom, {expectedVideoId,ownProfileId});',
    '          if (!finalRead.receiptReady || finalRead.rows.some(r => r.text === text) ||',
    '              new Set(finalRead.rows.map(r => r.commentId)).size !== finalRead.rows.length ||',
    '              repeatsPublicDiscussion(text,finalRead.rows.map(r => r.text)))',
    '            throw new Error("评论区已变化或出现相同内容，保留草稿，未点击发布。");',
    '          const rows = [...new Map([...before.rows,...finalRead.rows].map(r => [r.commentId,r])).values()];',
    '          operation.baseline = createCommentReceiptBaseline(operation,{rows,ownProfileId,text});',
    '          receiptScope = await root.elementHandle({timeout:1000});',
    '          await check();',
    "          if (await inputDispatched()) { dispatched = true; throw new Error('已发生发布输入，未重复操作。'); }",
    authorize
  ].join('\n'));
  section('          monitoring = false; clearInterval(timer); let previousId;', "          this.record({ ...operation, status: 'uncertain'", [
    '          monitoring = false; clearInterval(timer);',
    '          const commentId = await waitForReceipt(page, operation, text, ownProfileId, receiptScope, checkSelf, signal);',
    '          if (commentId) {',
    "            this.record({...operation, status:'confirmed', completedAt:new Date().toISOString(), commentId});",
    '            return {confirmed:true,deliveryUncertain:false,operationId:operation.operationId,videoId:expectedVideoId,commentId};',
    '          }',''
  ].join('\n'));
  edit('await submitPointer?.close();','await receiptScope?.dispose().catch(()=>{}); await submitPointer?.close();');
  return source;
}

// The local React component only displays state already returned by /api/comments/state.
// Selecting the URL has no network or clipboard side effects.
function ReviewDetails({operation, recent}) {
  const {videoId,operationId,startedAt} = operation;
  const matches = Array.isArray(recent) ? recent.filter(row =>
    row.operationId === operationId && row.videoId === videoId && row.startedAt === startedAt) : [];
  const text = matches.length === 1 && typeof matches[0].text === 'string' ? matches[0].text : '';
  const time = Number.isFinite(Date.parse(startedAt)) ?
    new Date(startedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) + '（北京时间）' : '时间待核实';
  const link = typeof videoId === 'string' && /^\d{1,64}$/.test(videoId) ? 'https://www.douyin.com/video/' + videoId : null;
  return pe.jsxs('div',{style:{minWidth:0,overflowWrap:'anywhere'},children:[
    pe.jsx('p',{style:{userSelect:'text'},children:'作品 ' + videoId}),
    pe.jsx('p',{className:'muted',children:time}),
    pe.jsx('p',{style:{whiteSpace:'pre-wrap',userSelect:'text'},children:text ? '拟发评论「' + text + '」' : '请在评论记录中核对原文。'}),
    link && pe.jsxs('label',{className:'field',children:[
      pe.jsx('span',{children:'原作品链接（点击全选）'}),
      pe.jsx('input',{'aria-label':'原作品链接',readOnly:true,value:link,style:{width:'100%',minWidth:0,boxSizing:'border-box'},
        onFocus:event=>event.currentTarget.select(),onClick:event=>event.currentTarget.select()})
    ]}),
    pe.jsx('p',{className:'muted',children:'请用发布时的账号核对原作品和本人评论。暂时看不到评论时，保留待核对状态。助手不会重发。'})
  ]});
}

export function patchReviewCard(bytes) {
  assert.equal(digest(bytes),'dc0b8d7be8c2fbc04748cc229046316132e88d2ca2ac4a3e2919b497d8296084','Unexpected 1.5.0 UI');
  const source = bytes.toString('utf8');
  const start = source.indexOf('function Vf({state:e,reactions:n,');
  const row = source.indexOf('(e?.needsReview||[]).map(m=>',start);
  const message = source.indexOf('(0,pe.jsxs)("p",{children:[',row);
  const buttons = source.indexOf('o.has(m.operationId)?', message);
  assert(start > 0 && row > start && message > row && buttons > message && buttons - message < 300 &&
    source.slice(message,buttons).includes('m.videoId') && !source.includes('function ReviewDetails('));
  return source.slice(0,start) + ReviewDetails.toString() + '\n' + source.slice(start,message) +
    '(0,pe.jsx)(ReviewDetails,{operation:m,recent:e.recent}),' + source.slice(buttons);
}
