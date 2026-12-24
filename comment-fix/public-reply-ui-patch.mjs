import assert from 'node:assert/strict';

function replaceOnce(src,from,to) {
  assert.equal(src.split(from).length,2,'Unexpected public comment settings anchor: '+from.slice(0,48));
  return src.replace(from,()=>to);
}

export function patchPublicReplyHttp(source) {
  const src=replaceOnce(source.toString('utf8'),
    "configuring ? ['enabled', 'dailyLimit', 'perSessionLimit']",
    "configuring ? ['enabled', 'replyEnabled', 'dailyLimit', 'perSessionLimit']");
  return replaceOnce(src,'评论设置只接受总开关、每日与单轮次数。','评论设置只接受总开关、评论回复开关、每日与单轮次数。');
}

export function patchPublicReplyUi(source) {
  let src=source.toString('utf8');
  const edit=(from,to)=>{src=replaceOnce(src,from,to);};
  edit('initial:{enabled:!1,daily:3,session:1},read:m=>({enabled:m.enabled,daily:m.dailyLimit,session:m.perSessionLimit})',
       'initial:{enabled:!1,replyEnabled:!1,daily:3,session:1},read:m=>({enabled:m.enabled,replyEnabled:m.replyEnabled===!0,daily:m.dailyLimit,session:m.perSessionLimit})');
  edit('x=Number(m.session),C={enabled:m.enabled};','x=Number(m.session),C={enabled:m.enabled,replyEnabled:m.replyEnabled===!0};');
  const master='checked:u.draft.enabled,disabled:!p,onChange:m=>u.edit({enabled:m},{immediate:!0})})]})';
  edit(master,master+','+
    '(0,pe.jsxs)("div",{className:"switch-row",children:[(0,pe.jsx)("span",{children:"允许回复他人的一级评论"}),'+
    '(0,pe.jsx)(Yn,{label:"允许回复他人的一级评论",checked:u.draft.replyEnabled,disabled:!p||(!u.draft.enabled&&!u.draft.replyEnabled),onChange:m=>u.edit({replyEnabled:m},{immediate:!0})})]}),'+
    '(0,pe.jsx)("p",{className:"muted",children:"需要先允许自主发布评论。开启后，刷视频时可以直接评论作品，也可以回复一条能核实的公开评论。两种方式共用下方限额，每个作品最多选一种。"})');
  edit('row.operationId === operationId && row.videoId === videoId && row.startedAt === startedAt',
       'row.operationId === operationId && row.videoId === videoId && row.startedAt === startedAt && row.parentCommentId === operation.parentCommentId');
  const video="pe.jsx('p',{style:{userSelect:'text'},children:'作品 ' + videoId}),";
  edit(video,video+"\n    operation.parentCommentId && pe.jsx('p',{style:{userSelect:'text'},children:'回复的原评论编号 ' + operation.parentCommentId}),");
  return src;
}
