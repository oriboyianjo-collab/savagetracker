#!/usr/bin/env python3
"""One seam between the pipeline steps and the three consistency modules.

NOT CONNECTED YET. Nothing imports this module, no running step calls it, and it changes
no behaviour. The steps that use it run outside this repository, so it exists so the
wiring can be reviewed in one place: each step needs one call instead of knowing about the
three modules, and every behaviour stays in the already-reviewed
``news_archive_snapshot``, ``index_membership`` and ``fetch_retry``.

Three insertion points, in pipeline order:

1. Scanning step - ``scan(queries, run_one)`` and ``search(command)``
   Wrap the query loop so a transient connection failure retries only the failed query
   and never re-runs one that succeeded.

2. Comparison step - ``open_archive()`` and ``before_publish(snapshot, whats_new)``
   Read the archive once as one consistent version before deciding what is new, then
   re-check that version immediately before the write; if it moved, the archive is
   re-read and the comparison re-run against the saved scan results.

3. Publishing step - ``refresh_indexes()`` and ``may_publish(symbols)``
   Refresh the cached constituent lists once a day after the US close, and gate a new
   card on the company being in the S&P 500 or the Nasdaq-100.

Standard library only.
"""

import json

import fetch_retry
import index_membership
import news_archive_snapshot


class PipelineHooks:
    """Thin pass-throughs; all behaviour lives in the three modules."""

    def __init__(self, repo="oriboyianjo-collab/savagetracker",
                 base_url=news_archive_snapshot.LIVE_BASE, cache_path=None,
                 mode="manifest", log=print, policy=None, fetch=None, now=None):
        self.log = log or (lambda *_: None)
        self.policy = policy or fetch_retry.DEFAULT_POLICY
        self.archive = news_archive_snapshot.ArchiveReader(
            mode=mode, base_url=base_url, repo=repo, fetch=fetch, policy=self.policy, log=self.log)
        self.membership = index_membership.IndexMembership(
            cache_path=cache_path or index_membership.DEFAULT_CACHE, fetch=fetch,
            log=self.log, policy=self.policy, now=now)

    # -- 1. scanning step ----------------------------------------------------

    def scan(self, queries, run_one, key=None):
        """Run the scan queries, retrying only the ones that fail with a connection error.

        Returns the BatchResult: `.ok` holds the completed results (never re-run),
        `.failed` the queries to leave for the next round.
        """
        return fetch_retry.run_batch(queries, run_one, policy=self.policy, log=self.log, key=key)

    def search(self, command):
        """Run one search command, retrying only transient connection failures."""
        return fetch_retry.call_command(command, policy=self.policy)

    # -- 2. comparison step --------------------------------------------------

    def open_archive(self):
        """Read the whole archive as one consistent version."""
        return self.archive.read()

    def before_publish(self, snapshot, whats_new):
        """Last check before the write. Re-reads the archive only if its version moved."""
        return self.archive.gate_before_publish(snapshot, whats_new)

    # -- 3. publishing step --------------------------------------------------

    def refresh_indexes(self):
        """Refresh the cached constituent lists when the daily window is due."""
        return self.membership.ensure_fresh()

    def may_publish(self, symbols):
        """Whether a new card may be published for these symbols.

        A card with no symbols (macro, geopolitics) is always allowed. A card with
        symbols is allowed when at least one of them is a member; a company outside both
        indexes is refused, and an index whose list is missing counts as unknown, not as
        a refusal.
        """
        wanted = [symbols] if isinstance(symbols, str) else list(symbols or [])
        wanted = [symbol for symbol in wanted if symbol]
        if not wanted:
            return True, "no-symbols"
        reasons = []
        for symbol in wanted:
            eligible, indexes, reason = self.membership.check(symbol)
            if eligible:
                return True, "%s:%s" % (symbol, reason)
            reasons.append("%s:%s" % (symbol, reason))
        return False, "outside-universe " + " ".join(reasons)


def main(argv=None):
    """Read-only smoke check: prints what the wiring would do, changes nothing."""
    hooks = PipelineHooks()
    snapshot = hooks.open_archive()
    hooks.refresh_indexes()
    print(json.dumps({"archive": snapshot.summary(),
                      "membership": {"sp500": len(hooks.membership.members(index_membership.SP500)),
                                     "ndx": len(hooks.membership.members(index_membership.NDX))},
                      "gate": hooks.may_publish(["AAPL"]),
                      "outside": hooks.may_publish(["ZZZZ"]),
                      "macro": hooks.may_publish([])}, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
