import { execFileSync } from 'node:child_process';
import { accessSync, constants, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

function checkCommand(cmd, args = ['--version']) {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    return { ok: true, output: out.trim().split(/\r?\n/)[0] };
  } catch {
    return { ok: false, output: 'not found' };
  }
}

function checkWritable(dir) {
  const full = resolve(dir);
  try {
    mkdirSync(full, { recursive: true });
    accessSync(full, constants.W_OK);
    return { ok: true, path: dir };
  } catch {
    return { ok: false, path: dir };
  }
}

const nodeMajor = Number(process.versions.node.split('.')[0]);
const nodeMinor = Number(process.versions.node.split('.')[1]);
const nodeOk = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18);

const checks = [
  { name: 'node', ok: nodeOk, detail: `v${process.versions.node} (require >=22.18.0)` },
  { name: 'npm', ...checkCommand('npm', ['--version']) },
  { name: 'git', ...checkCommand('git', ['--version']) },
  { name: 'omega', ...checkCommand('omega', ['--version']) },
  { name: 'tirion', ...checkCommand('tirion', ['--version']) },
  { name: 'dir:.night-ship', ...checkWritable('.night-ship') },
];

const envFlags = ['GEMINI_API_KEY', 'GROQ_API_KEY', 'GITHUB_TOKEN', 'SONAR_TOKEN', 'VERCEL_AUTOMATION_BYPASS_SECRET'].map(
  (key) => ({ key, present: Boolean(process.env[key]) }),
);

console.log('=== Night-Ship Doctor ===');
for (const c of checks) {
  const status = c.ok ? 'OK' : 'MISSING';
  console.log(`[${status}] ${c.name}: ${c.detail ?? c.output ?? c.path}`);
}
console.log('\nEnv flags (values never printed):');
for (const e of envFlags) {
  console.log(`  ${e.key}: ${e.present ? 'set' : 'unset'}`);
}

const requiredMissing = checks.filter((c) => !c.ok && (c.name === 'node' || c.name === 'git' || c.name === 'dir:.night-ship'));
if (requiredMissing.length > 0) {
  process.exit(1);
}
