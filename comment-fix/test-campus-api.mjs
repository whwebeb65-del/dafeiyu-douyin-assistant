import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeApiConfig,loadApiConfig,encodeModelRequest} from '../Dafeiyu-local/resources/api-runtime/api-agent.mjs';
import {ChatAgent} from '../Dafeiyu-local/resources/api-runtime/chat-agent.mjs';
const gateway='http://192.168.1.20:3000/v1';
delete process.env.DAFEIYU_LAN_BASE_URL;
assert.throws(()=>normalizeApiConfig({baseUrl:gateway}));
for(const baseUrl of ['http://example.org:3000/v1','http://192.168.1.20.example.org:3000/v1','http://8.8.8.8:3000/v1','http://192.168.1.20:3000/v1?q=1']){
  process.env.DAFEIYU_LAN_BASE_URL=baseUrl;
  assert.throws(()=>normalizeApiConfig({baseUrl}));
}
process.env.DAFEIYU_LAN_BASE_URL=gateway;

const model = 'test-vision-model';
const config = normalizeApiConfig({apiKey:'dummy',baseUrl:gateway+'/',model});
assert.equal(config.baseUrl,gateway);
const frame={type:'image_url',image_url:{url:'data:image/jpeg;base64,AAAA',detail:'high'}};
const body={model,messages:[{role:'system',content:'test'},{role:'user',content:[{type:'text',text:'test'},frame,frame]}],tools:[{detail:'keep'}]};
const before=JSON.stringify(body);
const encoded=JSON.parse(encodeModelRequest(config,body));
assert.equal(JSON.stringify(body),before);
assert.equal(encodeModelRequest({baseUrl:'https://example.org/v1'},body),before);
assert.equal(encoded.tools[0].detail,'keep');
assert.equal(encoded.messages[1].content.length,3);
for(const item of encoded.messages[1].content.slice(1))assert.deepEqual(item.image_url,{url:frame.image_url.url});
assert.equal(normalizeApiConfig({baseUrl:gateway}).baseUrl,gateway);
assert.equal(normalizeApiConfig({}).baseUrl,'https://api.deepseek.com');
for (const baseUrl of ['https://example.org/v1','http://localhost:3210','http://127.0.0.1:3210/v1']) {
  assert.equal(normalizeApiConfig({baseUrl}).baseUrl,baseUrl);
}
for (const baseUrl of [gateway+'?',gateway+'#',gateway+'?key=x',gateway+'#x',gateway+'//',
  gateway+'/next',gateway+'/../v1',gateway.replace('v1','v2'),gateway.replace('3000','3001'),
  gateway.replace('1.20','1.21'),gateway.replace('1.20','1.20.example.com'),
  gateway.replace('192.168','user@192.168'),'http://example.org/v1']) {
  assert.throws(()=>normalizeApiConfig({baseUrl}));
}
assert.throws(()=>loadApiConfig({env:{DEEPSEEK_BASE_URL:gateway,DEEPSEEK_API_KEY:'dummy'}}));
let calls=0;
const agent=new ChatAgent({config,fetchImpl:async(url,opts)=>{
  calls++;
  assert.equal(url,gateway+'/chat/completions');
  assert.equal(opts.redirect,'error');
  assert.equal(opts.headers.authorization,'Bearer dummy');
  assert.equal(JSON.parse(opts.body).model,model);
  return Response.json({choices:[{finish_reason:'stop',message:{content:'好啊'}}]});
}});
await agent.reply({messages:[{id:'sample',sender:'incoming',text:'一起打球吗'}]});
assert.equal(calls,1);
const read=name=>readFileSync(new URL('../Dafeiyu-local/resources/'+name,import.meta.url),'utf8');
const ui=read('api-runtime/public/app.js');
const form=ui.slice(ui.indexOf('async function L(){if(!N.current||!e.configured'),ui.indexOf('function Pw('));
assert.match(form,/保存模型设置/);
assert.doesNotMatch(form,/onBlur:|I\(\{remember:S\}\),L\(/);
assert.match(form,/D\.storageNote\|\|/);
const main=read('app/app/main.mjs');
assert(main.includes('new URL(next.baseUrl).origin !== new URL(current.baseUrl).origin && next.apiKey === current.apiKey'));
console.log('PASS: campus URL restrictions, unchanged CLI and HTTPS, atomic profile save, mocked chat');
