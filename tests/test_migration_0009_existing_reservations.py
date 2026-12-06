import sqlite3
import unittest
from pathlib import Path

MIGRATION_DIR = Path(__file__).parents[1] / "migrations"
MIGRATIONS = (
    "0001_quota_ledger.sql",
    "0002_worker_runtime.sql",
    "0003_current_quota_window.sql",
    "0004_hold_on_usage_overrun.sql",
    "0005_reservation_lifecycle.sql",
    "0006_free_only_billing_lock.sql",
    "0007_atomic_quota_audit.sql",
    "0008_dispatch_phase_reconciliation.sql",
    "0009_resource_quota_units.sql",
)
PRE_0009 = MIGRATIONS[:-1]
NOW = 1_800_000_000_000
DAY_MS = 86_400_000


def apply_migrations(db, names):
    for name in names:
        db.executescript((MIGRATION_DIR / name).read_text(encoding="utf-8"))


def create_database(include_0009=False):
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    apply_migrations(db, MIGRATIONS if include_0009 else PRE_0009)
    return db


def add_provider_and_window(db, provider_id):
    db.execute(
        """
        INSERT INTO provider_controls (
          provider_id, free_status, enabled, billing_verified,
          official_evidence_verified, registry_evidence_valid_until_ms,
          human_approved, trial_approved, trial_ends_at_ms,
          restrictions_acknowledged, paid_path_enabled, auto_recharge_enabled,
          card_required, card_present, dispatch_hold, updated_at_ms
        ) VALUES (?, 'VERIFIED_FREE', 1, 1, 1, ?, 1, 0, NULL, 0, 0, 0, 0, 0, 0, ?)
        """,
        (provider_id, NOW + 7 * DAY_MS, NOW),
    )
    db.execute(
        """
        INSERT INTO provider_quota_windows (
          provider_id, window_id, quota_state, evidence_source,
          evidence_checked_at_ms, evidence_valid_until_ms,
          request_limit, token_limit, window_starts_at_ms, window_ends_at_ms
        ) VALUES (?, 'day-1', 'available', 'provider_dashboard', ?, ?, 10, 100000, ?, ?)
        """,
        (provider_id, NOW - 1000, NOW + 600_000, NOW - DAY_MS, NOW + 600_000),
    )


def reserve(db, provider_id, reservation_id, estimate=400):
    db.execute(
        """
        INSERT INTO quota_reservations (
          reservation_id, provider_id, window_id, estimated_tokens,
          status, created_at_ms, model_id, family_id
        ) VALUES (?, ?, 'day-1', ?, 'reserved', ?, 'test/model', 'test-family')
        """,
        (reservation_id, provider_id, estimate, NOW),
    )


def mark_dispatched(db, reservation_id, at_ms):
    db.execute(
        """
        UPDATE quota_reservations SET dispatch_started_at_ms=?
        WHERE reservation_id=? AND status='reserved'
        """,
        (at_ms, reservation_id),
    )


