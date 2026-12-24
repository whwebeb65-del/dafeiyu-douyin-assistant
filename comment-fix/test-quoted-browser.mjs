import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {patchQuotedBrowser} from './quoted-browser-patch.mjs';
import {registerHooks} from 'node:module';
const file=new URL('../Dafeiyu-local/resources/api-runtime/chat-browser.mjs',import.meta.url);
const current=readFileSync(file,'utf8');
const code=current.includes('function prepareNativeReply(')?current:patchQuotedBrowser(current);
const edit=registerHooks({load(url,ctx,next){
  if(url!==file.href)return next(url,ctx);
  return {shortCircuit:true,format:'module',source:code+'\nexport {checkReplySurface,sameQuotedSource};'};
}});
const {checkReplySurface,sameQuotedSource}=await import(file.href);
edit.deregister();
const parse=Function(code.slice(code.indexOf('function nativeReferenceId('),code.indexOf('function describeReplyCard('))+';return nativeReferenceId')();
const read=(obj,k)=>obj?.[k];
const id=7615000000000000001n;
const long={low:Number(BigInt.asIntN(32,id)),high:Number(id>>32n),unsigned:false};
assert.equal(parse({referenceInfo:{referenced_message_id:long}},read),String(id));
const inherited=base=>Object.assign(Object.create({referenced_message_id:base}),{referenced_message_id:long});
assert.equal(parse({referenceInfo:inherited({low:0,high:0})},read),String(id));
assert.equal(parse({referenceInfo:inherited({low:4,high:0})},read),null);
assert.equal(parse({referenceInfo:{referenced_message_id:Number(id)}},read),null);
const target={id:'msg:test',identitySource:'dom-message-id',nativeServerMessageBound:true,nativeCreatedAt:'2026-12-24T13:00:00Z',sender:'incoming',text:'在吗',kind:'text'};
assert(sameQuotedSource(target,{...target}));
for(const change of [{id:'msg:other'},{kind:'withdrawn'},{nativeServerMessageBound:false},{quoteDetail:'不同的评论'},{text:'改了'},{sender:'outgoing'},{pending:true}])
  assert(!sameQuotedSource(target,{...target,...change}));
const model={serverId:String(id)}, other={serverId:String(id+1n)};
const surface=message=>({__reactFiber$test:{return:{memoizedProps:{message}}}});
const preview=[],menu=[];
const scope={querySelectorAll:selector=>selector.includes('MsgInputReference')?preview:menu};
const row={__reactProps$test:{children:{props:{message:model}}},closest:()=>scope};
globalThis.document={querySelectorAll:()=>[row]};
try{
  const check=mode=>checkReplySurface({id:target.id,server:String(id),mode});
  assert(check('row'));
  menu.push(surface(other));assert(!check('menu'));
  menu[0]=surface(model);assert(check('menu'));menu.length=0;
  preview.push(surface(other));assert(!check('preview'));assert(!check('row'));
  preview[0]=surface(model);assert(check('preview'));
  preview.push(surface(model));assert(!check('preview'));
}finally{delete globalThis.document;}
console.log('OK quoted source, preview, menu, 64-bit native reference and ambiguous drafts');
