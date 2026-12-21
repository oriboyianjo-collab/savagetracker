from copy import deepcopy
from datetime import datetime, timedelta, timezone
from email.message import Message
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/footnote-audio'))

import pipeline as p
from spoken import normalize, scripts

NOW = datetime(2026, 12, 21, tzinfo=timezone.utc)


def article(n, **kw):
    return {'id': f'article-{n:03}-en', 'lang': 'en', 'title': 'Working capital (AMAT)', 'ticker': 'AMAT',
            'date': '2026-12-21', 'time': '14:00', 'summary': 'Sales rose 5.21%.', 'body': ['## Tape', 'Sales rose $25.76 billion.'],
            **kw}


def foreign(first='he'):
    return {'id': 'article-he', 'lang': first, 'title': 'טקסט', 'date': '2026-12-21', 'body': '4:00 p.m.'}


class MemoryRelease:
    def __init__(self):
        self.objects = {}
        self.puts = []
        self.stamps = {}
        self.deletes = []

    def head(self, key):
        if key in self.objects:
            return self.objects[key][:2]
        return None

    def put(self, key, path, duration):
        assert p.KEY.fullmatch(key)
        self.objects[key] = (duration, path.stat().st_size, NOW)
        self.puts.append(key)

    def inventory(self):
        return [dict(name=key, size=size, created_at=stamp.isoformat(), state='uploaded',
                     content_type='audio/mpeg', browser_download_url=p.MEDIA + key,
                     label=p.asset_label(duration, self.stamps.get(key)))
                for key, (duration, size, stamp) in self.objects.items()]

    def set_retired(self, key, stamp):
        self.stamps[key] = stamp

    def delete(self, key):
        self.deletes.append(key)
        self.objects.pop(key)


def render(text, path):
    path.write_bytes(text.encode())
    return 10.25


