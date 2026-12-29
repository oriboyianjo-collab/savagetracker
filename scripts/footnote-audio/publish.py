"""Automate the audio-only update in a clean checkout on the journal runner."""
from datetime import datetime, timezone
import os
from pathlib import Path
import subprocess

import pipeline

FEED = os.environ.get('AUDIO_FEED', 'footnote.json')
if FEED not in ('footnote.json', 'frontier.json'):
    raise ValueError('AUDIO_FEED must be footnote.json or frontier.json')


def git(root, *args, check=True):
    return subprocess.run(['git', *args], cwd=root, check=check, capture_output=True, timeout=90)


def latest_main(root):
    git(root, 'fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main')
    return git(root, 'rev-parse', 'refs/remotes/origin/main').stdout.decode().strip()


def publish_candidate(root, base, raw, candidate):
    """Commit only an audio change; never replay it on an edited feed."""
    before = pipeline.read_feed(raw)
    after = pipeline.read_feed(candidate)
    if not pipeline.same_content(before, after):
        raise RuntimeError('candidate changed written journal content')
    if before == after:
        return 'unchanged'
    target_ids = {row['id'] for row in pipeline.english_rows(before)}
    for old, new in zip(before['items'], after['items']):
        if new.get('audio') == old.get('audio') or 'audio' not in new:
            continue
        if new['id'] not in target_ids or new.get('lang') != 'en':
            raise RuntimeError('candidate audio is outside the English articles')
        audio = new['audio']
        recipe = pipeline.recipe(new)
        if not isinstance(audio, dict) or set(audio) != set(pipeline.TRACKS):
            raise RuntimeError('candidate is missing a managed summary/full pair')
        for name in pipeline.TRACKS:
            track = audio[name]
            if (not isinstance(track, dict) or set(track) != {'src', 'durationSeconds'} or
                    track['src'] not in pipeline.expected_srcs(new, recipe[name][0]) or
                    type(track['durationSeconds']) not in (int, float) or
                    not 1 <= track['durationSeconds'] <= pipeline.MAX_DURATION + 1):
                raise RuntimeError('candidate contains invalid managed audio metadata')

    for _ in range(3):
        tip = latest_main(root)
        if git(root, 'merge-base', '--is-ancestor', base, tip, check=False).returncode:
            raise RuntimeError('main history moved outside the starting lineage')
        current = git(root, 'show', f'{tip}:{FEED}').stdout
        if current == candidate:
            return 'published'
        if current != raw:
            return 'stale'
        if git(root, 'diff', '--name-only', base, tip, '--', 'scripts/footnote-audio/').stdout:
            raise RuntimeError('journal audio code changed during rendering; retry on the new checkout')
        git(root, 'switch', '--detach', tip)
        (root / FEED).write_bytes(candidate)
        git(root, 'add', '--', FEED)
        if git(root, 'diff', '--cached', '--name-only', '-z').stdout != (FEED + '\0').encode():
            raise RuntimeError('refusing to stage any file other than the journal feed')
        git(root, 'commit', '-m', f"{FEED.removesuffix('.json').capitalize()}: publish English audio metadata")
        if git(root, 'push', 'origin', 'HEAD:refs/heads/main', check=False).returncode == 0:
            return 'published'
        if latest_main(root) == tip:
            raise RuntimeError('journal audio push failed without a competing update')
    raise RuntimeError('concurrent main updates prevented journal audio publication')


def public_audio_pending(raw, published):
    def managed_rows(data):
        rows = pipeline.read_feed(data)['items']
        return {row['id']: row['audio'] for row in rows if row.get('lang') == 'en' and list(pipeline.managed(row.get('audio')))}
    return managed_rows(raw) != managed_rows(published)


PENDING = []


def run_feed(root, feed_name):
    global FEED
    FEED = feed_name
    pipeline.set_namespace(feed_name.removesuffix('.json'))
    if git(root, 'status', '--porcelain', '--untracked-files=no').stdout:
        raise RuntimeError('require a clean journal checkout')
    checked_out = git(root, 'rev-parse', 'HEAD').stdout.decode().strip()
    base = latest_main(root)
    if git(root, 'diff', '--name-only', checked_out, base, '--', 'scripts/footnote-audio/').stdout:
        raise RuntimeError('journal audio code changed during startup; retry on the new checkout')
    git(root, 'switch', '--detach', base)
    if not (root / FEED).exists():
        # The workflow sparse-checks out footnote.json only; widen it so the
        # Frontier feed can be read and committed in the same run.
        git(root, 'sparse-checkout', 'add', FEED, check=False)
        git(root, 'checkout', 'HEAD', '--', FEED, check=False)
    raw = (root / FEED).read_bytes() if (root / FEED).exists() else git(root, 'show', f'{base}:{FEED}').stdout
    feed = pipeline.read_feed(raw)
    releases = pipeline.GitHubReleases()
    generate_only = os.environ.get('AUDIO_GENERATE_ONLY') == '1'
    # 30-day audio retention in half-week buckets (Ori, 2026-12-29):
    # expired metadata is removed in the candidate; bucket releases are
    # deleted after publication plus grace, below.

    synth = None

    def render(text, output):
        nonlocal synth
        if synth is None:
            synth = pipeline.Synthesizer()
        return synth.render(text, output)

    max_articles = int(os.environ.get('AUDIO_MAX') or (8 if feed_name == 'frontier.json' else 16))
    candidate = pipeline.prepare(feed, releases, render, max_articles=max_articles,
                                 skip=int(os.environ.get('AUDIO_SKIP') or 0))
    if not generate_only and any(not row.get('audio') for row in pipeline.english_rows(candidate)):
        PENDING.append(feed_name)
    result = 'generated' if generate_only else publish_candidate(root, base, raw, pipeline.encode_json(candidate))
    print(f'{FEED} audio: {result}')
    if not generate_only and result in ('published', 'unchanged'):
        try:
            live_feed = pipeline.read_feed(pipeline.live_bytes())
            deleted = pipeline.prune_expired(live_feed, releases)
            if deleted:
                print(f'{FEED} audio expired buckets deleted: {deleted}')
        except Exception as error:
            print(f'{FEED} audio expiry prune skipped: {error}')
    # A bot push does not trigger Pages. Also recover an earlier failed dispatch
    # when main still has managed audio metadata that Pages has not published.
    if result == 'published' or (result == 'unchanged' and public_audio_pending(raw, pipeline.live_bytes())):
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as outputs:
            outputs.write('pages=true\n')


def run(root):
    # The existing workflow triggers on footnote.json pushes and every 3 hours;
    # run both journals here so Frontier needs no workflow change. Frontier
    # first so new Frontier articles are not starved by the Footnote backfill.
    # A failure in one journal must not block the other.
    errors = []
    for feed_name in ((os.environ['AUDIO_FEED_ONLY'],) if os.environ.get('AUDIO_FEED_ONLY') else ('frontier.json', 'footnote.json')):
        try:
            run_feed(root, feed_name)
        except Exception as error:
            errors.append(f'{feed_name}: {error}')
    if PENDING and os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as outputs:
            outputs.write('pending=true\n')
    if errors:
        raise RuntimeError('; '.join(errors))


if __name__ == '__main__':
    run(Path.cwd())
