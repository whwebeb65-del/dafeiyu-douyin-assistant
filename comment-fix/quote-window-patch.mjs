import assert from 'node:assert/strict';

// Douyin unloads old rows when several new bubbles push the target out of
// the mounted list. Expand the history in the dedicated background chat,
// retaining the newest DOM row. No missing IDs are reconstructed.
async function quoteViewport(page,signal,expand){
  const list=page.locator('[data-e2e="im-dialog"] .messageMessageListlist');
  if(await list.count()!==1)return;
  const move=async ratio=>{
    stop(signal);
    const moved=await list.evaluate((e,amount)=>{
      if(getComputedStyle(e).flexDirection!=='column-reverse')return false;
      const before=e.scrollTop;
      e.scrollTop=-Math.min(820,Math.floor(e.clientHeight*amount));
      return Math.abs(e.scrollTop-before)>1;
    },ratio);
    if(moved)await page.waitForTimeout(570);
  };
  if(!expand){await move(0);return;}
  await page.waitForTimeout(320);
  for(const size of [1.04,.65,.3,0]){
    await move(size);
    if(await list.locator('[data-index="0"]').count())return;
  }
}

function edit(s,a,b){
  assert.equal(s.split(a).length,2,'Unexpected quoted window anchor '+a.slice(0,55));
  return s.replace(a,()=>b);
}
export function windowBrowser(s){
  // An initial scroll animation can close the popover on its own. Only
  // reopen a menu which vanished before any "reply" or send action.
  s=edit(s,"        if(await bound('menu') && await reply.count()===1)break;",
    "        if(await bound('menu') && await reply.count()===1){\n"+
    "          await page.waitForTimeout(400);stop(signal);\n"+
    "          if(await bound('menu') && await reply.count()===1)break;\n"+
    "        }");
  s=edit(s,"    await page.waitForTimeout(250);stop(signal);\n    if(await reply.count()!==1",
    "    stop(signal);\n    if(await reply.count()!==1");
  s=edit(s,'export class ChatBrowser {',quoteViewport.toString()+'\n\nexport class ChatBrowser {');
  s=edit(s,'async readConversation(recipientId, { allowed = false, signal,','async readConversation(recipientId, { allowed = false, quoteWindow = false, signal,');
  const read='      let raw, messages;\n      for (let attempt = 0; attempt < 2; attempt += 1) {';
  s=edit(s,read,'      if(quoteWindow && contact.isGroup===false && backgroundOnly)await quoteViewport(page,signal,true);\n'+read);
  const stable='        raw = await this.stableConversation(page, contact, signal, { weak });';
  s=edit(s,stable,stable+"\n        if(quoteWindow && contact.isGroup===false && backgroundOnly && attempt===0){\n"+
     "          await quoteViewport(page,signal,true);\n          raw=await this.stableConversation(page,contact,signal,{weak});\n        }");
  const send='      const matches = value => weak ? sameWeakConversation(value, contact) : sameConversationIdentity(value, contact);';
  const at=s.indexOf('  sendMessage(recipientId, message, {');
  assert(at>0);
  s=s.slice(0,at)+edit(s.slice(at),send,send+'\n      if(quoteTarget && contact.isGroup===false && backgroundOnly)await quoteViewport(page,signal,true);');
  const after="        failureStage = 'readback';\n        const beforeIds = new Set(expected), sentCandidates = new Map();";
  s=edit(s,after,"        if(quoteTarget && backgroundOnly)await quoteViewport(page,signal,false).catch(()=>{});\n"+after);
  return s;
}

export function windowService(s){
  const poll='          const snapshot = await this.browser.readConversation(contact.id, { allowed: true, signal, weak:';
  const reads=s.split(poll);
  assert.equal(reads.length,3);
  s=reads[0]+poll+reads[1]+poll.replace('signal, weak:',"signal, quoteWindow:contact.isGroup===false && this.autoRecords(mark).some(r=>r.quotedBatch), weak:")+reads[2];
  const check='        const current = await this.browser.readConversation(contact.id, { allowed: true, signal, weak:';
  s=edit(s,check,check.replace('signal, weak:',"signal, quoteWindow:mark.pending?.quotedReply===true, weak:"));
  // A previously resolved unavailable share can scroll out. Its absence only
  // matters if it is the current target. If present, its ID must still agree.
  const old='latest.some(old=>old.unavailableWorkId && !messages.some(m=>m.id===old.id &&';
  s=edit(s,old,'latest.some(old=>old.unavailableWorkId && (old.id===quoteTarget.id || messages.some(x=>x.id===old.id)) && !messages.some(m=>m.id===old.id &&');
  return s;
}
