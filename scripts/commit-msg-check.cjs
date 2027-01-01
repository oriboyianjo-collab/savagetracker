#!/usr/bin/env node
// Commit-message check (Ori, 2027-01-01 20:15): a placeholder subject must never land again.
//
// Two rules:
//   1. Every commit subject must carry at least MIN_SUBJECT characters of real text. "x" is refused.
//   2. A commit that touches news.json must use one of the repo's news messages:
//        news: n-XXXXX <short title>        an append
//        news edit: n-XXXXX <reason>       an edit to an existing row
//        news-rollover: <reason>           the rollover workflow moving old rows to the frozen archive
//      The news forms must name the row, so a commit about a card can always be traced to it.
//
// Usage:
//   node scripts/commit-msg-check.cjs --message-file .git/COMMIT_EDITMSG [--files "news.json scripts/x.cjs"]
//   node scripts/commit-msg-check.cjs --range <base>..<head>      check every commit in a push (CI)
'use strict';
const fs = require('fs');
const { execFileSync } = require('child_process');

const MIN_SUBJECT = 8;
const NEWS_FORMS = [/^news: n-\d{5}\b/, /^news edit: n-\d{5}\b/, /^news-rollover: \S/];

function subjectOf(message) {
  return String(message || '').split('\n').find((line) => line.trim() !== '') || '';
}

// problem(message, files) -> a string describing what is wrong, or null when the commit is fine.
function problem(message, files = []) {
  const subject = subjectOf(message).trim();
  if (subject.length < MIN_SUBJECT) {
    return `the commit subject is ${subject.length} character(s) ("${subject}"); it must be at least ${MIN_SUBJECT}. ` +
      'Use "news: n-XXXXX <short title>" for a new card, "news edit: n-XXXXX <reason>" for an edit, or a plain descriptive subject.';
  }
  if (/^merge\b/i.test(subject)) return null;
  const touchesNews = files.some((f) => String(f).trim() === 'news.json');
  if (touchesNews && !NEWS_FORMS.some((re) => re.test(subject))) {
    return 'this commit changes news.json, so its subject must be one of: ' +
      '"news: n-XXXXX <short title>", "news edit: n-XXXXX <reason>", "news-rollover: <reason>". ' +
      `The subject is "${subject}".`;
  }
  return null;
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function filesOf(rev) {
  const out = git(['show', '--name-only', '--pretty=format:', rev]);
  return out ? out.split('\n').filter(Boolean) : [];
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? null : argv[i + 1];
  };
  const messageFile = arg('--message-file');
  const range = arg('--range');

  if (range) {
    const [base, head] = range.split('..');
    if (!base || !head) {
      console.error('commit-msg-check: --range needs <base>..<head>');
      return 2;
    }
    let revs = [];
    try {
      revs = git(['rev-list', `${base}..${head}`]).split('\n').filter(Boolean);
    } catch (e) {
      console.log('commit-msg-check: no comparable range, nothing to check');
      return 0;
    }
    let bad = 0;
    for (const rev of revs) {
      const message = git(['log', '-1', '--pretty=format:%B', rev]);
      const files = filesOf(rev);
      const why = problem(message, files);
      if (why) {
        bad++;
        console.error(`commit-msg-check: ${rev.slice(0, 8)} refused. ${why}`);
      }
    }
    if (bad) {
      console.error(`commit-msg-check: ${bad} commit(s) with an unusable message`);
      return 1;
    }
    console.log(`commit-msg-check: ${revs.length} commit(s) ok`);
    return 0;
  }

  if (!messageFile) {
    console.error('commit-msg-check: pass --message-file <path> (the commit-msg hook) or --range <base>..<head>');
    return 2;
  }
  let message = '';
  try {
    message = fs.readFileSync(messageFile, 'utf8');
  } catch (e) {
    console.error(`commit-msg-check: cannot read ${messageFile}: ${e.message}`);
    return 2;
  }
  let files = [];
  try {
    files = git(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
  } catch (e) { /* not in a repo: the subject rule still applies */ }
  const why = problem(message, files);
  if (why) {
    console.error('commit-msg-check: refusing the commit. ' + why);
    return 1;
  }
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { problem, subjectOf, MIN_SUBJECT, NEWS_FORMS };
