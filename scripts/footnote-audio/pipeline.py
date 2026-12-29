"""Review-only journal audio CLI (Footnote/Frontier). No Git commands or deployment."""
import argparse
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import wave
from zoneinfo import ZoneInfo

from spoken import scripts

REPO = 'oriboyianjo-collab/savagetracker'
NAMESPACE = os.environ.get('AUDIO_NAMESPACE', 'footnote')
if NAMESPACE not in ('footnote', 'frontier'):
    raise ValueError('AUDIO_NAMESPACE must be footnote or frontier')
TAG = f'{NAMESPACE}-audio'
API = f'https://api.github.com/repos/{REPO}'
UPLOAD_API = f'https://uploads.github.com/repos/{REPO}'
MEDIA = f'https://github.com/{REPO}/releases/download/{TAG}/'
LIVE_FEED = f'https://oriboyianjo-collab.github.io/savagetracker/{NAMESPACE}.json'
TRACKS = ('summary', 'full')
ROW_ID = r'[A-Za-z0-9_-]{1,96}'
KEY = re.compile(ROW_ID + r'-[a-f0-9]{64}-(?:summary|full)\.mp3')
LABEL = re.compile(TAG + r'-v1;duration=([0-9]{1,4}(?:\.[0-9]{1,3})?)(?:;retired=([0-9]{1,12}))?')
MODEL = 'gradium/phonon-31m-en'  # Phonon 31M English, Apache-2.0
VOICE = 'Easton'
SENTENCE_PAUSE = 0.24  # seconds inserted; measured join pause is 0.30-0.32 with edge pads
CLAUSE_PAUSE = 0.15  # seconds, only when one sentence must be split
EDGE_PAD = 0.03  # seconds of silence kept at each unit edge after trimming
RATE = 24000
MAX_DURATION = 1800
MAX_TRACK_BYTES = 15_000_000
MAX_RELEASE_BYTES = 2_000_000_000
MAX_ASSETS = 1000
MAX_FEED_BYTES = 5_000_000
# Audio storage buckets + 30-day retention (Ori, 2026-12-29, replacing
# audio-for-everything-forever; paid storage declined). New/regenerated audio
# lands in a half-week (84-hour) GitHub Release bucket chosen by the
# article's Israel date/time, per section. Existing audio keeps its legacy
# '<namespace>-audio' release URL until it expires. Articles stay forever;
# audio older than 30 days is auto-deleted and its metadata/player removed
# cleanly. Estimated steady state at three Frontier articles/hour plus
# Footnote: roughly 6-9 GB total on GitHub.
# Correction recorded 2026-12-29: GitHub's 2 GB limit is per file, with no
# total release-volume limit. Buckets exist for file-count limits (1000
# assets per release; a bucket holds at most 252 articles / 504 files at
# three per hour) and for clean 30-day retention deletion, not for a 2 GB
# release cap. The residual risk is GitHub acceptable-use / Actions
# unrelated-use policy, which grows with volume in the app's own repo;
# the 30-day cap bounds that volume.
BUCKET_SECONDS = 84 * 3600
RETENTION_DAYS = 30
DELETE_GRACE_HOURS = 24


def set_namespace(namespace):
    global NAMESPACE, TAG, MEDIA, LIVE_FEED, LABEL
    if namespace not in ('footnote', 'frontier'):
        raise ValueError('namespace must be footnote or frontier')
    NAMESPACE = namespace
    TAG = f'{namespace}-audio'
    MEDIA = f'https://github.com/{REPO}/releases/download/{TAG}/'
    LIVE_FEED = f'https://oriboyianjo-collab.github.io/savagetracker/{namespace}.json'
    LABEL = re.compile(TAG + r'-v1;duration=([0-9]{1,4}(?:\.[0-9]{1,3})?)(?:;retired=([0-9]{1,12}))?')


def media_for(tag):
    return f'https://github.com/{REPO}/releases/download/{tag}/'


