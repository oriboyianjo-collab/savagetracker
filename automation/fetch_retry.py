#!/usr/bin/env python3
"""Retries for brief connection failures in the news pipeline.

Rules set by Ori (2026-12-27):

- Scan frequency does not change, and work that already succeeded is never re-run.
  Only the failed query or item is retried.
- Only transient connection failures are retried: socket/network unavailable,
  timeout, HTTP 5xx and 429. Three retries after the first failure, so four
  attempts in total, with delays of 3 s, 8 s and 20 s and +/-20% random jitter.
- When 2-3 consecutive queries fail with the same connection error, one shared
  pause of 5-10 s is applied before continuing with the remaining queries, so a
  whole batch does not burn its retries inside a few milliseconds.
- When retries are exhausted the item is skipped cleanly; the next regular scan
  slot picks it up again.
- Local filesystem errors are not connection failures: a missing file or a
  permission problem fails at once. The scanner's own "tools daemon socket is
  not available" comes back as a failed command with that text on stderr, not as
  an OSError, so a command failure is classified by its stderr text.

Nothing sleeps unless a call actually fails, so a clean run costs no time.
Standard library only.
"""

import http.client
import random
import socket
import ssl
import subprocess
import time
import urllib.error
import urllib.request

TRANSIENT_STATUS = frozenset({408, 425, 429, 500, 502, 503, 504})
DEFAULT_USER_AGENT = ("SavageTracker-news-pipeline/1.0 "
                      "(+https://oriboyianjo-collab.github.io/savagetracker/)")

# stderr signatures that mean "the connection was not there", not "the request was wrong"
TRANSIENT_STDERR = (
    "daemon socket is not available",
    "socket is not available",
    "connection refused",
    "connection reset",
    "connection aborted",
    "timed out",
    "timeout",
    "temporarily unavailable",
    "network is unreachable",
    "name or service not known",
    "temporary failure in name resolution",
)

# Local filesystem problems are never connection failures.
PERMANENT_OS_ERRORS = (FileNotFoundError, PermissionError, NotADirectoryError, IsADirectoryError)


class FetchError(Exception):
    """A fetch that failed after every attempt, with the last underlying error."""

    def __init__(self, url, attempts, last):
        self.url = url
        self.attempts = attempts
        self.last = last
        super().__init__("%s failed after %d attempt(s): %s: %s"
                         % (url, attempts, type(last).__name__, last))


class CommandError(Exception):
    """A command that exited non-zero, carrying its stderr so it can be classified."""

    def __init__(self, command, returncode, stderr):
        self.command = command
        self.returncode = returncode
        self.stderr = stderr or ""
        super().__init__("command failed (%d): %s" % (returncode, self.stderr.strip()[:200]))


def message_signature(exc):
    """A connection signature found in the exception's own text, or None."""
    text = str(exc or "").lower()
    for marker in TRANSIENT_STDERR:
        if marker in text:
            return marker
    return None


def is_transient(exc):
    """True when the failure is a brief connection problem worth retrying.

    The daemon message wins over the exception type: "tools daemon socket is not
    available" is retried whether it arrives as CommandError, RuntimeError, OSError or
    any other exception carrying that text.
    """
    if isinstance(exc, PERMANENT_OS_ERRORS):
        return False
    if message_signature(exc):
        return True
    if isinstance(exc, (subprocess.TimeoutExpired, TimeoutError, socket.timeout,
                        ConnectionError, ssl.SSLError, http.client.HTTPException)):
        return True
    if isinstance(exc, urllib.error.HTTPError):
        return exc.code in TRANSIENT_STATUS
    if isinstance(exc, urllib.error.URLError):
        reason = exc.reason
        if isinstance(reason, PERMANENT_OS_ERRORS):
            return False
        if isinstance(reason, (socket.timeout, TimeoutError, ConnectionError, OSError,
                               ssl.SSLError, http.client.HTTPException)):
            return True
        return False
    if isinstance(exc, OSError):
        return True          # sockets, name resolution (gaierror), resets; local paths excluded above
    return False


def signature(exc):
    """Stable key used to decide whether consecutive failures are 'the same error'."""
    if isinstance(exc, urllib.error.HTTPError):
        return "http-%d" % exc.code
    if isinstance(exc, CommandError):
        return "command:%s" % (message_signature(exc) or exc.returncode)
    if isinstance(exc, urllib.error.URLError) and exc.reason is not None:
        exc = exc.reason
    marker = message_signature(exc)
    if marker:
        return "message:" + marker
    return type(exc).__name__


class RetryPolicy:
    """Four attempts, 3 s / 8 s / 20 s waits, each with +/-20% jitter."""

    def __init__(self, attempts=4, delays=(3.0, 8.0, 20.0), jitter=0.2,
                 timeout=25.0, user_agent=DEFAULT_USER_AGENT):
        if attempts < 1:
            raise ValueError("attempts must be at least 1")
        self.attempts = attempts
        self.delays = tuple(delays)
        self.jitter = jitter
        self.timeout = timeout
        self.user_agent = user_agent

    def delay_for(self, retry_index, rand=random.random):
        """Wait before retry number `retry_index` (1-based), jittered by +/-jitter."""
        if not self.delays:
            return 0.0
        base = self.delays[min(retry_index - 1, len(self.delays) - 1)]
        factor = 1.0 + self.jitter * (2.0 * rand() - 1.0)
        return max(0.0, base * factor)


