#!/usr/bin/env python3
"""Tests for automation/fetch_retry.py (retries for brief connection failures).

Run: python3 tests/fetch-retry-test.py
No network, no real sleeping. The command tests run tiny local shell commands.
"""

import os
import socket
import subprocess
import sys
import unittest
import urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "automation"))

import fetch_retry as fr  # noqa: E402


class FakeSleep:
    def __init__(self):
        self.calls = []

    def __call__(self, seconds):
        self.calls.append(round(seconds, 6))


def http_error(code, url="https://example.test/x"):
    return urllib.error.HTTPError(url, code, "boom", {}, None)


class CallTests(unittest.TestCase):
    def test_success_first_try_does_not_sleep(self):
        sleep = FakeSleep()
        self.assertEqual(fr.call(lambda: "ok", sleep=sleep), "ok")
        self.assertEqual(sleep.calls, [])

    def test_transient_failure_retried_three_times_with_3_8_20(self):
        sleep = FakeSleep()
        calls = {"n": 0}

        def flaky():
            calls["n"] += 1
            if calls["n"] < 4:
                raise ConnectionResetError("socket gone")
            return "done"

        self.assertEqual(fr.call(flaky, sleep=sleep, rand=lambda: 0.5), "done")
        self.assertEqual(calls["n"], 4)                       # first attempt + 3 retries
        self.assertEqual(sleep.calls, [3.0, 8.0, 20.0])       # rand 0.5 = no jitter

    def test_jitter_is_plus_minus_20_percent(self):
        policy = fr.RetryPolicy()
        self.assertAlmostEqual(policy.delay_for(1, rand=lambda: 0.0), 2.4)
        self.assertAlmostEqual(policy.delay_for(1, rand=lambda: 1.0), 3.6)
        self.assertAlmostEqual(policy.delay_for(3, rand=lambda: 1.0), 24.0)

    def test_429_and_5xx_are_transient(self):
        for code in (429, 500, 502, 503, 504):
            self.assertTrue(fr.is_transient(http_error(code)), code)

    def test_4xx_other_than_429_is_not_retried(self):
        sleep = FakeSleep()
        calls = {"n": 0}

        def gone():
            calls["n"] += 1
            raise http_error(404)

        with self.assertRaises(urllib.error.HTTPError):
            fr.call(gone, sleep=sleep)
        self.assertEqual(calls["n"], 1)
        self.assertEqual(sleep.calls, [])

    def test_timeout_is_transient_and_gives_up_after_four_attempts(self):
        sleep = FakeSleep()
        calls = {"n": 0}

        def always():
            calls["n"] += 1
            raise socket.timeout("timed out")

        with self.assertRaises(socket.timeout):
            fr.call(always, sleep=sleep, rand=lambda: 0.5)
        self.assertEqual(calls["n"], 4)
        self.assertEqual(sleep.calls, [3.0, 8.0, 20.0])

    def test_bad_input_is_not_retried(self):
        sleep = FakeSleep()
        with self.assertRaises(ValueError):
            fr.call(lambda: (_ for _ in ()).throw(ValueError("bad data")), sleep=sleep)
        self.assertEqual(sleep.calls, [])

    def test_local_filesystem_errors_are_not_transient(self):
        for error in (FileNotFoundError("no such file"), PermissionError("denied"),
                      NotADirectoryError("nope")):
            self.assertFalse(fr.is_transient(error), type(error).__name__)
            sleep = FakeSleep()
            with self.assertRaises(type(error)):
                fr.call(lambda error=error: (_ for _ in ()).throw(error), sleep=sleep)
            self.assertEqual(sleep.calls, [])

    def test_daemon_socket_error_is_transient(self):
        error = fr.CommandError(["tools", "search"], 1,
                                "Error: tools daemon socket is not available")
        self.assertTrue(fr.is_transient(error))
        self.assertEqual(fr.signature(error), "command:daemon socket is not available")

    def test_other_command_failures_are_not_transient(self):
        error = fr.CommandError(["tools", "search"], 2, "Error: unknown argument --bogus")
        self.assertFalse(fr.is_transient(error))

    def test_daemon_message_is_transient_whatever_raises_it(self):
        message = "Error: tools daemon socket is not available"
        for error in (RuntimeError(message), OSError(message), Exception(message),
                      fr.CommandError(["tools", "search"], 1, message)):
            self.assertTrue(fr.is_transient(error), type(error).__name__)

    def test_daemon_message_retried_when_raised_as_a_plain_exception(self):
        sleep = FakeSleep()
        calls = {"n": 0}

        def flaky():
            calls["n"] += 1
            if calls["n"] < 2:
                raise RuntimeError("tools daemon socket is not available")
            return "ok"

        self.assertEqual(fr.call(flaky, sleep=sleep, rand=lambda: 0.5), "ok")
        self.assertEqual(calls["n"], 2)
        self.assertEqual(sleep.calls, [3.0])

    def test_name_resolution_failure_is_transient(self):
        error = socket.gaierror(-3, "Temporary failure in name resolution")
        self.assertTrue(fr.is_transient(error))
        sleep = FakeSleep()
        with self.assertRaises(socket.gaierror):
            fr.call(lambda: (_ for _ in ()).throw(error), sleep=sleep, rand=lambda: 0.5)
        self.assertEqual(sleep.calls, [3.0, 8.0, 20.0])

    def test_plain_oserror_is_transient(self):
        self.assertTrue(fr.is_transient(OSError(111, "Connection refused")))
        self.assertTrue(fr.is_transient(ConnectionResetError("reset")))

    def test_command_timeout_is_transient(self):
        error = subprocess.TimeoutExpired(["tools", "search"], 25)
        self.assertTrue(fr.is_transient(error))


