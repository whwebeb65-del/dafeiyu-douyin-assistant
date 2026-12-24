import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {patchQuotedService} from './quoted-service-patch.mjs';
import {patchQuotedBrowser} from './quoted-browser-patch.mjs';
import {patchQuotedAgent} from './quoted-agent-patch.mjs';

// A full build has the preceding shared-reading changes in memory. An upgrade
// reads the same sources from the verified installation.
export function quotedRepliesPatch(seed,prior=new Map()) {
  const changes=new Map(prior);
  for(const [file,transform] of [
    ['chat-service.mjs',patchQuotedService],
    ['chat-browser.mjs',patchQuotedBrowser],
    ['chat-agent.mjs',patchQuotedAgent]
  ]) {
    const location=join(seed,file);
    const source=changes.get(location)??readFileSync(location,'utf8');
    const updated=transform(source);
    assert(typeof updated==='string' && updated.length>0 && updated!==source,'Missing quoted reply changes in '+file);
    changes.set(location,updated);
  }
  return changes;
}
