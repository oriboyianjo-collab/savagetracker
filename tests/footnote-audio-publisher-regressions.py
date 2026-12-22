from copy import deepcopy
from pathlib import Path
import tempfile
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/footnote-audio'))
import pipeline as p
import publish


def fixture():
    return {'updated': '2026-12-22', 'items': [
        {'id': 'article-he', 'lang': 'he', 'title': 'דוגמה', 'date': '2026-12-22', 'body': ['טקסט.']},
        {'id': 'article-en', 'lang': 'en', 'title': 'Example (ABC)', 'ticker': 'ABC', 'date': '2026-12-22',
         'summary': 'Sales grew 5.21%.', 'body': ['## Sales', 'Sales grew 5.21%.']},
    ]}


def prepared(feed):
    result = deepcopy(feed)
    row = result['items'][1]
    row['audio'] = {name: {'src': p.MEDIA + key, 'durationSeconds': 18.75}
                    for name, (key, _) in p.recipe(row).items()}
    return result


class TestFootnotePublisher(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        scratch = Path(sandbox.name)
        self.origin = scratch / 'origin.git'
        self.writer = scratch / 'writer'
        self.runner = scratch / 'runner'
        publish.git(scratch, 'init', '--bare', '--initial-branch=main', str(self.origin))
        publish.git(scratch, 'clone', str(self.origin), str(self.writer))
        self.identity(self.writer)
        self.before = fixture()
        self.after = prepared(self.before)
        self.raw = p.encode_json(self.before)
        self.candidate = p.encode_json(self.after)
        self.branch_commit(publish.FEED, self.raw)
        # Reproduce the workflow's shallow checkout, rather than sharing local objects.
        publish.git(scratch, 'clone', '--depth=1', self.origin.as_uri(), str(self.runner))
        self.identity(self.runner)
        self.base = publish.latest_main(self.runner)

    def identity(self, root):
        publish.git(root, 'config', 'user.name', 'Footnote test')
        publish.git(root, 'config', 'user.email', 'footnote-test@example.invalid')

    def branch_commit(self, file, content):
        (self.writer / file).write_bytes(content)
        publish.git(self.writer, 'add', file)
        publish.git(self.writer, 'commit', '-m', f'Test edit: {file}')
        publish.git(self.writer, 'push', 'origin', 'HEAD:refs/heads/main')
        return publish.git(self.writer, 'rev-parse', 'HEAD').stdout.decode().strip()

    def remote_head(self):
        return publish.git(self.origin, 'rev-parse', 'refs/heads/main').stdout.decode().strip()

    def test_only_audio_metadata_committed_on_latest_main(self):
        tip = self.branch_commit('unrelated-file', b'existing update\n')
        self.assertEqual(publish.publish_candidate(self.runner, self.base, self.raw, self.candidate), 'published')
        push = self.remote_head()
        self.assertEqual(publish.git(self.origin, 'rev-parse', push + '^').stdout.decode().strip(), tip)
        changed = publish.git(self.origin, 'diff-tree', '--no-commit-id', '--name-only', '-r', push).stdout
        self.assertEqual(changed, b'footnote.json\n')
        public = publish.git(self.origin, 'show', f'{push}:footnote.json').stdout
        self.assertEqual(public, self.candidate)
        self.assertTrue(p.same_content(self.before, p.read_feed(public)))
        self.assertEqual(publish.publish_candidate(self.runner, self.base, self.raw, self.candidate), 'published')
        self.assertEqual(self.remote_head(), push)

    def test_retries_regular_push_after_a_competing_unrelated_commit(self):
        real_git = publish.git
        tips = []

        def racing_git(root, *args, **kwargs):
            if root == self.runner and args[0] == 'push' and not tips:
                tips.append(self.branch_commit('another-file', b'concurrent update\n'))
            return real_git(root, *args, **kwargs)

        with patch.object(publish, 'git', side_effect=racing_git):
            self.assertEqual(publish.publish_candidate(self.runner, self.base, self.raw, self.candidate), 'published')
        parent = real_git(self.origin, 'rev-parse', self.remote_head() + '^').stdout.decode().strip()
        self.assertEqual(tips, [parent])

    def test_does_not_prune_against_stale_pages_and_queues_after_success(self):
        output = self.runner.parent / 'outputs'
        with patch.object(p, 'live_bytes', return_value=p.encode_json({'items': []})), \
                patch.object(p, 'GitHubReleases') as release, patch.object(p, 'prune') as prune, \
                patch.object(p, 'prepare', return_value=self.after) as prepare, \
                patch.dict(publish.os.environ, {'GITHUB_OUTPUT': str(output)}):
            publish.run(self.runner)
        prune.assert_not_called()
        self.assertEqual(prepare.call_args.args[:2], (self.before, release.return_value))
        self.assertEqual(prepare.call_args.kwargs, {'max_articles': 2})
        self.assertEqual(output.read_text(), 'pages=true\n')
        self.assertEqual(publish.git(self.origin, 'show', 'main:footnote.json').stdout, self.candidate)

    def test_new_editorial_commit_stops_without_replaying_old_candidate(self):
        changed = deepcopy(self.before)
        changed['items'][1]['summary'] = 'Updated written summary.'
        tip = self.branch_commit(publish.FEED, p.encode_json(changed))
        self.assertEqual(publish.publish_candidate(self.runner, self.base, self.raw, self.candidate), 'stale')
        self.assertEqual(self.remote_head(), tip)

    def test_no_changes_no_commit(self):
        self.assertEqual(publish.publish_candidate(self.runner, self.base, self.raw, self.raw), 'unchanged')
        self.assertEqual(self.remote_head(), self.base)

    def test_reject_wrong_text_language_track_and_url(self):
        for row, key, value in (
                (1, 'body', ['Different editorial text.']), (0, 'audio', self.after['items'][1]['audio']),
                (1, 'audio', {'summary': self.after['items'][1]['audio']['summary']}),
                (1, 'audio', {name: {'src': 'https://example.invalid/bad.mp3'} for name in p.TRACKS})):
            with self.subTest(row=row, key=key):
                invalid = deepcopy(self.after)
                invalid['items'][row][key] = value
                with self.assertRaises(RuntimeError):
                    publish.publish_candidate(self.runner, self.base, self.raw, p.encode_json(invalid))
                self.assertEqual(self.remote_head(), self.base)

    def test_detect_unpublished_audio_not_unrelated_text_for_pages_recovery(self):
        self.assertTrue(publish.public_audio_pending(self.candidate, self.raw))
        modified = deepcopy(self.after)
        modified['items'][1]['title'] = 'Different title'
        self.assertFalse(publish.public_audio_pending(self.candidate, p.encode_json(modified)))


if __name__ == '__main__':
    unittest.main()