class CommandTests(unittest.TestCase):
    def test_transient_command_failure_is_retried(self):
        sleep = FakeSleep()
        retries = []
        with self.assertRaises(fr.CommandError):
            fr.call_command(["sh", "-c", "echo 'Error: tools daemon socket is not available' >&2; exit 1"],
                            sleep=sleep, rand=lambda: 0.5,
                            on_retry=lambda attempt, delay, exc: retries.append(attempt))
        self.assertEqual(retries, [1, 2, 3])                  # four attempts, three retries
        self.assertEqual(sleep.calls, [3.0, 8.0, 20.0])

    def test_permanent_command_failure_fails_once(self):
        sleep = FakeSleep()
        with self.assertRaises(fr.CommandError):
            fr.call_command(["sh", "-c", "echo 'Error: unknown argument' >&2; exit 2"],
                            sleep=sleep)
        self.assertEqual(sleep.calls, [])

    def test_command_that_times_out_is_retried(self):
        sleep = FakeSleep()
        retries = []
        policy = fr.RetryPolicy(timeout=0.3)
        with self.assertRaises(subprocess.TimeoutExpired):
            fr.call_command([sys.executable, "-c", "import time; time.sleep(5)"],
                            policy=policy, sleep=sleep, rand=lambda: 0.5,
                            on_retry=lambda attempt, delay, exc: retries.append(type(exc).__name__))
        self.assertEqual(retries, ["TimeoutExpired"] * 3)
        self.assertEqual(sleep.calls, [3.0, 8.0, 20.0])

    def test_successful_command_runs_once(self):
        sleep = FakeSleep()
        self.assertEqual(fr.call_command(["sh", "-c", "echo hi"], sleep=sleep).strip(), "hi")
        self.assertEqual(sleep.calls, [])


class BatchTests(unittest.TestCase):
    def test_successes_are_kept_and_never_rerun(self):
        sleep = FakeSleep()
        seen = []

        def fn(item):
            seen.append(item)
            if item == 2:
                raise http_error(503)
            return item * 10

        result = fr.run_batch([1, 2, 3], fn, sleep=sleep, rand=lambda: 0.5)
        self.assertEqual(result.ok, {1: 10, 3: 30})
        self.assertEqual(list(result.failed), [2])
        self.assertEqual(seen.count(1), 1)
        self.assertEqual(seen.count(3), 1)
        self.assertEqual(seen.count(2), 4)      # only the failed item is retried

    def test_shared_pause_after_two_same_connection_failures(self):
        sleep = FakeSleep()
        failures = {"n": 0}

        def fn(item):
            failures["n"] += 1
            raise ConnectionResetError("socket gone")

        result = fr.run_batch([1, 2, 3, 4], fn, sleep=sleep, rand=lambda: 0.0)
        self.assertEqual(result.pauses, 1)                    # one shared pause per streak
        self.assertEqual(sleep.calls.count(5.0), 1)           # 5-10 s window, rand 0.0 = 5.0 s
        self.assertEqual(len(result.failed), 4)

    def test_no_pause_for_a_single_failure_or_for_permanent_errors(self):
        sleep = FakeSleep()
        result = fr.run_batch([1, 2], lambda item: 1 / 0 if item == 1 else item,
                              sleep=sleep, rand=lambda: 0.5)
        self.assertEqual(result.pauses, 0)
        self.assertEqual(sleep.calls, [])
        self.assertEqual(result.ok, {2: 2})

    def test_clean_batch_never_sleeps(self):
        sleep = FakeSleep()
        result = fr.run_batch(range(5), lambda item: item, sleep=sleep)
        self.assertTrue(result.complete)
        self.assertEqual(sleep.calls, [])
        self.assertEqual(result.summary(), {"ok": 5, "failed": 0, "pauses": 0, "attempts": 5})


if __name__ == "__main__":
    unittest.main(verbosity=2)