class Migration0009ExistingReservationsTests(unittest.TestCase):
    def setUp(self):
        self.db = create_database()
        self.seed_existing_rows()

    def tearDown(self):
        self.db.close()

    def seed_existing_rows(self):
        # A reservation that has crossed the dispatch boundary.
        add_provider_and_window(self.db, "provider-reserved-dispatched")
        reserve(self.db, "provider-reserved-dispatched", "r-reserved-dispatched")
        mark_dispatched(self.db, "r-reserved-dispatched", NOW + 1)

        # A reservation that has not yet crossed the dispatch boundary.
        add_provider_and_window(self.db, "provider-reserved-pending")
        reserve(self.db, "provider-reserved-pending", "r-reserved-pending")

        # A settled reservation with verified usage.
        add_provider_and_window(self.db, "provider-settled")
        reserve(self.db, "provider-settled", "r-settled")
        mark_dispatched(self.db, "r-settled", NOW + 1)
        self.db.execute(
            """
            UPDATE quota_reservations
            SET status='settled', actual_tokens=30,
                input_tokens=20, output_tokens=10, settled_at_ms=?
            WHERE reservation_id='r-settled'
            """,
            (NOW + 2,),
        )

        # A pre-dispatch release, which is the only safe release path.
        add_provider_and_window(self.db, "provider-released")
        reserve(self.db, "provider-released", "r-released")
        self.db.execute(
            """
            UPDATE quota_reservations
            SET status='released', terminal_reason='adapter_confirmed_not_sent',
                settled_at_ms=?
            WHERE reservation_id='r-released'
            """,
            (NOW + 2,),
        )

        # An uncertain post-dispatch outcome remains conservatively reserved.
        add_provider_and_window(self.db, "provider-unknown")
        reserve(self.db, "provider-unknown", "r-unknown")
        mark_dispatched(self.db, "r-unknown", NOW + 1)
        self.db.execute(
            """
            UPDATE quota_reservations
            SET status='unknown', terminal_reason='unknown_outcome',
                settled_at_ms=?
            WHERE reservation_id='r-unknown'
            """,
            (NOW + 2,),
        )
        self.db.commit()

    def test_backfill_preserves_reserved_and_terminal_rows(self):
        before = self.db.execute(
            """
            SELECT reservation_id, status, estimated_tokens, actual_tokens,
                   dispatch_started_at_ms, settled_at_ms, terminal_reason
            FROM quota_reservations ORDER BY reservation_id
            """
        ).fetchall()

        apply_migrations(self.db, ("0009_resource_quota_units.sql",))

        after = self.db.execute(
            """
            SELECT reservation_id, status, estimated_tokens, actual_tokens,
                   dispatch_started_at_ms, settled_at_ms, terminal_reason,
                   quota_unit, estimated_units, actual_units,
                   input_units_per_token, output_units_per_token
            FROM quota_reservations ORDER BY reservation_id
            """
        ).fetchall()

        self.assertEqual(len(after), 5)
        for old, new in zip(before, after):
            self.assertEqual(new[:7], old)
            self.assertEqual(new[7], "tokens")
            self.assertEqual(new[8], old[2])
            self.assertEqual(new[9], old[3])
            self.assertEqual(new[10:], (1, 1))

    def test_quota_window_unit_counters_match_legacy_counters(self):
        apply_migrations(self.db, ("0009_resource_quota_units.sql",))
        rows = self.db.execute(
            """
            SELECT token_limit, unit_limit, used_tokens, used_units,
                   reserved_tokens, reserved_units
            FROM provider_quota_windows ORDER BY provider_id
            """
        ).fetchall()
        self.assertEqual(len(rows), 5)
        for token_limit, unit_limit, used_tokens, used_units, reserved_tokens, reserved_units in rows:
            self.assertEqual(unit_limit, token_limit)
            self.assertEqual(used_units, used_tokens)
            self.assertEqual(reserved_units, reserved_tokens)

    def test_lifecycle_trigger_is_restored_and_still_enforces_terminal_rows(self):
        apply_migrations(self.db, ("0009_resource_quota_units.sql",))
        trigger = self.db.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='quota_reservations_validate_update'"
        ).fetchone()[0]
        self.assertEqual(trigger, 1)

        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE quota_reservations SET estimated_units=1 WHERE reservation_id='r-settled'"
            )

    def test_reserved_rows_remain_immutable_except_dispatch_transition(self):
        apply_migrations(self.db, ("0009_resource_quota_units.sql",))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE quota_reservations SET estimated_units=1 WHERE reservation_id='r-reserved-pending'"
            )

    def test_a_dispatched_reservation_can_still_settle_after_migration(self):
        apply_migrations(self.db, ("0009_resource_quota_units.sql",))
        self.db.execute(
            """
            UPDATE quota_reservations
            SET status='settled', actual_tokens=50, actual_units=50,
                input_tokens=30, output_tokens=20, settled_at_ms=?
            WHERE reservation_id='r-reserved-dispatched'
            """,
            (NOW + 3,),
        )
        state = self.db.execute(
            "SELECT status, actual_units FROM quota_reservations WHERE reservation_id='r-reserved-dispatched'"
        ).fetchone()
        self.assertEqual(state, ("settled", 50))


class Migration0009FreshDatabaseTests(unittest.TestCase):
    def test_fresh_database_applies_all_migrations(self):
        db = create_database(include_0009=True)
        try:
            count = db.execute("SELECT COUNT(*) FROM quota_reservations").fetchone()[0]
            trigger = db.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='quota_reservations_validate_update'"
            ).fetchone()[0]
            self.assertEqual(count, 0)
            self.assertEqual(trigger, 1)
        finally:
            db.close()


if __name__ == "__main__":
    unittest.main()
