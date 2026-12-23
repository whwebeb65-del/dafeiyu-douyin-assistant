import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// A normal-flow privacy banner can precede the virtual rows. Count only the
// visible part of that verified sibling. Never infer completeness from row 1.
export function patchChatViewport(input) {
  const source=input.toString('utf8');
  assert.equal(createHash('sha256').update(source).digest('hex'),
    '03b5d37829fa8bb27b06657b3439efa6a6f7e17f46b7f957b9b43e9bc31e1305','Unexpected chat browser build');
  const anchor='      let edge = top;\n      for (const row of rows) {';
  assert.equal(source.split(anchor).length,2);
  return source.replace(anchor,()=>`      let edge = top;
      const hint = list.firstElementChild;
      if (hint?.matches('.commonPrivacyHintprivacyHintContainer')) {
        const deck = hint.nextElementSibling;
        const banner = hint.getBoundingClientRect();
        const style = getComputedStyle(hint);
        if (banner.bottom > top && banner.height > 0) {
          if (!deck || !rows.every(row => deck.contains(row))
              || !['static','relative'].includes(style.position) || style.visibility !== 'visible'
              || banner.width < list.clientWidth - 2 || banner.height > Math.min(120,list.clientHeight/2)
              || Math.abs(banner.top + list.scrollTop - top) > 2
              || Math.abs(deck.getBoundingClientRect().top - banner.bottom) > 2) return null;
          edge = banner.bottom;
        }
      }
      for (const row of rows) {`);
}

export function chatViewportPatch(seed,changes=new Map()) {
  const file=join(seed,'chat-browser.mjs');
  changes.set(file,patchChatViewport(changes.get(file)??readFileSync(file)));
  return changes;
}