def bucket_tag(row):
    """Half-week bucket tag for an article, from its Israel date/time."""
    start = int(article_moment(row).timestamp()) // BUCKET_SECONDS * BUCKET_SECONDS
    stamp = datetime.fromtimestamp(start, timezone.utc).strftime('%Y%m%d%H')
    return f'{NAMESPACE}-audio-{stamp}'


def expected_srcs(row, key):
    """URLs a current-recipe track may legitimately live at: the legacy
    release (existing audio, never moved) or the article's bucket."""
    return {MEDIA + key, media_for(bucket_tag(row)) + key}


def encode_json(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode('utf-8')


def same_content(before, after):
    def without_audio(feed):
        return {**feed, 'items': [{k: v for k, v in row.items() if not (row.get('lang') == 'en' and k == 'audio')}
                                  for row in feed['items']]}
    return without_audio(before) == without_audio(after)


def read_feed(raw):
    if len(raw) > MAX_FEED_BYTES:
        raise ValueError('feed exceeds the configured size limit')
    feed = json.loads(raw)
    if not isinstance(feed, dict) or not isinstance(feed.get('items'), list):
        raise ValueError('expected an object with an items array')
    seen = set()
    for row in feed['items']:
        if not isinstance(row, dict):
            raise ValueError('invalid item')
        ident = row.get('id')
        if not isinstance(ident, str) or not ident or ident in seen:
            raise ValueError('missing or duplicate article ID')
        seen.add(ident)
        if row.get('lang') == 'en':
            if not re.fullmatch(ROW_ID, ident):
                raise ValueError('invalid English article ID')
            day = row.get('date')
            if not isinstance(day, str) or date.fromisoformat(day).isoformat() != day:
                raise ValueError('invalid English article date')
            if row.get('time') and not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', row['time']):
                raise ValueError('invalid English article time')
    return feed


def article_moment(row):
    moment = datetime.fromisoformat(f"{row['date']}T{row.get('time') or '00:00'}")
    return moment.replace(tzinfo=ZoneInfo('Asia/Jerusalem'))


def english_rows(feed, now=None):
    """English articles inside the 30-day audio retention window."""
    from datetime import timedelta
    now = now or datetime.now(timezone.utc)
    cutoff = now - timedelta(days=RETENTION_DAYS)
    return sorted((row for row in feed['items']
                   if row.get('lang') == 'en' and article_moment(row) >= cutoff),
                  key=lambda r: (r['date'], r.get('time') or '', r['id']), reverse=True)


latest = english_rows


def recipe(row):
    text = scripts(row)
    # Bump the revision if inference/encoding settings change without changing the config or spoken text.
    fingerprint = sha256(encode_json([2, MODEL, VOICE, RATE, '64k-mono', 'sentence', SENTENCE_PAUSE, text])).hexdigest()
    return {track: (f'{row["id"]}-{fingerprint}-{track}.mp3', text[track]) for track in TRACKS}


def managed(audio):
    pattern = re.compile(
        r'https://github\.com/' + re.escape(REPO) + r'/releases/download/(' +
        re.escape(NAMESPACE) + r'-audio(?:-\d{10})?)/(.+)')
    for track in TRACKS:
        if isinstance(audio, dict) and isinstance(audio.get(track), dict):
            src = audio[track].get('src')
            if isinstance(src, str):
                match = pattern.fullmatch(src)
                if match and KEY.fullmatch(match[2]):
                    yield match[2]


def apply_audio(feed, resolve):
    targets = {row['id']: row for row in english_rows(feed)}
    recipes = {ident: recipe(row) for ident, row in targets.items()}
    updates = {ident: resolve(row, recipes[ident]) for ident, row in targets.items()}
    result = {**feed, 'items': [dict(row) for row in feed['items']]}
    for row in result['items']:
        if row.get('lang') != 'en':
            continue
        if row['id'] not in targets:
            # Older than 30 days: remove managed metadata so the player
            # disappears cleanly; the article itself stays.
            if list(managed(row.get('audio'))):
                del row['audio']
            continue
        pair = updates.get(row['id'])
        if pair:
            row['audio'] = pair
        elif list(managed(row.get('audio'))):
            # Batch limit reached before regeneration: keep current-recipe
            # metadata, drop only stale managed metadata.
            current = {key for key, _ in recipes[row['id']].values()}
            if set(managed(row.get('audio'))) != current:
                del row['audio']
    if not same_content(feed, result):
        raise RuntimeError('editorial fields changed')
    return result


class Synthesizer:
    """Phonon 31M English, voice Easton. One sentence per synthesis unit:
    multi-sentence units make Phonon insert ~0.7s sentence-boundary pauses
    inside the unit, so sentences are synthesized separately, edge-trimmed,
    and joined with one controlled pause."""

    def __init__(self):
        import numpy as np
        import ptts

        self.np = np
        self.tts = ptts.TTS(model='hf://' + MODEL, lang='en', voice=VOICE)
        if self.tts.sample_rate != RATE:
            raise RuntimeError('unexpected Phonon sample rate')

    @staticmethod
    def segments(text):
        """(unit, pause_after_seconds) pairs. A sentence longer than the
        model comfortably takes is split at clause boundaries only, never
        immediately before a number word, and rejoined with a short pause."""
        units = []
        for line in text.splitlines():
            for sentence in re.split(r'(?<=[.!?])\s+', line):
                sentence = sentence.strip()
                if not sentence:
                    continue
                if len(sentence) <= 450:
                    units.append((sentence, SENTENCE_PAUSE))
                    continue
                pieces = re.split(r'(?<=[,;:])\s+', sentence)
                buf = ''
                for piece in pieces:
                    if buf and len(buf) + 1 + len(piece) > 450:
                        units.append((buf, CLAUSE_PAUSE))
                        buf = piece
                    else:
                        buf = (buf + ' ' + piece).strip()
                if buf:
                    units.append((buf, SENTENCE_PAUSE))
        if units:
            units[-1] = (units[-1][0], 0.0)
        return units

    def longest_pause(self, audio):
        win = RATE // 100
        n = len(audio) // win
        if n == 0:
            return 0.0
        rms = self.np.sqrt((audio[:n * win].reshape(n, win) ** 2).mean(axis=1))
        longest = run = 0
        for silent in rms < 0.004:
            run = run + 1 if silent else 0
            longest = max(longest, run)
        return longest * 0.01

    def synth_unit(self, unit):
        # A comma pause inside one sentence occasionally exceeds 0.35s;
        # another seed for the same sentence usually brings it under.
        best = None
        for seed in (None, 7):
            kwargs = {} if seed is None else {'seed': seed}
            audio = self.np.asarray(self.tts.synth(unit, **kwargs), dtype=self.np.float32).reshape(-1)
            if not self.np.isfinite(audio).all():
                raise RuntimeError('Phonon returned invalid audio samples')
            audio = self.trimmed(audio)
            pause = self.longest_pause(audio)
            if best is None or pause < best[0]:
                best = (pause, audio)
            if pause <= 0.35:
                break
        return self.cap_pauses(best[1])

    def cap_pauses(self, audio, cap=0.32):
        # Safety net only: the sentence-per-unit fix removes the stuck
        # pauses; a rare comma pause still over 0.35s after seed retries
        # is shortened to cap, keeping speech on both sides untouched.
        win = RATE // 100
        n = len(audio) // win
        rms = self.np.sqrt((audio[:n * win].reshape(n, win) ** 2).mean(axis=1))
        keep = self.np.ones(len(audio), dtype=bool)
        start = None
        for i, silent in enumerate(rms < 0.004):
            if silent and start is None:
                start = i
            if not silent and start is not None:
                excess = (i - start) * 0.01 - cap
                if excess > 0:
                    cut = int(excess * RATE)
                    mid = (start + i) // 2 * win
                    keep[mid:mid + cut] = False
                start = None
        return audio[keep]

    def trimmed(self, audio):
        idx = self.np.where(self.np.abs(audio) > 0.004)[0]
        if len(idx) == 0:
            raise RuntimeError('Phonon returned silence for a spoken segment')
        pad = int(RATE * EDGE_PAD)
        return audio[max(0, idx[0] - pad):min(len(audio), idx[-1] + pad)]

    def render(self, text, destination):
        parts = []
        frames = 0
        for unit, pause in self.segments(text):
            audio = self.synth_unit(unit)
            if pause:
                audio = self.np.concatenate(
                    [audio, self.np.zeros(int(RATE * pause), dtype=self.np.float32)])
            parts.append(audio)
            frames += len(audio)
            if frames > MAX_DURATION * RATE:
                raise RuntimeError('track exceeds the configured duration limit')
        if frames < RATE:
            raise RuntimeError('track is too short')
        joined = self.np.concatenate(parts)
        with tempfile.TemporaryDirectory() as scratch:
            wav_path = Path(scratch) / 'track.wav'
            with wave.open(str(wav_path), 'wb') as out:
                out.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
                out.writeframes((self.np.clip(joined, -1, 1) * 32767).astype('<i2').tobytes())
            subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-i', str(wav_path),
                            '-map_metadata', '-1', '-ac', '1', '-ar', str(RATE), '-c:a', 'libmp3lame',
                            '-b:a', '64k', str(destination)], check=True, timeout=90)
        probe = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json',
                                str(destination)], check=True, capture_output=True, timeout=15)
        info = json.loads(probe.stdout)
        streams = info['streams']
        duration = float(info['format']['duration'])
        if len(streams) != 1 or streams[0]['codec_name'] != 'mp3' or streams[0]['sample_rate'] != str(RATE) or \
                streams[0]['channels'] != 1 or int(streams[0]['bit_rate']) != 64000 or not 1 <= duration <= MAX_DURATION + 1:
            raise RuntimeError('ffprobe rejected the encoded track')
        if destination.stat().st_size > MAX_TRACK_BYTES:
            raise RuntimeError('track exceeds the configured byte limit')
        return round(duration, 3)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def public_get(url, headers):
    return build_opener(NoRedirect).open(Request(url, headers=headers), timeout=20)