class TestFootnotePipeline(unittest.TestCase):
    def test_examples(self):
        cases = {
            '$311.16': 'three hundred and eleven dollars',
            '5.21%': 'about five percent',
            '0.45%': 'about half a percent',
            '5.75%': 'nearly six percent',
            '5.03%': 'five percent',
            '$25.76 billion': 'nearly twenty-six billion dollars',
            'S&P': 'S and P',
            'at 12:15 p.m. in New York': 'at twelve fifteen in the afternoon in New York',
            'at 11:36 a.m. in New York': 'at eleven thirty-six in the morning in New York',
            'by 4:00 p.m.,': 'by four in the afternoon,',
            'at 4:07 PM;': 'at four oh seven in the afternoon;',
            'fell −0.04%': 'fell less than one percent',
            'down by -0.45%': 'down by about half a percent',
            'the move was -0.04%': 'the move was negative zero point zero four percent',
            '−0.5%': 'negative zero point five percent',
            'at 5:59 p.m.': 'at five fifty-nine in the afternoon.',
            'at 6:00 p.m.': 'at six in the evening.',
            'at 12:00 p.m. today': 'at noon today',
            'at 12:00 a.m. today': 'at midnight today',
            'at 16:00': 'at four in the afternoon',
            'at 18:07': 'at six oh seven in the evening',
            '00:00, 12:00, 23:59': 'midnight, noon, eleven fifty-nine in the evening',
            '03:50 a.m. today': 'three fifty in the morning today',
            '02:05, 06:00 PM': 'two oh five in the morning, six in the evening',
            '18:00:00 / 16:00 a.m.': '18:00:00 / 16:00 a.m.',
            '> *Read* [this label](https://example.test/filing(a)) and `code`.': 'Read this label and code.',
            '## **Guidance**\n- Costs increased.': 'Guidance\nCosts increased.',
            'Working capital (AMAT)': 'Working capital',
            'Working capital (estimate)': 'Working capital (estimate)',
            '$0.20': 'twenty cents',
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(normalize(source, ticker='AMAT'), expected)
        self.assertEqual(normalize('at 4:00 p.m. The market closed.'), 'at four in the afternoon. The market closed.')

    def test_published_samples_and_recipes(self):
        raw = (ROOT / 'footnote.json').read_bytes()
        source = p.read_feed(raw)
        self.assertTrue(p.latest(source))
        for row in p.latest(source):
            pair = p.recipe(row)
            title, summary = pair['summary'][1].split('\n', 1)
            self.assertTrue(title.endswith(('.', '!', '?')))
            self.assertFalse(title.rstrip('.').endswith(f'({row["ticker"]})'))
            self.assertTrue(summary)
            self.assertTrue(p.KEY.fullmatch(pair['full'][0]))
        self.assertEqual(raw, (ROOT / 'footnote.json').read_bytes())
        original = article(1)
        self.assertEqual(p.recipe(original), p.recipe({**original, 'readMinutes': 98}))
        self.assertNotEqual(p.recipe(original), p.recipe({**original, 'summary': 'Updated numbers.'}))
        self.assertIn('Working capital.', scripts(original)['full'])
        self.assertIn('Tape\nSales rose nearly twenty-six billion dollars.', scripts(original)['full'])

    def test_ranking_limits_pair_publication_and_retries(self):
        rows = [foreign(), article(0, date='2026-12-22')] + [article(n) for n in range(1, 103)]
        feed = {'items': rows, 'updated': 'untouched', 'unknown': {'a': 1}}
        store = MemoryRelease()
        verify_calls = []
        def verify(key, size):
            self.assertGreater(size, 0)
            verify_calls.append(key)
        ranked = p.latest(feed)
        self.assertEqual([r['id'] for r in ranked[:2]], ['article-000-en', 'article-102-en'])
        self.assertEqual(len(ranked), 100)
        source_copy = deepcopy(feed)
        candidate = p.prepare(feed, store, render, 2, verify)
        with_audio = [r for r in candidate['items'] if 'audio' in r]
        self.assertEqual([r['id'] for r in with_audio], ['article-000-en', 'article-102-en'])
        self.assertEqual(verify_calls, store.puts)
        self.assertEqual(feed, source_copy)
        self.assertTrue(p.same_content(feed, candidate))
        self.assertEqual(candidate['items'][0], foreign())
        self.assertEqual(set(with_audio[0]['audio']), set(p.TRACKS))
        self.assertTrue(with_audio[0]['audio']['full']['src'].startswith(p.MEDIA))
        before_retry = store.puts[:]
        verify_calls.clear()
        self.assertEqual(p.prepare(candidate, store, render, 0, verify), candidate)
        self.assertEqual(before_retry, store.puts)
        self.assertEqual([], verify_calls)
        updated = deepcopy(candidate)
        updated['items'][1]['body'] = 'Revised. No stale full audio.'
        self.assertNotIn('audio', p.prepare(updated, store, render, 0, verify)['items'][1])

    def test_half_pair_never_published_and_retry_resumes(self):
        feed = {'items': [article(1)]}
        store = MemoryRelease()
        def fail_full(text, path):
            if path.stem == 'full':
                raise RuntimeError('test')
            return render(text, path)
        with self.assertRaises(RuntimeError):
            p.prepare(feed, store, fail_full, 1, lambda *_: None)
        self.assertNotIn('audio', feed['items'][0])
        self.assertEqual(len(store.puts), 1)
        with self.assertRaisesRegex(RuntimeError, 'public route'):
            def fail_verify(*_):
                raise RuntimeError('public route')
            p.prepare(feed, store, render, 1, fail_verify)
        pair = p.prepare(feed, store, render, 1, lambda *_: None)['items'][0]['audio']
        self.assertEqual(len(store.puts), 2)
        self.assertEqual(set(pair), set(p.TRACKS))

    def test_retire_only_unreferenced_managed_objects_after_24_hours(self):
        store = MemoryRelease()
        obsolete, keep, live = [p.recipe(article(n))['summary'][0] for n in range(1, 4)]
        for key in [obsolete, keep, live, 'some-other-file.mp3']:
            store.objects[key] = (10, 100, NOW - timedelta(days=3))
        feed = {'items': [article(2), foreign() | {'audio': {'summary': {'src': p.MEDIA + live}}}]}
        victims, labels = p.retirement(feed, store, NOW)
        self.assertEqual(victims, [])
        self.assertEqual(labels, {obsolete: int(NOW.timestamp())})
        raw = p.encode_json(feed)
        with patch.object(p, 'live_bytes', return_value=raw):
            self.assertEqual(p.prune(raw, feed, store, apply=False, now=NOW), (0, 1))
            self.assertFalse(store.stamps)
            self.assertEqual(p.prune(raw, feed, store, apply=True, now=NOW), (0, 1))
        self.assertEqual(p.retirement(feed, store, NOW + timedelta(hours=23))[0], [])
        self.assertEqual(p.retirement(feed, store, NOW + timedelta(hours=24)), ([obsolete], {}))
        active_again = {'items': [article(1), *feed['items']]}
        self.assertEqual(p.retirement(active_again, store, NOW + timedelta(days=1)), ([], {obsolete: None}))
        with patch.object(p, 'live_bytes', side_effect=[raw, b'new revision']):
            with self.assertRaisesRegex(RuntimeError, 'changed during prune'):
                p.prune(raw, feed, store, apply=True, now=NOW + timedelta(hours=24))
        self.assertEqual(store.deletes, [])
        with patch.object(p, 'live_bytes', return_value=raw):
            self.assertEqual(p.prune(raw, feed, store, apply=True, now=NOW + timedelta(hours=24)), (1, 0))
        self.assertEqual(store.deletes, [obsolete])

    def test_range_keeps_range_through_redirect_and_rejects_other_hosts(self):
        url = 'https://release-assets.githubusercontent.com/github-production-release-asset/example?signature=stub'
        key, _ = p.recipe(article(1))['summary']

        def redirect(target):
            headers = Message()
            headers['Location'] = target
            return HTTPError(p.MEDIA + key, 302, 'redirect', headers, BytesIO())

        def response(span):
            body = BytesIO(b'ab')
            body.status = 206
            body.headers = Message()
            body.headers['Content-Range'] = f'bytes {span}/20'
            body.headers['Content-Type'] = 'audio/mpeg'
            return body

        with patch.object(p, 'public_get', side_effect=[redirect(url), response('0-1'), redirect(url), response('10-11')]) as get:
            p.verify_range(key, 20)
        calls = [(call.args[0], call.args[1].get('Range')) for call in get.call_args_list]
        self.assertEqual(calls, [(p.MEDIA + key, 'bytes=0-1'), (url, 'bytes=0-1'),
                                 (p.MEDIA + key, 'bytes=10-11'), (url, 'bytes=10-11')])
        with patch.object(p, 'public_get', side_effect=redirect('https://release-assets.githubusercontent.com@outside.test/')) as get:
            with self.assertRaisesRegex(RuntimeError, 'unexpected GitHub'):
                p.verify_range(key, 20)
            self.assertEqual(get.call_count, 1)
        with patch.object(p, 'public_get', return_value=response('2-3')):
            with self.assertRaisesRegex(RuntimeError, 'expected MP3 byte range'):
                p.verify_range(key, 20)

    def test_releases_api_requests_and_managed_asset_labels(self):
        key, _ = p.recipe(article(1))['summary']
        asset = dict(name=key, size=2, id=101, state='uploaded', label=p.asset_label(1.25),
                     content_type='audio/mpeg', browser_download_url=p.MEDIA + key)
        patched = dict(asset, label=p.asset_label(1.25, 100))
        self.assertIsNone(p.managed_asset({**asset, 'label': None}))
        initial_page = [{**asset, 'name': str(i)} for i in range(100)]
        release = dict(id=57, tag_name=p.TAG, draft=False, immutable=False)
        with patch.dict(p.os.environ, {'GITHUB_TOKEN': 'test-only'}),                 patch.object(p.GitHubReleases, 'request', side_effect=[release, initial_page, [], asset, patched, None]) as req,                 p.tempfile.TemporaryDirectory() as scratch:
            store = p.GitHubReleases()
            path = Path(scratch) / 'track.mp3'
            path.write_bytes(b'ab')
            store.put(key, path, 1.25)
            self.assertEqual(store.head(key), (1.25, 2))
            store.set_retired(key, 100)
            self.assertEqual(p.managed_asset(store.assets[key]), (1.25, 100))
            store.delete(key)
            self.assertIsNone(store.head(key))
        calls = req.call_args_list
        self.assertEqual(calls[0].args, ('GET', f'{p.API}/releases/tags/{p.TAG}'))
        self.assertEqual(calls[2].args, ('GET', f'{p.API}/releases/57/assets?per_page=100&page=2'))
        query = urlencode({'name': key, 'label': p.asset_label(1.25)})
        self.assertEqual(calls[3].args, ('POST', f'{p.UPLOAD_API}/releases/57/assets?{query}'))
        self.assertEqual(calls[3].kwargs, {'body': b'ab', 'content_type': 'audio/mpeg'})
        self.assertEqual(calls[4].args, ('PATCH', f'{p.API}/releases/assets/101'))
        self.assertEqual(calls[5].args, ('DELETE', f'{p.API}/releases/assets/101'))
        with patch.dict(p.os.environ, {'GITHUB_TOKEN': 'test-only'}),                 patch.object(p.GitHubReleases, 'request', return_value={**release, 'immutable': True}):
            with self.assertRaisesRegex(RuntimeError, 'mutable footnote-audio release'):
                p.GitHubReleases()

    def test_ceiling_blocks_new_media_and_prune_cannot_read_stale_feed(self):
        store = MemoryRelease()
        store.objects['existing'] = (1, p.MAX_RELEASE_BYTES, NOW)
        feed = {'items': [article(1)]}
        with self.assertRaisesRegex(RuntimeError, 'capacity guard'):
            p.prepare(feed, store, render, 1, lambda *_: None)
        self.assertEqual(store.puts, [])
        with patch.object(p, 'live_bytes', return_value=b'wrong-revision'), \
                patch.object(sys, 'argv', ['pipeline', '--feed', str(ROOT / 'footnote.json'), 'prune', '--apply']), \
                patch.object(p, 'GitHubReleases', side_effect=AssertionError('must not reach GitHub')):
            with self.assertRaisesRegex(RuntimeError, 'refusing to prune'):
                p.main()

    def test_bad_feed_fails_closed(self):
        with self.assertRaises(ValueError):
            p.read_feed(p.encode_json({'items': [article(1), article(1)]}))
        with self.assertRaises(ValueError):
            p.read_feed(p.encode_json({'items': [article(1, id='../../bad')]}))


if __name__ == '__main__':
    unittest.main()
