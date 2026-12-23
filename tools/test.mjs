import {spawnSync} from 'node:child_process';
import {existsSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const name of ['.build/upstream/resources/api-runtime', 'Dafeiyu-local/resources/api-runtime']) {
  if (!existsSync(join(root, name))) throw new Error('请先在新目录运行「构建大肥鱼.cmd」，并保留解包目录。');
}
const tests = [
  ...readdirSync(join(root,'comment-fix')).filter(name=>/^test(?:-[a-z-]+)?\.mjs$/.test(name))
    .sort().map(name=>'comment-fix/'+name),
  'memory-bank/test.mjs',
  'tools/test-contacts.mjs',
];
const failures = [];
for (const test of tests) {
  console.log('\n['+test+']');
  const {error, status} = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', test], {
    cwd: root, stdio: 'inherit',
    env: {...process.env, NODE_PATH:'', NODE_OPTIONS:'', DAFEIYU_LAN_BASE_URL:'', DFY_REVIEWED_TAIL_DIGEST:''}
  });
  if (error) console.error(error.message);
  if (status !== 0 || error) failures.push(test);
}
console.log('\n通过 '+(tests.length-failures.length)+'/'+tests.length+' 组离线测试');
if (failures.length) {
  console.error('未通过 '+failures.join(', '));
  process.exitCode = 1;
}