DEFAULT_POLICY = RetryPolicy()


def call(fn, policy=DEFAULT_POLICY, sleep=time.sleep, rand=random.random, on_retry=None):
    """Run `fn`, retrying only transient failures. Returns fn's value or raises the last error."""
    last = None
    for attempt in range(1, policy.attempts + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001 - classified below, never swallowed
            if not is_transient(exc):
                raise
            last = exc
            if attempt == policy.attempts:
                break
            delay = policy.delay_for(attempt, rand)
            if on_retry is not None:
                on_retry(attempt, delay, exc)
            sleep(delay)
    raise last


def fetch(url, policy=DEFAULT_POLICY, headers=None, sleep=time.sleep,
          rand=random.random, on_retry=None, opener=None):
    """GET a URL as bytes, retrying transient failures. Raises FetchError when all attempts fail."""
    hdrs = {"User-Agent": policy.user_agent}
    hdrs.update(headers or {})

    def once():
        req = urllib.request.Request(url, headers=hdrs)
        with (opener or urllib.request.build_opener()).open(req, timeout=policy.timeout) as res:
            return res.read()

    try:
        return call(once, policy=policy, sleep=sleep, rand=rand, on_retry=on_retry)
    except Exception as exc:  # noqa: BLE001
        if is_transient(exc):
            raise FetchError(url, policy.attempts, exc) from exc
        raise


def call_command(command, policy=DEFAULT_POLICY, sleep=time.sleep, rand=random.random,
                 on_retry=None, cwd=None, env=None, input_text=None):
    """Run a command, retrying only transient failures.

    A non-zero exit becomes CommandError; it is retried when its stderr carries one of
    the connection signatures above (for example "tools daemon socket is not available")
    and fails at once otherwise, so a real usage or data error is never retried.
    """
    def once():
        result = subprocess.run(command, capture_output=True, text=True, timeout=policy.timeout,
                                cwd=cwd, env=env, input=input_text)
        if result.returncode != 0:
            raise CommandError(command, result.returncode,
                               (result.stderr or "") + (result.stdout or ""))
        return result.stdout

    return call(once, policy=policy, sleep=sleep, rand=rand, on_retry=on_retry)


class BatchResult:
    """Outcome of a batch run: what succeeded, what was skipped, and how many pauses ran."""

    def __init__(self):
        self.ok = {}
        self.failed = {}
        self.pauses = 0
        self.attempts = 0

    @property
    def complete(self):
        return not self.failed

    def summary(self):
        return {"ok": len(self.ok), "failed": len(self.failed), "pauses": self.pauses,
                "attempts": self.attempts}


def run_batch(items, fn, policy=DEFAULT_POLICY, sleep=time.sleep, rand=random.random,
              log=None, pause_after=2, pause_range=(5.0, 10.0), key=None):
    """Run `fn` over `items`, retrying only failures.

    - A successful item is never run again, and its result is kept.
    - Only the item that failed is retried, per the retry policy.
    - After `pause_after` consecutive items fail with the same connection error, one
      shared pause of `pause_range` seconds runs before the remaining items, so the
      rest of the batch is not fired into a dead socket. One pause per streak.
    - An item whose retries are exhausted lands in `result.failed` and the batch moves on.
    """
    result = BatchResult()
    keyfn = key or (lambda item: item)

    def store(mapping, item, position, value):
        try:
            mapping[keyfn(item)] = value
        except TypeError:                     # an unhashable item (a dict) is keyed by position
            mapping[position] = value

    streak_sig = None
    streak = 0
    paused_for_streak = False
    for position, item in enumerate(items):
        attempts_here = {"n": 0}

        def attempt(item=item):
            attempts_here["n"] += 1
            result.attempts += 1
            return fn(item)

        try:
            store(result.ok, item, position, call(attempt, policy=policy, sleep=sleep, rand=rand))
            streak_sig, streak, paused_for_streak = None, 0, False
        except Exception as exc:  # noqa: BLE001 - a failed query is skipped, never fatal
            store(result.failed, item, position, exc)
            sig = signature(exc)
            if is_transient(exc) and sig == streak_sig:
                streak += 1
            elif is_transient(exc):
                streak_sig, streak, paused_for_streak = sig, 1, False
            else:
                streak_sig, streak, paused_for_streak = None, 0, False
            if streak >= pause_after and not paused_for_streak:
                pause = pause_range[0] + (pause_range[1] - pause_range[0]) * rand()
                if log is not None:
                    log("shared pause %.1fs after %d consecutive %s failures"
                        % (pause, streak, sig))
                sleep(pause)
                result.pauses += 1
                paused_for_streak = True
    return result
