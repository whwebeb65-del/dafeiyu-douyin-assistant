import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {patchSingleReply} from './single-reply-patch.mjs';
import {patchPublicReplyService} from './public-reply-service-patch.mjs';
import {patchPublicReplyBrowser} from './public-reply-browser-patch.mjs';
import {patchPublicReplyHttp,patchPublicReplyUi} from './public-reply-ui-patch.mjs';

export function interactionPatch(seed,prior=new Map()) {
  const changes=new Map(prior);
  const transforms=[
    ['chat-service.mjs',patchSingleReply],
    ['comment-browser.mjs',patchPublicReplyBrowser],
    ['app.mjs',patchPublicReplyHttp],
    ['public/app.js',patchPublicReplyUi],
    ...['public-comment-agent.mjs','autonomous-watch.mjs','autonomous-comments.mjs']
      .map(file=>[file,source=>patchPublicReplyService(file,source)])
  ];
  for(const [file,transform] of transforms) {
    const location=join(seed,file);
    const source=(changes.get(location)??readFileSync(location,'utf8')).toString('utf8');
    const updated=transform(source);
    assert(typeof updated==='string' && updated.length>0 && updated!==source,'Missing interaction changes in '+file);
    changes.set(location,updated);
  }
  return changes;
}
