import assert from 'node:assert/strict';

// Apply after the quoted-reply service patch. A visible old batch may already
// have been answered manually, recalled, or duplicated by a recovery record.
// A lone arrival can join the queue for ordering, but only selectQuotedTarget
// can establish that a distinct, still answerable sibling really exists.
export function patchSingleReply(serviceSource) {
  let src=serviceSource.toString('utf8');
  function edit(anchor,value) {
    assert.equal(src.split(anchor).length,2,'Unexpected single-reply anchor '+anchor.slice(0,65));
    src=src.replace(anchor,()=>value);
  }
  edit('  if (incoming.length < 2 && !active) return false;',
    '  const multipleArrivals=new Set(incoming.map(message=>message.id)).size>1;\n'+
    '  if (!multipleArrivals && !active) return false;');
  edit('      quotedBatch, quotedTargetId:message.id,',
    '      ...(multipleArrivals ? {quotedBatch,quotedTargetId:message.id} : {}),');
  edit("    },'连续来信，按原消息逐条核对和引用回复。');",
    "    },multipleArrivals?'连续来信，按原消息逐条核对和引用回复。':'等待核对同一会话尚未答复的消息。');");
  edit("this.log('reply.quoted_queued',{recipientId:contact.id,count:incoming.length});",
    "this.log(incoming.length>1?'reply.quoted_queued':'reply.backlog_queued',{recipientId:contact.id,count:incoming.length});");
  return src;
}
