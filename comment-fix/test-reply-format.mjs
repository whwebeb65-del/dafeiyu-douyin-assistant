import assert from 'node:assert/strict';
import {normalizeChatReplyText,ChatAgent} from '../Dafeiyu-local/resources/api-runtime/chat-agent.mjs';
import {normalizeReplyBreaks} from '../Dafeiyu-local/resources/api-runtime/chat-message.mjs';
import {ChatBrowser} from '../Dafeiyu-local/resources/api-runtime/chat-browser.mjs';

for(const [input,expected] of [
  ['那就试试\n\n看下行不行','那就试试\n看下行不行'],
  ['a\r\n\r\nb\r\nc','a\nb\nc'],
  ['一\n \t\n\n二\n三','一\n二\n三'],
  ['打个  招呼\n行不行','打个  招呼\n行不行'],
  ['你好👋','你好👋'],
  ['第1行\n第2行\n第3行','第1行\n第2行\n第3行']
]) {
  assert.equal(normalizeReplyBreaks(input),expected);
  assert.equal(normalizeChatReplyText(input),expected);
  assert.equal(normalizeReplyBreaks(expected),expected);
}
assert.equal(normalizeChatReplyText('好[[QQ_BREAK]][[QQ_BREAK]]可以'),'好\n可以');
assert.notEqual(normalizeReplyBreaks('a\nb'),normalizeReplyBreaks('ab'));
assert.notEqual(normalizeReplyBreaks('a\n b'),normalizeReplyBreaks('a\nb'));
assert.throws(()=>normalizeChatReplyText('\n\n'));
assert.throws(()=>normalizeChatReplyText('x'.repeat(1001)));
const agent=new ChatAgent({config:{},replyProvider:async()=>({text:'那就来吧\n\n先看看'})});
const reply=await agent.reply({messages:[{id:'sample',sender:'incoming',text:'要不要试试'}]});
assert.equal(reply.text,'那就来吧\n先看看');
assert.match(ChatBrowser.prototype.sendMessage.toString(),/message = normalizeReplyBreaks\(message\.trim\(\)\)/);
console.log('PASS: blank lines, CRLF, transport format, token cleanup, whitespace, emoji, mocked chat reply');
