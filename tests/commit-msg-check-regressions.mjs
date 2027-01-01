// Regressions for scripts/commit-msg-check.cjs, the guard that keeps a placeholder commit message off main.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, 'scripts', 'commit-msg-check.cjs');
const { problem, MIN_SUBJECT } = await import(SCRIPT.replace(/\.cjs$/, '.cjs'));

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + ' ' + detail); }
};

// ---- the rule itself
ok('a placeholder subject is refused', !!problem('x', []));
ok('an empty message is refused', !!problem('', []));
ok('a seven-character subject is refused', !!problem('abcdefg', []));
ok('an eight-character subject passes', problem('abcdefgh', []) === null);
ok('a normal descriptive subject passes', problem('tests: tighten the guard', []) === null);
ok('a merge commit passes whatever its length', problem('Merge branch main', []) === null);

// ---- the news.json forms
const NEWS = ['news.json'];
ok('news append form passes', problem('news: n-17110 Axios scoop on the Eisenkot call', NEWS) === null);
ok('news edit form passes', problem('news edit: n-17145 add the second source', NEWS) === null);
ok('rollover form passes', problem('news-rollover: move older news to frozen archive', NEWS) === null);
ok('news: without a row id is refused', !!problem('news: declassified Cuba memo and the press tour', NEWS));
ok('a plain subject on a news.json commit is refused', !!problem('update the feed', NEWS));
ok('the same plain subject passes when news.json is not touched', problem('update the feed', ['index.html']) === null);
ok('news.json among other files still enforces the form', !!problem('misc fixes', ['index.html', 'news.json']));

// ---- the command line the hook uses
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-msg-'));
const msgFile = (text) => { const f = path.join(tmp, 'msg-' + Math.random().toString(36).slice(2)); fs.writeFileSync(f, text); return f; };
const run = (args) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') };
  }
};
ok('the hook path exits 1 on "x"', run(['--message-file', msgFile('x')]).code === 1);
ok('the hook path exits 0 on a real subject', run(['--message-file', msgFile('news: n-17110 a real subject')]).code === 0);
ok('a missing --message-file is a usage error', run([]).code === 2);

// ---- the CI range mode, in a scratch repository
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-msg-repo-'));
const g = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
g(['init', '-q']);
g(['config', 'user.email', 'test@example.com']);
g(['config', 'user.name', 'test']);
fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
g(['add', '.']);
g(['commit', '-q', '-m', 'the first commit of the scratch repo']);
const base = g(['rev-parse', 'HEAD']).trim();
fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
g(['add', '.']);
g(['commit', '-q', '-m', 'x']);
const head = g(['rev-parse', 'HEAD']).trim();
const range = `${base}..${head}`;
const bad = (() => { try { execFileSync(process.execPath, [SCRIPT, '--range', range], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return 0; } catch (e) { return e.status ?? 1; } })();
ok('range mode fails the push that carries an "x" commit', bad === 1);

fs.writeFileSync(path.join(repo, 'a.txt'), 'three\n');
g(['add', '.']);
g(['commit', '-q', '-m', 'a properly described second change']);
const head2 = g(['rev-parse', 'HEAD']).trim();
const good = (() => { try { execFileSync(process.execPath, [SCRIPT, '--range', `${head}..${head2}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return 0; } catch (e) { return e.status ?? 1; } })();
ok('range mode passes a clean push', good === 0);

fs.writeFileSync(path.join(repo, 'news.json'), '[]\n');
g(['add', '.']);
g(['commit', '-q', '-m', 'touched the feed without the news form']);
const head3 = g(['rev-parse', 'HEAD']).trim();
const badNews = (() => { try { execFileSync(process.execPath, [SCRIPT, '--range', `${head2}..${head3}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return 0; } catch (e) { return e.status ?? 1; } })();
ok('range mode fails a news.json commit with the wrong message form', badNews === 1);

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(repo, { recursive: true, force: true });
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
