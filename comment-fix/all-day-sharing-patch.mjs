import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// Only omit the optional image detail field in the campus transport. Keep the
// original frames for local validation, other endpoints and follow-up requests.
function encodeModelRequest(config, body) {
  if (!isPrivateGateway(config.baseUrl)) return JSON.stringify(body);
  const messages = body.messages.map(message => {
    if (!Array.isArray(message.content)) return message;
    const content = message.content.map(part => {
      if (part?.type !== 'image_url' || !part.image_url?.detail) return part;
      const {detail, ...image_url} = part.image_url;
      return {...part, image_url};
    });
    return {...message, content};
  });
  return JSON.stringify({...body, messages});
}

export function allDaySharingPatch(seed) {
  const changes = new Map();
  function edit(name, before, after, count=1) {
    const file=join(seed,name+'.mjs');
    const source=changes.get(file) ?? readFileSync(file,'utf8');
    assert.equal(source.split(before).length,count+1,'Unexpected source in '+name+' at '+before.slice(0,55));
    changes.set(file,source.replaceAll(before,()=>after));
  }
  // Keep daytime() in nextOpening: all-day permission is for video cards only.
  edit('friend-outreach','  if(!daytime(now)) return off;','  // Video cards may be shared at any hour. Daily caps still use Shanghai time.');
  const anchor='export function normalizeApiConfig(value = {}) {';
  edit('api-agent',anchor,'export '+encodeModelRequest.toString()+'\n\n'+anchor);
  edit('chat-agent',"import { loadApiConfig, redact } from './api-agent.mjs';",
    "import { encodeModelRequest, loadApiConfig, redact } from './api-agent.mjs';");
  edit('public-comment-agent',"import { redact, watchDecisionMessages } from './api-agent.mjs?v=9';",
    "import { encodeModelRequest, redact, watchDecisionMessages } from './api-agent.mjs?v=9';");
  for(const name of ['api-agent','chat-agent','public-comment-agent']){
    edit(name,'body: JSON.stringify({ model: this.config.model,',
      'body: encodeModelRequest(this.config, { model: this.config.model,',name==='api-agent'?2:1);
  }
  return changes;
}