def verify_range(url, size):
    key = url.rsplit('/', 1)[-1]
    if not KEY.fullmatch(key) or not 2 <= size <= MAX_TRACK_BYTES:
        raise ValueError('invalid managed audio asset')
    # Fetch a bounded whole-track range to validate the bytes, then prove seeking
    # works with a second range whose bytes must match the validated track.
    for offset in sorted({0, size // 2 if size >= 4 else 0}):
        last = offset + 1 if offset else size - 1
        headers = {'Range': f'bytes={offset}-{last if offset else ""}',
                   'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache'}
        # The public URL redirects to a signed CDN URL. Forward only these public headers.
        try:
            response = public_get(url, headers)
        except HTTPError as error:
            with error:
                if error.code not in (301, 302, 303, 307, 308):
                    raise
                target = error.headers.get('Location', '')
                parts = urlsplit(target)
                if parts.scheme != 'https' or parts.netloc not in (
                        'release-assets.githubusercontent.com', 'objects.githubusercontent.com') or parts.fragment:
                    raise RuntimeError('unexpected GitHub release download redirect') from None
            response = public_get(target, headers)
        with response:
            # GitHub's download CDN can serve valid MP3s as generic binary data.
            if (response.status != 206 or response.headers.get('Content-Range') != f'bytes {offset}-{last}/{size}' or
                    response.headers.get_content_type() not in ('audio/mpeg', 'application/octet-stream')):
                raise RuntimeError('public release did not return the expected MP3 byte range')
            length = last - offset + 1
            data = response.read(length + 1)
            if len(data) != length or (offset and data != track[offset:last + 1]):
                raise RuntimeError('public release did not return the expected MP3 byte range')
        if offset == 0:
            track = data
            # Use the existing FFmpeg dependency. Force MP3 input, decode to a
            # null sink, and require actual output; a filename or ID3 tag is not proof.
            result = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-abort_on', 'empty_output',
                                     '-protocol_whitelist', 'pipe', '-f', 'mp3', '-i', 'pipe:0',
                                     '-map', '0:a:0', '-f', 'null', '-'], input=track, capture_output=True, timeout=30)
            if result.returncode:
                raise RuntimeError('public release bytes did not decode as MP3')


