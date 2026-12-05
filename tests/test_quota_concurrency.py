import concurrent.futures
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

MIGRATION_DIR = Path(__file__).parents[1] / "migrations"
NOW = 1_800_000_000_000
CONCURRENCY = 16


class QuotaConcurrencyTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.database_path = str(Path(self.tempdir.name) / "quota-concurrency.sqlite3")
        connection = sqlite3.connect(self.database_path, timeout=30, isolation_level=None)
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA journal_mode = WAL")
        for migration in (
            "0001_quota_ledger.sql",
            "0002_worker_runtime.sql",
            "0003_current_quota_window.sql",
            "0004_hold_on_usage_overrun.sql",
            "0005_reservation_lifecycle.sql",
            "0006_free_only_billing_lock.sql",
            "0007_atomic_quota_audit.sql",
            "0008_dispatch_phase_reconciliation.sql",
        ):
            connection.executescript(
                (MIGRATION_DIR / migration).read_text(encoding="utf-8")
            )

        connection.execute("""
            INSERT INTO provider_controls (
              provider_id, free_status, enabled, billing_verified,
              official_evidence_verified, registry_evidence_valid_until_ms,
              human_approved, trial_approved, trial_ends_at_ms,
              restrictions_acknowledged, paid_path_enabled, auto_recharge_enabled,
              card_required, card_present, dispatch_hold, updated_at_ms
            ) VALUES (
              'concurrent-test-provider','VERIFIED_FREE',1,1,1,?,
              1,0,NULL,0,0,0,0,0,0,?
            )
        """, (NOW + 7 * 24 * 60 * 60 * 1000, NOW))

        for window_id in ("day-a", "day-b"):
            connection.execute("""
                INSERT INTO provider_quota_windows (
                  provider_id, window_id, quota_state, evidence_source,
                  evidence_checked_at_ms, evidence_valid_until_ms,
                  request_limit, token_limit, window_starts_at_ms, window_ends_at_ms
                ) VALUES (
                  'concurrent-test-provider',?,'available','provider_dashboard',
                  ?,?,10,10000,?,?
                )
            """, (
                window_id, NOW - 1000, NOW + 60_000,
                NOW - 86_400_000, NOW + 60_000,
            ))
        connection.close()

    def tearDown(self):
        self.tempdir.cleanup()

    def connect(self):
        connection = sqlite3.connect(
            self.database_path, timeout=30, isolation_level=None
        )
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 30000")
        return connection

    def test_simultaneous_reservations_lock_provider_across_windows(self):
        barrier = threading.Barrier(CONCURRENCY)
        all_attempts_finished = threading.Event()
        lock = threading.Lock()
        state = {
            "attempts": 0,
            "successes": [],
            "rejections": [],
            "unexpected": [],
        }

        def attempt(index):
            connection = self.connect()
            reservation_id = f"concurrent-reservation-{index:02d}"
            window_id = "day-a" if index % 2 == 0 else "day-b"
            inserted = False
            try:
                barrier.wait(timeout=15)
                try:
                    connection.execute("""
                        INSERT INTO quota_reservations (
                          reservation_id, provider_id, window_id, estimated_tokens,
                          status, created_at_ms, model_id, family_id
                        ) VALUES (?, 'concurrent-test-provider', ?, 1000,
                                  'reserved', ?, 'test/concurrent-model', 'test-family')
                    """, (reservation_id, window_id, NOW))
                    inserted = True
                except sqlite3.IntegrityError as error:
                    message = str(error)
                    with lock:
                        state["rejections"].append(message)
                        if "QUOTA_RESERVATION_PENDING_RECONCILIATION" not in message:
                            state["unexpected"].append(message)
                except Exception as error:
                    with lock:
                        state["unexpected"].append(repr(error))
                finally:
                    with lock:
                        state["attempts"] += 1
                        if state["attempts"] == CONCURRENCY:
                            all_attempts_finished.set()

                if inserted:
                    # Keep the winning reservation pending until every competing
                    # insert has reached the database.
                    if not all_attempts_finished.wait(timeout=15):
                        raise AssertionError("Concurrent insert attempts did not finish")
                    connection.execute("""
                        UPDATE quota_reservations
                        SET dispatch_started_at_ms=?
                        WHERE reservation_id=? AND status='reserved'
                          AND dispatch_started_at_ms IS NULL
                    """, (NOW + 1, reservation_id))
                    connection.execute("""
                        UPDATE quota_reservations
                        SET status='settled', actual_tokens=80,
                            input_tokens=50, output_tokens=30, settled_at_ms=?,
                            terminal_reason='quota_settlement'
                        WHERE reservation_id=? AND status='reserved'
                    """, (NOW + 2, reservation_id))
                    with lock:
                        state["successes"].append((reservation_id, window_id))
                return
            except Exception as error:
                with lock:
                    state["unexpected"].append(repr(error))
                    if not all_attempts_finished.is_set():
                        state["attempts"] += 1
                        if state["attempts"] >= CONCURRENCY:
                            all_attempts_finished.set()
            finally:
                connection.close()

        with concurrent.futures.ThreadPoolExecutor(max_workers=CONCURRENCY) as pool:
            futures = [pool.submit(attempt, index) for index in range(CONCURRENCY)]
            for future in futures:
                future.result(timeout=45)

        self.assertEqual(state["attempts"], CONCURRENCY)
        self.assertEqual(state["unexpected"], [])
        self.assertEqual(len(state["successes"]), 1)
        self.assertEqual(len(state["rejections"]), CONCURRENCY - 1)
        self.assertTrue(all(
            "QUOTA_RESERVATION_PENDING_RECONCILIATION" in message
            for message in state["rejections"]
        ))

        connection = self.connect()
        try:
            totals = connection.execute("""
                SELECT
                  SUM(used_requests), SUM(used_tokens),
                  SUM(reserved_requests), SUM(reserved_tokens)
                FROM provider_quota_windows
                WHERE provider_id='concurrent-test-provider'
            """).fetchone()
            self.assertEqual(totals, (1, 80, 0, 0))

            audit_count = connection.execute("""
                SELECT COUNT(*) FROM provider_audit_events
                WHERE provider_id='concurrent-test-provider'
                  AND event_type='provider_call_completed'
            """).fetchone()[0]
            self.assertEqual(audit_count, 1)

            provider_hold = connection.execute("""
                SELECT dispatch_hold FROM provider_controls
                WHERE provider_id='concurrent-test-provider'
            """).fetchone()
            self.assertEqual(provider_hold, (0,))
        finally:
            connection.close()


if __name__ == "__main__":
    unittest.main()
