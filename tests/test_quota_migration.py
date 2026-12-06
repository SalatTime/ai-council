import re
import sqlite3
import unittest
from pathlib import Path

MIGRATION_DIR = Path(__file__).parents[1] / "migrations"
NOW = 1_800_000_000_000

class QuotaMigrationTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        for migration in (
            "0001_quota_ledger.sql",
            "0002_worker_runtime.sql",
            "0003_current_quota_window.sql",
            "0004_hold_on_usage_overrun.sql",
            "0005_reservation_lifecycle.sql",
            "0006_free_only_billing_lock.sql",
            "0007_atomic_quota_audit.sql",
            "0008_dispatch_phase_reconciliation.sql",
            "0009_resource_quota_units.sql",
        ):
            self.db.executescript((MIGRATION_DIR / migration).read_text(encoding="utf-8"))
        self.db.execute("""
            INSERT INTO provider_controls (
              provider_id, free_status, enabled, billing_verified,
              official_evidence_verified, registry_evidence_valid_until_ms,
              human_approved, trial_approved, trial_ends_at_ms,
              restrictions_acknowledged, paid_path_enabled, auto_recharge_enabled,
              card_required, card_present, dispatch_hold, updated_at_ms
            ) VALUES ('p1','VERIFIED_FREE',1,1,1,?,1,0,NULL,0,0,0,0,0,0,?)
        """, (NOW + 7 * 24 * 60 * 60 * 1000, NOW))
        self.db.execute("""
            INSERT INTO provider_quota_windows (
              provider_id, window_id, quota_state, evidence_source,
              evidence_checked_at_ms, evidence_valid_until_ms,
              request_limit, token_limit, window_starts_at_ms, window_ends_at_ms
            ) VALUES ('p1','day-1','available','provider_dashboard',?,?,2,1000,?,?)
        """, (NOW - 1000, NOW + 60_000, NOW - 86_400_000, NOW + 60_000))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    def reserve_before_dispatch(self, reservation_id, tokens=400):
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              status, created_at_ms, model_id, family_id
            ) VALUES (?, 'p1', 'day-1', ?, 'reserved', ?, 'test/model', 'test-family')
        """, (reservation_id, tokens, NOW))

    def reserve(self, reservation_id, tokens=400):
        self.reserve_before_dispatch(reservation_id, tokens)
        self.db.execute("""
            UPDATE quota_reservations SET dispatch_started_at_ms=?
            WHERE reservation_id=? AND status='reserved'
        """, (NOW + 1, reservation_id))

    def reconcile_stale_reservations(self, now, batch_size=5):
        released = self.db.execute("""
            UPDATE quota_reservations
            SET status='released', terminal_reason='reservation_expired_before_dispatch', settled_at_ms=?
            WHERE reservation_id IN (
              SELECT reservation_id FROM quota_reservations
              WHERE status='reserved' AND dispatch_started_at_ms IS NULL AND created_at_ms<=?
              ORDER BY created_at_ms ASC LIMIT ?
            )
        """, (now, now - 120000, batch_size))
        unknown = self.db.execute("""
            UPDATE quota_reservations
            SET status='unknown', terminal_reason='dispatch_timeout_unknown', settled_at_ms=?
            WHERE reservation_id IN (
              SELECT reservation_id FROM quota_reservations
              WHERE status='reserved' AND dispatch_started_at_ms IS NOT NULL AND dispatch_started_at_ms<=?
              ORDER BY dispatch_started_at_ms ASC LIMIT ?
            )
        """, (now, now - 1800000, batch_size))
        return released.rowcount, unknown.rowcount

    def create_neuron_model(
        self, model_id="model", family_id="family",
        input_rate=5500, output_rate=36400,
    ):
        self.db.execute("""
            INSERT INTO provider_models (
              provider_id, model_id, family_id, adapter_id, enabled,
              quota_unit, input_units_per_token, output_units_per_token
            ) VALUES ('p1', ?, ?, 'cloudflare-workers-ai', 0,
                      'micro_neurons', ?, ?)
        """, (model_id, family_id, input_rate, output_rate))

    def create_neuron_window(self, window_id="neurons-day", limit=10_000_000_000):
        self.db.execute("""
            INSERT INTO provider_quota_windows (
              provider_id, window_id, quota_state, evidence_source,
              evidence_checked_at_ms, evidence_valid_until_ms,
              request_limit, token_limit, window_starts_at_ms, window_ends_at_ms,
              quota_unit, unit_limit
            ) VALUES (
              'p1', ?, 'available', 'provider_dashboard', ?, ?,
              20, 0, ?, ?, 'micro_neurons', ?
            )
        """, (
            window_id, NOW - 1000, NOW + 60_000,
            NOW - 86_400_000, NOW + 60_000, limit,
        ))

    def test_atomic_reservation_accounts_reserved_capacity(self):
        self.reserve("r1", 400)
        row = self.db.execute("""
            SELECT reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(row, (1, 400))

    def test_rejects_request_over_daily_request_limit(self):
        self.reserve("r1", 100)
        self.db.execute("""
            UPDATE quota_reservations SET status='settled', actual_tokens=100,
                input_tokens=60, output_tokens=40, settled_at_ms=?
            WHERE reservation_id='r1'
        """, (NOW + 1,))
        self.reserve("r2", 100)
        self.db.execute("""
            UPDATE quota_reservations SET status='settled', actual_tokens=100,
                input_tokens=60, output_tokens=40, settled_at_ms=?
            WHERE reservation_id='r2'
        """, (NOW + 2,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("r3", 100)

    def test_rejects_token_reservation_over_daily_limit(self):
        self.reserve("r1", 700)
        self.db.execute("""
            UPDATE quota_reservations SET status='settled', actual_tokens=700,
                input_tokens=500, output_tokens=200, settled_at_ms=?
            WHERE reservation_id='r1'
        """, (NOW + 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("r2", 400)

    def test_settlement_moves_reserved_to_actual_usage(self):
        self.reserve("r1", 400)
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=250, input_tokens=200, output_tokens=50, settled_at_ms=?
            WHERE reservation_id='r1'
        """, (NOW + 1,))
        row = self.db.execute("""
            SELECT used_requests, used_tokens, reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(row, (1, 250, 0, 0))
        audit = self.db.execute("""
            SELECT event_type, provider_id, model_id, family_id,
                   input_tokens, output_tokens, reason, occurred_at_ms
            FROM provider_audit_events
            WHERE event_id='quota-reservation:r1:settled'
        """).fetchone()
        self.assertEqual(audit, (
            "provider_call_completed", "p1", "test/model", "test-family",
            200, 50, "quota_settlement", NOW + 1,
        ))

    def test_settlement_requires_verified_actual_usage(self):
        self.reserve("r-null-usage", 400)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='settled', actual_tokens=NULL, input_tokens=20, output_tokens=30, settled_at_ms=?
                WHERE reservation_id='r-null-usage'
            """, (NOW + 1,))
        row = self.db.execute("""
            SELECT status FROM quota_reservations
            WHERE reservation_id='r-null-usage'
        """).fetchone()
        self.assertEqual(row, ("reserved",))

    def test_terminal_reservation_cannot_be_reopened_or_rewritten(self):
        self.reserve("r-terminal", 400)
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=250, input_tokens=200, output_tokens=50, settled_at_ms=?
            WHERE reservation_id='r-terminal'
        """, (NOW + 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations SET status='reserved'
                WHERE reservation_id='r-terminal'
            """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations SET estimated_tokens=1
                WHERE reservation_id='r-terminal'
            """)

    def test_reserved_reservation_identity_cannot_be_rewritten(self):
        self.reserve("r-immutable", 400)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET provider_id='other-provider', status='settled',
                    actual_tokens=100, input_tokens=70, output_tokens=30, settled_at_ms=?
                WHERE reservation_id='r-immutable'
            """, (NOW + 1,))

    def test_overrun_records_actual_usage_and_atomically_holds_provider(self):
        self.reserve("r-overrun", 400)
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=1200, input_tokens=800, output_tokens=400, settled_at_ms=?
            WHERE reservation_id='r-overrun'
        """, (NOW + 1,))
        usage = self.db.execute("""
            SELECT used_requests, used_tokens, reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        hold = self.db.execute("""
            SELECT dispatch_hold, hold_reason, updated_at_ms
            FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        self.assertEqual(usage, (1, 1200, 0, 0))
        self.assertEqual(hold, (1, "usage_exceeded_reservation", NOW + 1))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("r-after-overrun", 100)

    def test_release_returns_capacity_only_for_confirmed_not_sent(self):
        self.reserve_before_dispatch("r1", 400)
        self.db.execute("""
            UPDATE quota_reservations SET status='released', terminal_reason='adapter_confirmed_not_sent', settled_at_ms=?
            WHERE reservation_id='r1'
        """, (NOW + 1,))
        row = self.db.execute("""
            SELECT reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(row, (0, 0))

    def test_dispatched_reservation_cannot_be_released_even_if_adapter_claims_not_sent(self):
        self.reserve("r-dispatched", 400)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='released', terminal_reason='adapter_confirmed_not_sent', settled_at_ms=?
                WHERE reservation_id='r-dispatched'
            """, (NOW + 2,))
        row = self.db.execute("""
            SELECT status, dispatch_started_at_ms FROM quota_reservations
            WHERE reservation_id='r-dispatched'
        """).fetchone()
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(row, ("reserved", NOW + 1))
        self.assertEqual(counters, (1, 400))

    def test_unknown_outcome_keeps_reservation_and_holds_provider(self):
        self.reserve("r1", 400)
        self.db.execute("""
            UPDATE quota_reservations SET status='unknown', terminal_reason='unknown_outcome', settled_at_ms=?
            WHERE reservation_id='r1'
        """, (NOW + 1,))
        held = self.db.execute("""
            SELECT dispatch_hold, hold_reason FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        reserved = self.db.execute("""
            SELECT reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(held, (1, "unknown_outcome"))
        self.assertEqual(reserved, (1, 400))
        audit = self.db.execute("""
            SELECT event_type, reason FROM provider_audit_events
            WHERE event_id='quota-reservation:r1:unknown'
        """).fetchone()
        self.assertEqual(audit, ("provider_unknown_outcome", "unknown_outcome"))

    def test_paid_or_unverified_provider_is_blocked(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE provider_controls SET paid_path_enabled=1 WHERE provider_id='p1'
            """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE provider_controls SET auto_recharge_enabled=1 WHERE provider_id='p1'
            """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE provider_controls SET card_required=1 WHERE provider_id='p1'
            """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE provider_controls SET card_present=1 WHERE provider_id='p1'
            """)
        self.reserve("r1", 100)

    def test_billing_lock_rejects_unsafe_provider_insert(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO provider_controls (
                  provider_id, paid_path_enabled, auto_recharge_enabled,
                  card_required, card_present, updated_at_ms
                ) VALUES ('unsafe', 1, 0, 0, 0, ?)
            """, (NOW,))

    def test_billing_lock_allows_explicit_free_only_provider_insert(self):
        self.db.execute("""
            INSERT INTO provider_controls (
              provider_id, paid_path_enabled, auto_recharge_enabled,
              card_required, card_present, updated_at_ms
            ) VALUES ('safe', 0, 0, 0, 0, ?)
        """, (NOW,))
        row = self.db.execute("""
            SELECT paid_path_enabled, auto_recharge_enabled, card_required, card_present
            FROM provider_controls WHERE provider_id='safe'
        """).fetchone()
        self.assertEqual(row, (0, 0, 0, 0))

    def test_stale_quota_evidence_is_blocked(self):
        self.db.execute("""
            UPDATE provider_quota_windows SET evidence_valid_until_ms=?
            WHERE provider_id='p1' AND window_id='day-1'
        """, (NOW - 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("r1", 100)

    def test_trial_requires_explicit_approval_in_persistent_gate(self):
        self.db.execute("""
            UPDATE provider_controls SET free_status='TRIAL_ONLY', trial_approved=0
            WHERE provider_id='p1'
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("trial-unapproved", 100)
        self.db.execute("""
            UPDATE provider_controls SET trial_approved=1, trial_ends_at_ms=?
            WHERE provider_id='p1'
        """, (NOW + 60_000,))
        self.reserve("trial-approved", 100)

    def test_restricted_free_tier_requires_acknowledgement(self):
        self.db.execute("""
            UPDATE provider_controls
            SET free_status='FREE_WITH_RESTRICTIONS', restrictions_acknowledged=0
            WHERE provider_id='p1'
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("restricted-unacknowledged", 100)
        self.db.execute("""
            UPDATE provider_controls SET restrictions_acknowledged=1
            WHERE provider_id='p1'
        """)
        self.reserve("restricted-acknowledged", 100)

    def test_old_daily_window_is_blocked_even_if_quota_evidence_looks_fresh(self):
        self.db.execute("""
            UPDATE provider_quota_windows SET window_ends_at_ms=?
            WHERE provider_id='p1' AND window_id='day-1'
        """, (NOW - 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("old-window", 100)

    def test_future_quota_window_is_not_used_early(self):
        self.db.execute("""
            UPDATE provider_quota_windows SET window_starts_at_ms=?
            WHERE provider_id='p1' AND window_id='day-1'
        """, (NOW + 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("future-window", 100)

    def test_registry_evidence_expiry_blocks_request(self):
        self.db.execute("""
            UPDATE provider_controls SET registry_evidence_valid_until_ms=?
            WHERE provider_id='p1'
        """, (NOW - 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("expired-registry-evidence", 100)

    def test_trial_expiry_blocks_request_inside_database(self):
        self.db.execute("""
            UPDATE provider_controls SET free_status='TRIAL_ONLY',
              trial_approved=1, trial_ends_at_ms=?
            WHERE provider_id='p1'
        """, (NOW - 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.reserve("expired-trial", 100)

    def test_card_present_is_rejected_at_database_boundary(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE provider_controls SET card_present=1 WHERE provider_id='p1'
            """)
        self.reserve("card-absent", 100)


    def test_pending_reservation_blocks_provider_even_after_quota_window_rollover(self):
        self.reserve("r-pending", 100)
        self.db.execute("""
            INSERT INTO provider_quota_windows (
              provider_id, window_id, quota_state, evidence_source,
              evidence_checked_at_ms, evidence_valid_until_ms,
              request_limit, token_limit, window_starts_at_ms, window_ends_at_ms
            ) VALUES ('p1','day-2','available','provider_dashboard',?,?,2,1000,?,?)
        """, (NOW - 1000, NOW + 120000, NOW, NOW + 120000))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO quota_reservations (
                  reservation_id, provider_id, window_id, estimated_tokens,
                  status, created_at_ms, model_id, family_id
                ) VALUES ('r-next-day','p1','day-2',100,'reserved',?,'test/model','test-family')
            """, (NOW + 1,))
        self.db.execute("""
            UPDATE quota_reservations SET status='settled', actual_tokens=50,
                input_tokens=30, output_tokens=20, settled_at_ms=?
            WHERE reservation_id='r-pending'
        """, (NOW + 2,))
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              status, created_at_ms, model_id, family_id
            ) VALUES ('r-after-reconcile','p1','day-2',100,'reserved',?,'test/model','test-family')
        """, (NOW + 3,))

    def test_settlement_rejects_inconsistent_usage_and_rolls_back_audit(self):
        self.reserve("r-bad-audit", 400)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='settled', actual_tokens=250,
                    input_tokens=200, output_tokens=49, settled_at_ms=?
                WHERE reservation_id='r-bad-audit'
            """, (NOW + 1,))
        state = self.db.execute("""
            SELECT status FROM quota_reservations WHERE reservation_id='r-bad-audit'
        """).fetchone()
        audit_count = self.db.execute("""
            SELECT COUNT(*) FROM provider_audit_events
            WHERE event_id='quota-reservation:r-bad-audit:settled'
        """).fetchone()[0]
        self.assertEqual(state, ("reserved",))
        self.assertEqual(audit_count, 0)

    def test_unverified_response_is_audited_with_model_identity(self):
        self.reserve("r-unverified", 400)
        self.db.execute("""
            UPDATE quota_reservations
            SET status='unknown', terminal_reason='usage_or_identity_unverified',
                settled_at_ms=?
            WHERE reservation_id='r-unverified'
        """, (NOW + 1,))
        audit = self.db.execute("""
            SELECT event_type, model_id, family_id, reason
            FROM provider_audit_events
            WHERE event_id='quota-reservation:r-unverified:unknown'
        """).fetchone()
        self.assertEqual(audit, (
            "provider_response_unverified", "test/model", "test-family",
            "usage_or_identity_unverified",
        ))

    def test_confirmed_not_sent_release_is_audited_atomically(self):
        self.reserve_before_dispatch("r-not-sent", 400)
        self.db.execute("""
            UPDATE quota_reservations SET status='released', terminal_reason='adapter_confirmed_not_sent', settled_at_ms=?
            WHERE reservation_id='r-not-sent'
        """, (NOW + 1,))
        audit = self.db.execute("""
            SELECT event_type, model_id, family_id, reason, occurred_at_ms
            FROM provider_audit_events
            WHERE event_id='quota-reservation:r-not-sent:released'
        """).fetchone()
        self.assertEqual(audit, (
            "provider_pre_dispatch_failure", "test/model", "test-family",
            "adapter_confirmed_not_sent", NOW + 1,
        ))

    def test_model_identity_cannot_be_rewritten_after_reservation(self):
        self.reserve("r-model-immutable", 400)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations SET model_id='attacker/model'
                WHERE reservation_id='r-model-immutable'
            """)

    def test_dispatch_marker_is_one_way_and_settlement_requires_it(self):
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              status, created_at_ms, model_id, family_id
            ) VALUES ('r-marker','p1','day-1',100,'reserved',?,'test/model','test-family')
        """, (NOW,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations SET status='settled', actual_tokens=10,
                    input_tokens=5, output_tokens=5, settled_at_ms=?, terminal_reason='quota_settlement'
                WHERE reservation_id='r-marker'
            """, (NOW + 1,))
        self.db.execute("UPDATE quota_reservations SET dispatch_started_at_ms=? WHERE reservation_id='r-marker'", (NOW + 2,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE quota_reservations SET dispatch_started_at_ms=NULL WHERE reservation_id='r-marker'")

    def test_pre_dispatch_expiry_releases_capacity_and_audits_safe_reason(self):
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              status, created_at_ms, model_id, family_id
            ) VALUES ('r-stale-before-send','p1','day-1',100,'reserved',?,'test/model','test-family')
        """, (NOW,))
        self.db.execute("""
            UPDATE quota_reservations
            SET status='released', terminal_reason='reservation_expired_before_dispatch', settled_at_ms=?
            WHERE reservation_id='r-stale-before-send' AND dispatch_started_at_ms IS NULL
        """, (NOW + 200000,))
        row = self.db.execute("""
            SELECT reserved_requests, reserved_tokens FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        audit = self.db.execute("""
            SELECT event_type, reason FROM provider_audit_events
            WHERE event_id='quota-reservation:r-stale-before-send:released'
        """).fetchone()
        self.assertEqual(row, (0, 0))
        self.assertEqual(audit, ("provider_pre_dispatch_failure", "reservation_expired_before_dispatch"))

    def test_scheduled_reconciliation_is_bounded_and_idempotent(self):
        self.reserve_before_dispatch("r-reconcile-before", 100)
        self.assertEqual(self.reconcile_stale_reservations(NOW + 200000), (1, 0))
        self.assertEqual(self.reconcile_stale_reservations(NOW + 200000), (0, 0))

        row = self.db.execute("""
            SELECT status, terminal_reason FROM quota_reservations
            WHERE reservation_id='r-reconcile-before'
        """).fetchone()
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_tokens FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        audit = self.db.execute("""
            SELECT event_type, reason FROM provider_audit_events
            WHERE event_id='quota-reservation:r-reconcile-before:released'
        """).fetchone()
        self.assertEqual(row, ("released", "reservation_expired_before_dispatch"))
        self.assertEqual(counters, (0, 0))
        self.assertEqual(audit, ("provider_pre_dispatch_failure", "reservation_expired_before_dispatch"))

        self.reserve("r-reconcile-after", 100)
        self.assertEqual(self.reconcile_stale_reservations(NOW + 2_000_000), (0, 1))
        self.assertEqual(self.reconcile_stale_reservations(NOW + 2_000_000), (0, 0))

        row = self.db.execute("""
            SELECT status, terminal_reason FROM quota_reservations
            WHERE reservation_id='r-reconcile-after'
        """).fetchone()
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_tokens FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        hold = self.db.execute("""
            SELECT dispatch_hold FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        audit = self.db.execute("""
            SELECT event_type, reason FROM provider_audit_events
            WHERE event_id='quota-reservation:r-reconcile-after:unknown'
        """).fetchone()
        self.assertEqual(row, ("unknown", "dispatch_timeout_unknown"))
        self.assertEqual(counters, (1, 100))
        self.assertEqual(hold, (1,))
        self.assertEqual(audit, ("provider_unknown_outcome", "dispatch_timeout_unknown"))

    def test_dispatched_timeout_becomes_unknown_and_holds_provider(self):
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              status, created_at_ms, model_id, family_id
            ) VALUES ('r-stale-after-send','p1','day-1',100,'reserved',?,'test/model','test-family')
        """, (NOW,))
        self.db.execute("UPDATE quota_reservations SET dispatch_started_at_ms=? WHERE reservation_id='r-stale-after-send'", (NOW + 1,))
        self.db.execute("""
            UPDATE quota_reservations
            SET status='unknown', terminal_reason='dispatch_timeout_unknown', settled_at_ms=?
            WHERE reservation_id='r-stale-after-send'
        """, (NOW + 1800000,))
        hold = self.db.execute("SELECT dispatch_hold FROM provider_controls WHERE provider_id='p1'").fetchone()
        reserved = self.db.execute("""
            SELECT reserved_requests, reserved_tokens FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        audit = self.db.execute("""
            SELECT event_type, reason FROM provider_audit_events
            WHERE event_id='quota-reservation:r-stale-after-send:unknown'
        """).fetchone()
        self.assertEqual(hold, (1,))
        self.assertEqual(reserved, (1, 100))
        self.assertEqual(audit, ("provider_unknown_outcome", "dispatch_timeout_unknown"))

    def test_dispatched_reservation_cannot_be_released_without_adapter_not_sent_proof(self):
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              status, created_at_ms, model_id, family_id
            ) VALUES ('r-no-false-refund','p1','day-1',100,'reserved',?,'test/model','test-family')
        """, (NOW,))
        self.db.execute("UPDATE quota_reservations SET dispatch_started_at_ms=? WHERE reservation_id='r-no-false-refund'", (NOW + 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='released', terminal_reason='reservation_expired_before_dispatch', settled_at_ms=?
                WHERE reservation_id='r-no-false-refund'
            """, (NOW + 1800000,))
        state = self.db.execute("SELECT status FROM quota_reservations WHERE reservation_id='r-no-false-refund'").fetchone()
        self.assertEqual(state, ("reserved",))


    def test_settlement_audit_insert_failure_rolls_back_usage_and_reservation(self):
        self.reserve("r-audit-settle-fail", 400)
        self.db.execute("""
            INSERT INTO provider_audit_events (
              event_id, event_type, provider_id, model_id, family_id, reason, occurred_at_ms
            ) VALUES ('quota-reservation:r-audit-settle-fail:settled',
                      'provider_call_completed', 'p1', 'test/model', 'test-family',
                      'preexisting-conflict', ?)
        """, (NOW,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='settled', actual_tokens=300, input_tokens=200,
                    output_tokens=100, settled_at_ms=?
                WHERE reservation_id='r-audit-settle-fail'
            """, (NOW + 1,))
        state = self.db.execute("""
            SELECT status FROM quota_reservations
            WHERE reservation_id='r-audit-settle-fail'
        """).fetchone()
        counters = self.db.execute("""
            SELECT used_requests, used_tokens, reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(state, ("reserved",))
        self.assertEqual(counters, (0, 0, 1, 400))

    def test_unknown_audit_insert_failure_rolls_back_provider_hold(self):
        self.reserve("r-audit-unknown-fail", 400)
        self.db.execute("""
            INSERT INTO provider_audit_events (
              event_id, event_type, provider_id, model_id, family_id, reason, occurred_at_ms
            ) VALUES ('quota-reservation:r-audit-unknown-fail:unknown',
                      'provider_unknown_outcome', 'p1', 'test/model', 'test-family',
                      'preexisting-conflict', ?)
        """, (NOW,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='unknown', terminal_reason='unknown_outcome', settled_at_ms=?
                WHERE reservation_id='r-audit-unknown-fail'
            """, (NOW + 1,))
        state = self.db.execute("""
            SELECT status FROM quota_reservations
            WHERE reservation_id='r-audit-unknown-fail'
        """).fetchone()
        hold = self.db.execute("""
            SELECT dispatch_hold FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(state, ("reserved",))
        self.assertEqual(hold, (0,))
        self.assertEqual(counters, (1, 400))

    def test_release_audit_insert_failure_does_not_refund_quota(self):
        self.reserve_before_dispatch("r-audit-release-fail", 400)
        self.db.execute("""
            INSERT INTO provider_audit_events (
              event_id, event_type, provider_id, model_id, family_id, reason, occurred_at_ms
            ) VALUES ('quota-reservation:r-audit-release-fail:released',
                      'provider_pre_dispatch_failure', 'p1', 'test/model', 'test-family',
                      'preexisting-conflict', ?)
        """, (NOW,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='released', terminal_reason='adapter_confirmed_not_sent', settled_at_ms=?
                WHERE reservation_id='r-audit-release-fail'
            """, (NOW + 1,))
        state = self.db.execute("""
            SELECT status FROM quota_reservations
            WHERE reservation_id='r-audit-release-fail'
        """).fetchone()
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_tokens
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(state, ("reserved",))
        self.assertEqual(counters, (1, 400))


    def test_token_windows_backfill_and_keep_legacy_counters_in_sync(self):
        row = self.db.execute("""
            SELECT quota_unit, token_limit, unit_limit, used_tokens, used_units,
                   reserved_tokens, reserved_units
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(row, ("tokens", 1000, 1000, 0, 0, 0, 0))
        self.reserve("r-unit-token", 250)
        reserved = self.db.execute("""
            SELECT reserved_tokens, reserved_units
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='day-1'
        """).fetchone()
        self.assertEqual(reserved, (250, 250))

    def test_micro_neuron_settlement_uses_distinct_input_and_output_rates(self):
        self.create_neuron_window()
        self.create_neuron_model("@cf/zai-org/glm-4.7-flash", "zai")
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
              input_units_per_token, output_units_per_token
            ) VALUES ('r-neuron-settle','p1','neurons-day',600,30000000,
                      'micro_neurons','reserved',?,'@cf/zai-org/glm-4.7-flash','zai',5500,36400)
        """, (NOW,))
        self.db.execute("""
            UPDATE quota_reservations SET dispatch_started_at_ms=?
            WHERE reservation_id='r-neuron-settle'
        """, (NOW + 1,))
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=5, actual_units=120200,
                input_tokens=2, output_tokens=3, settled_at_ms=?
            WHERE reservation_id='r-neuron-settle'
        """, (NOW + 2,))
        row = self.db.execute("""
            SELECT quota_unit, unit_limit, used_units, reserved_units,
                   used_tokens, reserved_tokens, used_requests, reserved_requests
            FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='neurons-day'
        """).fetchone()
        self.assertEqual(row, (
            "micro_neurons", 10_000_000_000, 120200, 0, 5, 0, 1, 0,
        ))
        audit = self.db.execute("""
            SELECT input_tokens, output_tokens, event_type
            FROM provider_audit_events
            WHERE event_id='quota-reservation:r-neuron-settle:settled'
        """).fetchone()
        self.assertEqual(audit, (2, 3, "provider_call_completed"))

    def test_micro_neuron_reservation_cannot_exceed_resource_limit(self):
        self.create_neuron_window(limit=1000)
        self.create_neuron_model()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO quota_reservations (
                  reservation_id, provider_id, window_id, estimated_tokens,
                  estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
                  input_units_per_token, output_units_per_token
                ) VALUES ('r-neuron-over-limit','p1','neurons-day',10,1001,
                          'micro_neurons','reserved',?,'model','family',5500,36400)
            """, (NOW,))
        row = self.db.execute("""
            SELECT reserved_requests, reserved_units
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='neurons-day'
        """).fetchone()
        self.assertEqual(row, (0, 0))

    def test_reservation_unit_must_match_quota_window(self):
        self.create_neuron_window()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO quota_reservations (
                  reservation_id, provider_id, window_id, estimated_tokens,
                  status, created_at_ms, model_id, family_id
                ) VALUES ('r-wrong-unit','p1','neurons-day',10,'reserved',?,'model','family')
            """, (NOW,))

    def test_neuron_unknown_outcome_keeps_resource_reservation(self):
        self.create_neuron_window()
        self.create_neuron_model()
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
              input_units_per_token, output_units_per_token
            ) VALUES ('r-neuron-unknown','p1','neurons-day',400,8000000,
                      'micro_neurons','reserved',?,'model','family',5500,36400)
        """, (NOW,))
        self.db.execute("""
            UPDATE quota_reservations SET dispatch_started_at_ms=?
            WHERE reservation_id='r-neuron-unknown'
        """, (NOW + 1,))
        self.db.execute("""
            UPDATE quota_reservations
            SET status='unknown', terminal_reason='unknown_outcome', settled_at_ms=?
            WHERE reservation_id='r-neuron-unknown'
        """, (NOW + 2,))
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_units, used_units
            FROM provider_quota_windows WHERE provider_id='p1' AND window_id='neurons-day'
        """).fetchone()
        hold = self.db.execute("""
            SELECT dispatch_hold FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        self.assertEqual(counters, (1, 8000000, 0))
        self.assertEqual(hold, (1,))

    def test_neuron_unit_overrun_holds_provider_even_when_raw_tokens_fit(self):
        self.create_neuron_window()
        self.create_neuron_model()
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
              input_units_per_token, output_units_per_token
            ) VALUES ('r-neuron-overrun','p1','neurons-day',100,30000,
                      'micro_neurons','reserved',?,'model','family',5500,36400)
        """, (NOW,))
        self.db.execute("""
            UPDATE quota_reservations SET dispatch_started_at_ms=?
            WHERE reservation_id='r-neuron-overrun'
        """, (NOW + 1,))
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=2, actual_units=41900,
                input_tokens=1, output_tokens=1, settled_at_ms=?
            WHERE reservation_id='r-neuron-overrun'
        """, (NOW + 2,))
        hold = self.db.execute("""
            SELECT dispatch_hold, hold_reason FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        self.assertEqual(hold, (1, "resource_usage_exceeded_reservation"))

    def test_micro_neuron_overrun_uses_resource_hold_reason_not_token_reason(self):
        self.create_neuron_window()
        self.create_neuron_model()
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
              input_units_per_token, output_units_per_token
            ) VALUES ('r-neuron-double-overrun','p1','neurons-day',1,50000,
                      'micro_neurons','reserved',?,'model','family',5500,36400)
        """, (NOW,))
        self.db.execute("""
            UPDATE quota_reservations SET dispatch_started_at_ms=?
            WHERE reservation_id='r-neuron-double-overrun'
        """, (NOW + 1,))
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=4, actual_units=83800,
                input_tokens=2, output_tokens=2, settled_at_ms=?
            WHERE reservation_id='r-neuron-double-overrun'
        """, (NOW + 2,))
        hold = self.db.execute("""
            SELECT dispatch_hold, hold_reason FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        self.assertEqual(hold, (1, "resource_usage_exceeded_reservation"))

    def test_token_unit_overrun_keeps_legacy_hold_reason(self):
        self.reserve("r-token-overrun-reason", 100)
        self.db.execute("""
            UPDATE quota_reservations
            SET status='settled', actual_tokens=200, actual_units=200,
                input_tokens=120, output_tokens=80, settled_at_ms=?
            WHERE reservation_id='r-token-overrun-reason'
        """, (NOW + 2,))
        hold = self.db.execute("""
            SELECT dispatch_hold, hold_reason FROM provider_controls WHERE provider_id='p1'
        """).fetchone()
        self.assertEqual(hold, (1, "usage_exceeded_reservation"))

    def test_micro_neuron_reservation_rejects_rates_not_matching_model_registry(self):
        self.create_neuron_window()
        self.create_neuron_model("model", "family", 5500, 36400)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO quota_reservations (
                  reservation_id, provider_id, window_id, estimated_tokens,
                  estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
                  input_units_per_token, output_units_per_token
                ) VALUES ('r-wrong-rates','p1','neurons-day',100,900000,
                          'micro_neurons','reserved',?,'model','family',5500,36000)
            """, (NOW,))
        counters = self.db.execute("""
            SELECT reserved_requests, reserved_units FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='neurons-day'
        """).fetchone()
        self.assertEqual(counters, (0, 0))

    def test_micro_neuron_rates_are_immutable_after_reservation(self):
        self.create_neuron_window()
        self.create_neuron_model("model", "family", 5500, 36400)
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
              input_units_per_token, output_units_per_token
            ) VALUES ('r-rate-immutable','p1','neurons-day',100,500000,
                      'micro_neurons','reserved',?,'model','family',5500,36400)
        """, (NOW,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations SET output_units_per_token=1
                WHERE reservation_id='r-rate-immutable'
            """)
        stored = self.db.execute("""
            SELECT input_units_per_token, output_units_per_token
            FROM quota_reservations WHERE reservation_id='r-rate-immutable'
        """).fetchone()
        self.assertEqual(stored, (5500, 36400))

    def test_micro_neuron_settlement_rejects_incorrect_resource_charge(self):
        self.create_neuron_window()
        self.create_neuron_model("model", "family", 5500, 36400)
        self.db.execute("""
            INSERT INTO quota_reservations (
              reservation_id, provider_id, window_id, estimated_tokens,
              estimated_units, quota_unit, status, created_at_ms, model_id, family_id,
              input_units_per_token, output_units_per_token
            ) VALUES ('r-neuron-bad-settle','p1','neurons-day',100,500000,
                      'micro_neurons','reserved',?,'model','family',5500,36400)
        """, (NOW,))
        self.db.execute("""
            UPDATE quota_reservations SET dispatch_started_at_ms=?
            WHERE reservation_id='r-neuron-bad-settle'
        """, (NOW + 1,))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                UPDATE quota_reservations
                SET status='settled', actual_tokens=5, actual_units=100,
                    input_tokens=2, output_tokens=3, settled_at_ms=?
                WHERE reservation_id='r-neuron-bad-settle'
            """, (NOW + 2,))
        row = self.db.execute("""
            SELECT status, actual_units FROM quota_reservations
            WHERE reservation_id='r-neuron-bad-settle'
        """).fetchone()
        counters = self.db.execute("""
            SELECT used_units, reserved_units FROM provider_quota_windows
            WHERE provider_id='p1' AND window_id='neurons-day'
        """).fetchone()
        self.assertEqual(row, ("reserved", None))
        self.assertEqual(counters, (0, 500000))

    def test_micro_neuron_model_requires_explicit_input_and_output_rates(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
                INSERT INTO provider_models (
                  provider_id, model_id, family_id, adapter_id, quota_unit
                ) VALUES ('p1','model-neuron','family','adapter','micro_neurons')
            """)
        self.db.execute("""
            INSERT INTO provider_models (
              provider_id, model_id, family_id, adapter_id, quota_unit,
              input_units_per_token, output_units_per_token
            ) VALUES ('p1','model-neuron','family','adapter','micro_neurons',5500,36400)
        """)
        row = self.db.execute("""
            SELECT quota_unit, input_units_per_token, output_units_per_token
            FROM provider_models WHERE provider_id='p1' AND model_id='model-neuron'
        """).fetchone()
        self.assertEqual(row, ("micro_neurons", 5500, 36400))


class CloudflareCandidateMigrationTests(unittest.TestCase):
    CANDIDATE = "cloudflare-workers-ai"
    MIGRATION = "0012_cloudflare_workers_ai_candidate.sql"

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        for migration in sorted(MIGRATION_DIR.glob("*.sql")):
            self.db.executescript(migration.read_text(encoding="utf-8"))
        self.db.commit()

    def tearDown(self):
        self.db.close()

    @staticmethod
    def select_candidates_sql():
        source = (
            Path(__file__).parents[1] / "src" / "d1-provider-repository.js"
        ).read_text(encoding="utf-8")
        match = re.search(
            r"prepare\(\s*`([^`]*FROM provider_models m[^`]*)`",
            source,
            re.S,
        )
        if match is None:
            raise AssertionError("selectCandidates SQL not found")
        return match.group(1)

    @staticmethod
    def select_candidates_params():
        return (
            "PUBLIC", "PUBLIC", "analysis", "analysis",
            NOW, NOW, NOW, NOW, NOW, NOW, 6,
        )

    def test_candidate_is_quarantined_with_exact_safety_values(self):
        row = self.db.execute("""
            SELECT free_status, enabled, billing_verified,
                   official_evidence_verified, registry_evidence_valid_until_ms,
                   human_approved, paid_path_enabled, auto_recharge_enabled,
                   card_required, card_present, dispatch_hold, hold_reason,
                   secret_binding_name, privacy_exception_acknowledged
            FROM provider_controls WHERE provider_id = ?
        """, (self.CANDIDATE,)).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row[:11], (
            "BILLING_RISK", 0, 0, 0, None, 0, 0, 0, 0, 0, 1,
        ))
        self.assertIn("owner_billing_account_verification", row[11])
        self.assertIn("free_quota_setup", row[11])
        self.assertIsNone(row[12])
        self.assertEqual(row[13], 0)

    def test_candidate_model_is_disabled_standard_public_and_neuron_rated(self):
        row = self.db.execute("""
            SELECT model_id, family_id, adapter_id, roles_csv, supports_public,
                   enabled, quota_unit, input_units_per_token,
                   output_units_per_token, auth_mode, privacy_mode
            FROM provider_models WHERE provider_id = ?
        """, (self.CANDIDATE,)).fetchone()
        self.assertEqual(row, (
            "@cf/zai-org/glm-4.7-flash", "zai", "cloudflare-workers-ai",
            "analysis,critique,alternative,answer", 1, 0, "micro_neurons",
            5500, 36400, "cloudflare_ai_binding", "standard",
        ))
        self.assertNotIn("search", row[3].split(","))

    def test_candidate_has_no_quota_window(self):
        count = self.db.execute("""
            SELECT COUNT(*) FROM provider_quota_windows WHERE provider_id = ?
        """, (self.CANDIDATE,)).fetchone()[0]
        self.assertEqual(count, 0)

    def test_migration_is_idempotent_and_keeps_no_quota_window(self):
        control_sql = """
            SELECT free_status, enabled, billing_verified,
                   official_evidence_verified, registry_evidence_valid_until_ms,
                   human_approved, paid_path_enabled, auto_recharge_enabled,
                   card_required, card_present, dispatch_hold, hold_reason
            FROM provider_controls WHERE provider_id = ?
        """
        model_sql = """
            SELECT model_id, family_id, adapter_id, roles_csv, supports_public,
                   enabled, quota_unit, input_units_per_token,
                   output_units_per_token, auth_mode, privacy_mode
            FROM provider_models WHERE provider_id = ?
        """
        before_control = self.db.execute(control_sql, (self.CANDIDATE,)).fetchone()
        before_model = self.db.execute(model_sql, (self.CANDIDATE,)).fetchone()

        self.db.executescript(
            (MIGRATION_DIR / self.MIGRATION).read_text(encoding="utf-8")
        )

        self.assertEqual(
            self.db.execute(control_sql, (self.CANDIDATE,)).fetchone(),
            before_control,
        )
        self.assertEqual(
            self.db.execute(model_sql, (self.CANDIDATE,)).fetchone(),
            before_model,
        )
        self.assertEqual(self.db.execute("""
            SELECT COUNT(*) FROM provider_controls WHERE provider_id = ?
        """, (self.CANDIDATE,)).fetchone()[0], 1)
        self.assertEqual(self.db.execute("""
            SELECT COUNT(*) FROM provider_models WHERE provider_id = ?
        """, (self.CANDIDATE,)).fetchone()[0], 1)
        self.assertEqual(self.db.execute("""
            SELECT COUNT(*) FROM provider_quota_windows WHERE provider_id = ?
        """, (self.CANDIDATE,)).fetchone()[0], 0)

    def test_candidate_query_returns_zero_for_quarantined_candidate(self):
        rows = self.db.execute(
            self.select_candidates_sql(),
            self.select_candidates_params(),
        ).fetchall()
        self.assertEqual(rows, [])

    def test_candidate_query_stays_zero_even_with_a_quota_window_fixture(self):
        # Deliberately add a window and enable the model in the test fixture.
        # The provider-level disabled, unverified, and held gates must still
        # keep selectCandidates at zero.
        self.db.execute("""
            INSERT INTO provider_quota_windows (
              provider_id, window_id, quota_state, evidence_source,
              evidence_checked_at_ms, evidence_valid_until_ms,
              request_limit, token_limit, window_starts_at_ms, window_ends_at_ms,
              quota_unit, unit_limit
            ) VALUES (?, 'fixture-day', 'available', 'provider_dashboard',
                      ?, ?, 10, 0, ?, ?, 'micro_neurons', 10000000000)
        """, (
            self.CANDIDATE, NOW - 1000, NOW + 60_000,
            NOW - 86_400_000, NOW + 60_000,
        ))
        self.db.execute(
            "UPDATE provider_models SET enabled = 1 WHERE provider_id = ?",
            (self.CANDIDATE,),
        )
        rows = self.db.execute(
            self.select_candidates_sql(),
            self.select_candidates_params(),
        ).fetchall()
        self.assertEqual(rows, [])


if __name__ == "__main__":
    unittest.main()