def api_id(record):
    ident = record['id']
    if type(ident) is not int or ident <= 0:
        raise RuntimeError('invalid GitHub release or asset ID')
    return ident


def asset_label(tag, duration, retired=None):
    return f'{tag}-v1;duration={duration:.3f}' + (f';retired={retired}' if retired is not None else '')


def managed_asset(asset, tag):
    """Ignore other assets, even similar-looking filenames without our label."""
    if not KEY.fullmatch(asset['name']) or asset['state'] != 'uploaded':
        return None
    label_re = re.compile(re.escape(tag) + r'-v1;duration=([0-9]{1,4}(?:\.[0-9]{1,3})?)(?:;retired=([0-9]{1,12}))?')
    label = label_re.fullmatch(asset.get('label') or '')
    if not label:
        return None
    duration, retired = float(label[1]), int(label[2]) if label[2] else None
    if not (1 <= duration <= MAX_DURATION + 1 and 2 <= asset['size'] <= MAX_TRACK_BYTES and
            asset['content_type'] == 'audio/mpeg' and asset['browser_download_url'] == media_for(tag) + asset['name']):
        raise RuntimeError('unexpected metadata on a managed GitHub release asset')
    return duration, retired


class GitHubReleases:
    """Lazy per-bucket GitHub Release store.

    Each half-week bucket is its own release (tag '<namespace>-audio-YYYYMMDDHH',
    the bucket start hour in UTC). The legacy '<namespace>-audio' release is
    read-only history: existing URLs keep working and nothing is moved or
    deleted. Releases are loaded/created only when an article actually needs
    generation into that bucket, so a steady-state run touches one bucket.
    """

    def __init__(self):
        self.token = os.environ.get('GITHUB_TOKEN')
        if not self.token:
            raise RuntimeError('GITHUB_TOKEN is required for GitHub Releases')
        self.opener = build_opener(NoRedirect)
        self.releases = {}

    def _release(self, tag):
        if tag in self.releases:
            return self.releases[tag]
        try:
            release = self.request('GET', f'{API}/releases/tags/{tag}')
        except RuntimeError as error:
            if 'HTTP 404' not in str(error):
                raise
            name = (f'{NAMESPACE.capitalize()} English audio' if tag == TAG
                    else f'{NAMESPACE.capitalize()} English audio bucket {tag.rsplit("-", 1)[-1]}')
            release = self.request('POST', f'{API}/releases',
                                   body=encode_json({'tag_name': tag, 'name': name,
                                                     'draft': False, 'prerelease': False}),
                                   content_type='application/json')
        release_id = api_id(release)
        if release.get('tag_name') != tag or release.get('draft') is not False or release.get('immutable') is not False:
            raise RuntimeError(f'require the public, mutable {tag} release')
        assets = {}
        for page in range(1, MAX_ASSETS // 100 + 2):
            rows = self.request('GET', f'{API}/releases/{release_id}/assets?per_page=100&page={page}')
            for asset in rows:
                if asset['name'] in assets:
                    raise RuntimeError('asset inventory changed while listing; retry with one writer')
                assets[asset['name']] = asset
            if not rows or len(rows) < 100:
                break
        if len(assets) > MAX_ASSETS:
            raise RuntimeError('bucket asset-count guard reached')
        self.releases[tag] = {'id': release_id, 'assets': assets}
        return self.releases[tag]

    def request(self, method, url, *, body=None, content_type=None):
        headers = {'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
                   'Authorization': 'Bearer ' + self.token}
        if content_type:
            headers['Content-Type'] = content_type
        try:
            with self.opener.open(Request(url, data=body, headers=headers, method=method), timeout=45) as response:
                return None if response.status == 204 else json.load(response)
        except HTTPError as error:
            with error:
                raise RuntimeError(f'GitHub Releases API {method} returned HTTP {error.code}; no automatic overwrite') from None

    def bucket_stats(self, tag):
        assets = self._release(tag)['assets']
        return len(assets), sum(asset['size'] for asset in assets.values())

    def head(self, tag, key):
        asset = self._release(tag)['assets'].get(key)
        if asset is None:
            return None
        meta = managed_asset(asset, tag)
        if meta is None:
            raise RuntimeError('release asset name is occupied by an unmanaged or incomplete upload')
        return meta[0], asset['size']

    def put(self, tag, key, path, duration):
        release = self._release(tag)
        size = path.stat().st_size
        if not KEY.fullmatch(key) or key in release['assets'] or not 2 <= size <= MAX_TRACK_BYTES or not 1 <= duration <= MAX_DURATION + 1:
            raise ValueError('invalid or duplicate managed upload')
        query = urlencode({'name': key, 'label': asset_label(tag, duration)})
        asset = self.request('POST', f"{UPLOAD_API}/releases/{release['id']}/assets?{query}",
                             body=path.read_bytes(), content_type='audio/mpeg')
        if asset['name'] != key or asset['size'] != size or managed_asset(asset, tag) != (duration, None):
            raise RuntimeError('GitHub did not confirm the uploaded audio asset')
        release['assets'][key] = asset

    def set_retired(self, tag, key, stamp):
        release = self._release(tag)
        asset = release['assets'][key]
        duration, current = managed_asset(asset, tag)
        if stamp == current:
            return
        updated = self.request('PATCH', f'{API}/releases/assets/{api_id(asset)}',
                               body=encode_json({'label': asset_label(tag, duration, stamp)}), content_type='application/json')
        if api_id(updated) != api_id(asset) or updated['name'] != key or managed_asset(updated, tag) != (duration, stamp):
            raise RuntimeError('GitHub did not confirm the updated asset label')
        release['assets'][key] = updated


    def list_release_tags(self):
        tags = []
        for page in range(1, 20):
            rows = self.request('GET', f'{API}/releases?per_page=100&page={page}')
            tags.extend(row['tag_name'] for row in rows)
            if len(rows) < 100:
                break
        return tags

    def delete_release(self, tag):
        release = self._release(tag)
        self.request('DELETE', f"{API}/releases/{release['id']}")
        try:
            self.request('DELETE', f'{API}/git/refs/tags/{tag}')
        except RuntimeError as error:
            if 'HTTP 404' not in str(error) and 'HTTP 422' not in str(error):
                raise
        self.releases.pop(tag, None)


def _valid_pair(row, pair):
    audio = row.get('audio')
    if not isinstance(audio, dict) or set(audio) != set(TRACKS):
        return None
    result = {}
    for name in TRACKS:
        track = audio[name]
        key = pair[name][0]
        if (not isinstance(track, dict) or set(track) != {'src', 'durationSeconds'} or
                track['src'] not in expected_srcs(row, key) or
                type(track['durationSeconds']) not in (int, float) or
                not 1 <= track['durationSeconds'] <= MAX_DURATION + 1):
            return None
        result[name] = {'src': track['src'], 'durationSeconds': track['durationSeconds']}
    return result


def prepare(feed, store, render, max_articles, verify=verify_range, skip=0):
    generated = 0

    def resolve(row, pair):
        nonlocal generated, skip
        # Current-recipe audio already attached (legacy or bucket URL):
        # keep it exactly where it is; no store access, no move, no delete.
        existing_pair = _valid_pair(row, pair)
        if existing_pair:
            return existing_pair
        tag = bucket_tag(row)
        existing = {key: store.head(tag, key) for key, _ in pair.values()}
        missing = [key for key, item in existing.items() if item is None]
        if missing and skip > 0:
            skip -= 1
            return None
        if missing and generated >= max_articles:
            return None
        if missing:
            count, total = store.bucket_stats(tag)
            if total > MAX_RELEASE_BYTES:
                raise RuntimeError('bucket byte guard reached')
            if (total + len(missing) * MAX_TRACK_BYTES > MAX_RELEASE_BYTES or
                    count + len(missing) > MAX_ASSETS):
                raise RuntimeError('bucket capacity guard would be exceeded')
            generated += 1
        result = {}
        sizes = {}
        with tempfile.TemporaryDirectory() as scratch:
            for name, (key, text) in pair.items():
                if not existing[key]:
                    file = Path(scratch) / f'{name}.mp3'
                    duration = render(text, file)
                    store.put(tag, key, file, duration)
                    size = file.stat().st_size
                    if store.head(tag, key) != (duration, size):
                        raise RuntimeError('GitHub did not confirm the uploaded audio asset')
                else:
                    duration, size = existing[key]
                result[name] = {'src': media_for(tag) + key, 'durationSeconds': duration}
                sizes[key] = size
            if row.get('audio') != result:
                for key, size in sizes.items():
                    verify(media_for(tag) + key, size)
            for key in sizes:
                store.set_retired(tag, key, None)
        return result

    return apply_audio(feed, resolve)




def prune_expired(live_feed, store, now=None):
    """Delete bucket releases whose newest possible article is past the
    30-day retention plus a 24-hour grace, and the legacy release once no
    live article references it. A bucket still referenced by the live feed
    is never deleted, so no player can break. Returns deleted tags."""
    from datetime import timedelta
    now = now or datetime.now(timezone.utc)
    referenced = set()
    pattern = re.compile(r'/releases/download/(' + re.escape(NAMESPACE) + r'-audio(?:-\d{10})?)/')
    for row in live_feed['items']:
        audio = row.get('audio') or {}
        for track in TRACKS:
            src = (audio.get(track) or {}).get('src') or ''
            match = pattern.search(src)
            if match:
                referenced.add(match[1])
    deleted = []
    for tag in store.list_release_tags():
        match = re.fullmatch(re.escape(NAMESPACE) + r'-audio-(\d{10})', tag)
        if match:
            start = datetime.strptime(match[1], '%Y%m%d%H').replace(tzinfo=timezone.utc)
            bucket_end = start + timedelta(seconds=BUCKET_SECONDS)
            if bucket_end <= now - timedelta(days=RETENTION_DAYS, hours=DELETE_GRACE_HOURS) and tag not in referenced:
                store.delete_release(tag)
                deleted.append(tag)
        elif tag == TAG and tag not in referenced:
            store.delete_release(tag)
            deleted.append(tag)
    return deleted


def live_bytes():
    with public_get(LIVE_FEED, {'Cache-Control': 'no-cache', 'Accept-Encoding': 'identity'}) as response:
        return response.read(MAX_FEED_BYTES + 1)



def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--feed', required=True, type=Path, help='read-only input feed')
    sub = cli.add_subparsers(dest='command', required=True)
    sub.add_parser('plan')
    local = sub.add_parser('render', help='render one English article into a local folder')
    local.add_argument('--id', required=True)
    local.add_argument('--output-dir', required=True, type=Path)
    writer = sub.add_parser('prepare', help='upload GitHub release assets and a separate candidate feed; does not publish the feed')
    writer.add_argument('--output', required=True, type=Path)
    writer.add_argument('--max-articles', type=int, default=4, choices=range(1, 9), metavar='1..8')
    args = cli.parse_args()
    raw = args.feed.read_bytes()
    feed = read_feed(raw)
    if args.command == 'plan':
        print(encode_json({'selected': [r['id'] for r in english_rows(feed)], 'buckets': sorted({bucket_tag(r) for r in english_rows(feed)})}).decode(), end='')
    elif args.command == 'render':
        row = next((r for r in feed['items'] if r.get('lang') == 'en' and r['id'] == args.id), None)
        if row is None:
            cli.error('English article ID not found')
        args.output_dir.mkdir(parents=True, exist_ok=False)
        synth = Synthesizer()
        for track, (key, text) in recipe(row).items():
            duration = synth.render(text, args.output_dir / (track + '.mp3'))
            print(f'{key}: {duration:.3f} s')
    elif args.command == 'prepare':
        if args.output.resolve() == args.feed.resolve() or args.output.exists():
            cli.error('choose a new output file, different from the input feed')
        synth = None

        def render(text, path):
            nonlocal synth
            if synth is None:
                synth = Synthesizer()
            return synth.render(text, path)

        candidate = prepare(feed, GitHubReleases(), render, args.max_articles)
        with args.output.open('xb') as fp:
            fp.write(raw if candidate == feed else encode_json(candidate))


if __name__ == '__main__':
    main()
