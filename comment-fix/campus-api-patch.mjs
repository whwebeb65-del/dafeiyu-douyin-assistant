import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// No private address is distributed. The operator can explicitly opt in to
// a single private IPv4 HTTP base on their own machine. Never trust a range.
function isPrivateGateway(baseUrl) {
  const selected = process.env.DAFEIYU_LAN_BASE_URL;
  if (!selected || (baseUrl !== selected && baseUrl !== selected + '/')) return false;
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash ||
      url.origin + '/v1' !== selected || !url.port) return false;
  const octets = url.hostname.split('.');
  if (octets.length !== 4 || octets.some(n => String(Number(n)) !== n || Number(n) > 255 || Number(n) < 0 || !Number.isInteger(Number(n)))) return false;
  const [a,b] = octets.map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function edit(source, from, to, count = 1) {
  assert.equal(source.split(from).length, count + 1, 'Unexpected campus patch source: ' + from.slice(0, 48));
  return source.replaceAll(from, () => to);
}

export function campusPatch(seed, app) {
  const api = join(seed, 'api-agent.mjs');
  const main = join(app, 'app/main.mjs');
  const ui = join(seed, 'public/app.js');
  const read = file => readFileSync(file, 'utf8');
  const anchor='export function normalizeApiConfig(value = {}) {';
  let config = edit(read(api),anchor,isPrivateGateway.toString()+'\n\n'+anchor);
  config = edit(config, "url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) throw new Error('DeepSeek 接口地址必须使用 HTTPS，或本机 HTTP 地址。地址中不能带凭据或查询参数。');",
    "url.hash || (!isPrivateGateway(baseUrl) && url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) throw new Error('请使用 HTTPS 地址、本机地址或本机指定的内网网关。地址中不能带凭据或查询参数。');");
  const desktop = edit(read(main), "      if (!next.apiKey) throw new Error('请填写 API Key。');",
    "      if (!next.apiKey) throw new Error('请填写 API Key。');\n" +
    "      if (new URL(next.baseUrl).origin !== new URL(current.baseUrl).origin && next.apiKey === current.apiKey) throw new Error('更换服务时请同时填写新平台的 API Key。');");

  return new Map([[api,config], [main,desktop], [ui,patchSettingsUI(read(ui))]]);
}

export function patchSettingsUI(bundle) {
  // Submit endpoint, model and credential as a unit. A blur event can otherwise
  // send a replacement key to the current server before its address is changed.
  const start = bundle.indexOf('async function L(){if(!N.current||!e.configured');
  const end = bundle.indexOf('function Pw(', start);
  assert(start > 0 && end > start && end - start < 6000);
  const original = bundle.slice(start, end);
  let form = edit(original, ',onBlur:()=>{L()}', '', 3);
  form = edit(form, 'onChange:S=>{I({remember:S}),L()}', 'onChange:S=>I({remember:S})');
  form = edit(form, '\\u8F93\\u5165\\u540E\\u81EA\\u52A8\\u4FDD\\u5B58', '请输入 API Key');
  form = edit(form, 'x&&(0,v.jsx)(Ln,{error:!0,children:x}),b&&',
    'm.baseUrl.trim().toLowerCase().startsWith("http://")&&(0,v.jsx)(Ln,{children:"HTTP 会明文传输密钥和模型输入。优先选择 HTTPS，确认地址可信后再保存。"}),' +
    '(0,v.jsx)(le,{onClick:L,disabled:s||r||!n?.saveSettings||(!e.configured&&!m.apiKey.trim()),children:"保存模型设置"}),x&&(0,v.jsx)(Ln,{error:!0,children:x}),b&&');
  form = edit(form, 'await t(D),f("\\u6A21\\u578B', 'await t(D),f(D.storageNote||"\\u6A21\\u578B');
  bundle = edit(bundle, original, form);
  bundle = edit(bundle, 'function Co(e={}){return{configured:', 'function Co(e={}){return{storageNote:typeof e.storageNote=="string"?e.storageNote:"",configured:');
  return bundle;
}
