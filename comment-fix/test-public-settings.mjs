import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Exercise a disposable loopback server only. The application scheduler,
// browser, API credentials and account are never started or attached.
const stateDir=mkdtempSync(join(tmpdir(),'dafeiyu-offline-settings-'));
Object.assign(process.env,{
  DOUYIN_RUNTIME_LOCATION_FILE:join(stateDir,'location.json'),DOUYIN_STATE_DIR:stateDir,
  DEEPSEEK_SHARED_MEMORY_DB:join(stateDir,'memory.sqlite'),DOUYIN_PERSONA_FILE:join(stateDir,'persona.md')
});
let server;
try {
  const {VideoLimits}=await import('../Dafeiyu-local/resources/api-runtime/video-limits.mjs');
  const {AutonomousComments}=await import('../Dafeiyu-local/resources/api-runtime/autonomous-comments.mjs');
  const {createApiServer}=await import('../Dafeiyu-local/resources/api-runtime/app.mjs');
  const videoLimits=new VideoLimits({stateDir});
  const initial=videoLimits.state().policy;
  assert.equal(initial.enabled,false);
  assert.equal(initial.dailyMinutes,30);
  assert.equal(initial.dailyRequests,1000);
  const personaMemory={snapshot:()=>assert.fail('No real observation')};
  const commentService=new AutonomousComments({stateDir,videoLimits,personaMemory,getCommenter:()=>assert.fail('No browser')});
  const config={baseUrl:'https://offline.invalid',model:'mock',apiKey:''};
  server=createApiServer({config,videoLimits,controller:{},agent:{},personaMemory,commentService,
    pauseVideoSources:async()=>{},friendInteractions:{close:async()=>{}},watchSchedule:{close:async()=>{}}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const {token}=await (await fetch(base+'bootstrap')).json();
  assert(token);
  async function call(name,data,expected=200,auth=true) {
    const response=await fetch(base+name,{
      method:data?'POST':'GET',headers:{'content-type':'application/json',...(auth?{'x-session-token':token}:{})},
      body:data?JSON.stringify(data):undefined
    });
    assert.equal(response.status,expected,name);
    return response.json();
  }
  const route='comments/configure',read='comments/state';
  const settings={enabled:true,replyEnabled:true,dailyLimit:7,perSessionLimit:2};
  assert.equal((await call(read)).policy.replyEnabled,false);
  await call(route,settings,403,false);
  for(const extra of [{parentCommentId:'123'},{replyTarget:{}},{text:'测试'},{replyEnabled:'true'}])
    await call(route,{...settings,...extra},400);
  assert.equal((await call(read)).enabled,false);
  assert.deepEqual((await call(route,settings)).policy,settings);
  assert.deepEqual((await call(read)).policy,settings);
  const revoked=await call(route,{enabled:true,replyEnabled:false});
  assert.deepEqual(revoked.policy,{...settings,replyEnabled:false});
  await call('video/policy',{dailyMinutes:15});
  assert.equal(new VideoLimits({stateDir}).state().policy.dailyMinutes,15);
  console.log('PASS: daily watch default, persisted override, explicit comment permission and settings-only API');
} finally {
  try {await server?.stop();} finally {rmSync(stateDir,{recursive:true,force:true});}
}
