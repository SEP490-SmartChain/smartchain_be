#!/usr/bin/env python3
"""Unit tests for UC-166 offline training, leakage guards, shift pairing, and release gating (H2 & H3)."""

from __future__ import annotations

import csv
import hashlib
import json
import pathlib
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

import evaluate
import train

WAREHOUSE_ID = "00000400-0000-4000-8000-000000000001"


def make_feature_row(
    *,
    idx: int,
    as_of: datetime,
    deadline_at: datetime,
    label_status: str = "FINALIZED",
    label: int | None = 0,
    handed_over_at: datetime | None = None,
    outcome_available_at: datetime | None = None,
    stage: str = "PICKING",
    time_remaining_min: float = 60.0,
    stage_other_parcels: int = 10,
    has_open_short: bool = False,
    parent_key: str | None = None,
    parcel_key: str | None = None,
    tz_name: str = "Asia/Ho_Chi_Minh",
    warehouse_key: str = "a" * 64,
    run_key: str | None = None,
    run_state: str = "COMPLETE",
    published_at: datetime | None = None,
    record_type: str = "OBSERVATION",
    exclusion_code: str = "",
) -> dict[str, str]:
    features = {
        "stage": stage,
        "orderKind": "SALES",
        "timeRemainingMinutes": time_remaining_min,
        "parcelAgeMinutes": 90.0,
        "stageAgeMinutes": 45.0,
        "distinctSkuCount": 2,
        "totalItemQty": 4,
        "totalAllocatedQty": 4,
        "totalPickedQty": 1,
        "remainingPickQty": 3,
        "stageOtherParcelsCount": stage_other_parcels,
        "warehouseTotalActiveCount": 30,
        "warehouseBlockedCount": 1 if has_open_short else 0,
        "handoversLast60mCount": 6,
        "hasOpenPickShort": has_open_short,
        "hasReservationIssue": False,
        "isLabelVerifying": False,
        "isDispatchFailed": False,
        "isSplitParcel": False,
    }
    mask = {
        "deadlineAt": False,
        "stageAgeMinutes": False,
        "labelMilestoneExact": False,
        "lotProgress": False,
        "handoverThroughputWindow": False,
    }
    fmt = lambda dt: dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    eff_published = published_at if published_at is not None else as_of
    return {
        "warehouse_key": warehouse_key,
        "warehouse_time_zone": tz_name,
        "run_key": run_key or f"run-{fmt(as_of)}",
        "run_state": run_state,
        "published_at": fmt(eff_published) if eff_published else "",
        "record_type": record_type,
        "parent_group_key": "" if record_type == "RUN_MARKER" else (parent_key or f"parent-{idx:05d}"),
        "parcel_key": "" if record_type == "RUN_MARKER" else (parcel_key or f"parcel-{idx:05d}"),
        "as_of": fmt(as_of),
        "deadline_at": "" if record_type == "RUN_MARKER" else fmt(deadline_at),
        "stage": "" if record_type == "RUN_MARKER" else stage,
        "order_kind": "" if record_type == "RUN_MARKER" else "SALES",
        "feature_version": "v1",
        "features_json": "{}" if record_type == "RUN_MARKER" else json.dumps(features),
        "missing_mask_json": "{}" if record_type == "RUN_MARKER" else json.dumps(mask),
        "exclusion_code": exclusion_code,
        "label_status": "RUN_MARKER" if record_type == "RUN_MARKER" else label_status,
        "label": "" if (label is None or record_type == "RUN_MARKER") else str(label),
        "label_reason": (
            "RUN_FAILED"
            if run_state == "FAILED"
            else "EMPTY_RUN"
            if record_type == "RUN_MARKER"
            else ("ON_TIME_HANDOVER" if label == 0 else "LATE_HANDOVER")
        ),
        "outcome_available_at": fmt(outcome_available_at) if outcome_available_at else "",
        "handed_over_at": fmt(handed_over_at) if handed_over_at else "",
        "cancelled_at": "",
    }


def write_csv(path: pathlib.Path, rows: list[dict[str, str]]) -> None:
    fieldnames = list(rows[0].keys())
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


class Uc166PipelineTests(unittest.TestCase):
    def test_h3_temporal_split_excludes_outcomes_not_yet_available_at_cutpoint(self) -> None:
        base = datetime(2026, 10, 1, 0, 0, tzinfo=timezone.utc)
        raw_rows: list[dict[str, str]] = []
        for i in range(100):
            as_of = base + timedelta(hours=i * 6)
            deadline = as_of + timedelta(hours=2)
            # Row 48 has as_of before t1 (index 50 = 300h), but its outcome only matures AFTER t1!
            avail = base + timedelta(hours=350) if i == 48 else deadline + timedelta(hours=24)
            raw_rows.append(
                make_feature_row(
                    idx=i,
                    as_of=as_of,
                    deadline_at=deadline,
                    label=i % 2,
                    handed_over_at=as_of + timedelta(minutes=30 if i % 2 == 0 else 180),
                    outcome_available_at=avail,
                )
            )
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "export.csv"
            write_csv(csv_path, raw_rows)
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            tr, va, ca, te = train.temporal_split(loaded)
            train_keys = {r["parcelKey"] for r in tr}
            self.assertNotIn("parcel-00048", train_keys)
            # Early train row whose outcome matured well before t1 is retained.
            self.assertIn("parcel-00005", train_keys)
            self.assertGreater(len(va), 0)
            self.assertGreater(len(ca), 0)
            self.assertGreater(len(te), 0)

    def test_h3_baseline_excludes_censored_invalid_and_negative_durations(self) -> None:
        base = datetime(2026, 10, 1, 0, 0, tzinfo=timezone.utc)
        rows = []
        # 35 clean finalized rows with 60-minute duration
        for i in range(35):
            as_of = base + timedelta(hours=i)
            rows.append(
                make_feature_row(
                    idx=i,
                    as_of=as_of,
                    deadline_at=as_of + timedelta(hours=3),
                    label_status="FINALIZED",
                    label=0,
                    handed_over_at=as_of + timedelta(minutes=60),
                    outcome_available_at=as_of + timedelta(hours=27),
                )
            )
        # Contradictory negative duration (handedOverAt < asOf) + CENSORED + INVALID rows with 0/huge duration
        rows.append(
            make_feature_row(
                idx=900,
                as_of=base + timedelta(hours=40),
                deadline_at=base + timedelta(hours=43),
                label_status="FINALIZED",
                label=0,
                handed_over_at=base + timedelta(hours=39),  # -60 min -> MUST be dropped, NOT clamped to 0!
                outcome_available_at=base + timedelta(hours=67),
            )
        )
        rows.append(
            make_feature_row(
                idx=901,
                as_of=base + timedelta(hours=41),
                deadline_at=base + timedelta(hours=44),
                label_status="CENSORED",
                label=None,
                handed_over_at=base + timedelta(hours=41, minutes=5),
                outcome_available_at=None,
            )
        )
        rows.append(
            make_feature_row(
                idx=902,
                as_of=base + timedelta(hours=42),
                deadline_at=base + timedelta(hours=45),
                label_status="INVALID",
                label=None,
                handed_over_at=base + timedelta(hours=42, minutes=5),
                outcome_available_at=None,
            )
        )
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "export.csv"
            write_csv(csv_path, rows)
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            baseline = train.fit_empirical_baseline(loaded, WAREHOUSE_ID, "emp-v1", min_cohort_samples=30)
            root_cohort = baseline["cohorts"][f"{WAREHOUSE_ID}|PICKING|SALES|*|*|*"]
            self.assertEqual(root_cohort["distinctParcels"], 35)
            self.assertAlmostEqual(root_cohort["p50Minutes"], 60.0, places=4)
            self.assertAlmostEqual(root_cohort["p80Minutes"], 60.0, places=4)

    def test_h2_shift_key_uses_local_calendar_date_across_midnight(self) -> None:
        tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")
        # 2026-10-10T18:30Z is 2026-10-11 01:30+07 (NEXT calendar day AM shift in HCM!).
        sk, local_dt = evaluate.shift_key(
            datetime(2026, 10, 10, 18, 30, tzinfo=timezone.utc),
            "wh-key",
            tz,
        )
        self.assertEqual(local_dt.date().isoformat(), "2026-10-11")
        self.assertEqual(sk, "wh-key|2026-10-11|AM")

    def test_h2_paired_bootstrap_retains_zero_selection_shifts_and_matches_by_key(self) -> None:
        # Strategy A skips shift s2 (0.0); Strategy B achieves 1.0 on s1 and 0.5 on s2.
        # Unpaired index slicing would wrongly compare s1 vs s1 only.
        a = {"s1": 1.0, "s2": 0.0}
        b = {"s1": 1.0, "s2": 0.5}
        lo, hi = evaluate.bootstrap_diff_ci(a, b, ["s1", "s2"], seed=42, n_boot=500)
        self.assertLessEqual(hi, 0.0)
        self.assertLessEqual(lo, hi)

    def test_h2_registered_review_slots_select_single_latest_valid_snapshot_at_review_time(self) -> None:
        tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")
        # Two ticks 5 minutes apart (08:55+07 and 09:00+07) before/at the 09:00+07 review slot:
        # 09:00+07 review selects ONLY the single latest valid snapshot (09:00+07), never pulling future ticks
        # and preserving empty registered slots within the AM shift.
        tick_1 = datetime(2026, 10, 10, 1, 55, tzinfo=timezone.utc)  # 08:55+07
        tick_2 = datetime(2026, 10, 10, 2, 0, tzinfo=timezone.utc)   # 09:00+07
        raw_rows = [
            make_feature_row(
                idx=1,
                as_of=tick_1,
                deadline_at=tick_2 + timedelta(hours=2),
                label=1,
                parcel_key="p-same",
                outcome_available_at=tick_2 + timedelta(hours=26),
            ),
            make_feature_row(
                idx=2,
                as_of=tick_2,
                deadline_at=tick_2 + timedelta(hours=2),
                label=1,
                parcel_key="p-same",
                outcome_available_at=tick_2 + timedelta(hours=26),
            ),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "slots.csv"
            write_csv(csv_path, raw_rows)
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            slots = evaluate.build_shift_slots(loaded, tz, review_hours=[8, 9, 10], ttl_seconds=600)
            self.assertEqual(len(slots), 1)
            only_shift = next(iter(slots.values()))
            self.assertEqual(sorted(only_shift.keys()), ["2026-10-10T08:00", "2026-10-10T09:00", "2026-10-10T10:00"])
            self.assertEqual(only_shift["2026-10-10T08:00"]["rows"], [])
            self.assertEqual(only_shift["2026-10-10T10:00"]["rows"], [])
            slot_09 = only_shift["2026-10-10T09:00"]
            self.assertEqual(slot_09["asOf"], tick_2)
            self.assertEqual(len(slot_09["rows"]), 1)
            self.assertEqual(slot_09["rows"][0]["asOfDt"], tick_2)

    def test_h2_end_to_end_train_and_independent_holdout_bin_release_decision(self) -> None:
        base = datetime(2026, 8, 1, 1, 0, tzinfo=timezone.utc)
        raw_rows: list[dict[str, str]] = []
        for i in range(400):
            as_of = base + timedelta(hours=i * 3)
            deadline = as_of + timedelta(hours=2)
            is_breach = 1 if (i % 2 == 0) else 0
            raw_rows.append(
                make_feature_row(
                    idx=i,
                    as_of=as_of,
                    deadline_at=deadline,
                    label=is_breach,
                    handed_over_at=as_of + timedelta(minutes=180 if is_breach else 35),
                    outcome_available_at=deadline + timedelta(hours=24),
                    time_remaining_min=25.0 if is_breach else 160.0,
                    stage_other_parcels=28 if is_breach else 4,
                    has_open_short=bool(is_breach),
                )
            )
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = pathlib.Path(tmp)
            csv_path = tmp_dir / "export.csv"
            write_csv(csv_path, raw_rows)
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            tr, va, ca, te = train.temporal_split(loaded)

            logistic = train.fit_calibrated_logistic(tr, va, ca, WAREHOUSE_ID, "log-v1")
            # Before holdout verification, NO bin may be marked verifiedOnHoldout or calibrated!
            self.assertTrue(all(not b["verifiedOnHoldout"] and not b["calibrated"] for b in logistic["calibratedBins"]))

            finalized_test = [r for r in te if r["labelStatus"] == "FINALIZED" and r["label"] in (0, 1)]
            holdout_bins = evaluate.evaluate_holdout_bins(finalized_test, logistic, min_bin_parcels=10)
            self.assertTrue(any(b["verifiedOnHoldout"] for b in holdout_bins))

            report_sha = hashlib.sha256(b"report").hexdigest()
            dataset_sha = hashlib.sha256(csv_path.read_bytes()).hexdigest()
            art_sha = hashlib.sha256(json.dumps(logistic, sort_keys=True).encode("utf-8")).hexdigest()
            decision = evaluate.build_release_decision(
                warehouse_id=WAREHOUSE_ID,
                warehouse_time_zone="Asia/Ho_Chi_Minh",
                source="CALIBRATED_LOGISTIC",
                model_version="log-v1",
                artifact_digest=art_sha,
                dataset_digest=dataset_sha,
                evaluation_report_sha256=report_sha,
                gate_passed=True,
                approved_probability_bins=holdout_bins,
            )
            self.assertEqual(decision["warehouseId"], WAREHOUSE_ID)
            self.assertEqual(decision["artifactDigest"], art_sha)
            self.assertEqual(decision["datasetDigest"], dataset_sha)
            self.assertEqual(decision["evaluationReportSha256"], report_sha)
            self.assertTrue(decision["gatePassed"])

    def test_h2_edf_baseline_logistic_compared_on_same_shift_budget_and_parcel_set(self) -> None:
        base = datetime(2026, 8, 1, 2, 0, tzinfo=timezone.utc)
        raw_rows: list[dict[str, str]] = []
        for i in range(360):
            as_of = base + timedelta(hours=i * 2)
            deadline = as_of + timedelta(hours=2)
            is_breach = 1 if (i % 3 == 0) else 0
            raw_rows.append(
                make_feature_row(
                    idx=i,
                    as_of=as_of,
                    deadline_at=deadline,
                    label=is_breach,
                    handed_over_at=as_of + timedelta(minutes=165 if is_breach else 30),
                    outcome_available_at=deadline + timedelta(hours=24),
                    time_remaining_min=20.0 if is_breach else 150.0,
                    stage_other_parcels=25 if is_breach else 3,
                    has_open_short=bool(is_breach),
                )
            )
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "eval.csv"
            write_csv(csv_path, raw_rows)
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            tr, va, ca, te = train.temporal_split(loaded)
            baseline = train.fit_empirical_baseline(tr, WAREHOUSE_ID, "emp-v1", min_cohort_samples=10)
            logistic = train.fit_calibrated_logistic(tr, va, ca, WAREHOUSE_ID, "log-v1")
            tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")
            finalized_test = [r for r in te if r["labelStatus"] == "FINALIZED" and r["label"] in (0, 1)]
            shift_slots = evaluate.build_shift_slots(finalized_test, tz, review_slot_minutes=60)
            all_shifts = sorted(shift_slots.keys())
            edf_res = evaluate.evaluate_shift_budget(
                finalized_test,
                "EDF",
                None,
                tz,
                budget_k=5,
                precomputed_shifts=shift_slots,
            )
            base_res = evaluate.evaluate_shift_budget(
                finalized_test,
                "EMPIRICAL_DURATION",
                baseline,
                tz,
                budget_k=5,
                precomputed_shifts=shift_slots,
            )
            log_res = evaluate.evaluate_shift_budget(
                finalized_test,
                "CALIBRATED_LOGISTIC",
                logistic,
                tz,
                budget_k=5,
                precomputed_shifts=shift_slots,
            )
            self.assertEqual(sorted(edf_res["shiftPrecisionByKey"].keys()), all_shifts)
            self.assertEqual(sorted(base_res["shiftPrecisionByKey"].keys()), all_shifts)
            self.assertEqual(sorted(log_res["shiftPrecisionByKey"].keys()), all_shifts)
            self.assertEqual(edf_res["evaluatedShiftCount"], len(all_shifts))
            self.assertEqual(base_res["evaluatedShiftCount"], len(all_shifts))
            self.assertEqual(log_res["evaluatedShiftCount"], len(all_shifts))

    def test_h3_parent_group_never_splits_across_temporal_partitions(self) -> None:
        base = datetime(2026, 10, 1, 0, 0, tzinfo=timezone.utc)
        raw_rows: list[dict[str, str]] = []
        for i in range(80):
            as_of = base + timedelta(hours=i * 6)
            deadline = as_of + timedelta(hours=2)
            # Every pair of parcels shares one parent_group_key across adjacent hours.
            raw_rows.append(
                make_feature_row(
                    idx=i,
                    as_of=as_of,
                    deadline_at=deadline,
                    parent_key=f"shared-parent-{i // 2:04d}",
                    parcel_key=f"parcel-{i:04d}",
                    label=i % 2,
                    handed_over_at=as_of + timedelta(minutes=30 if i % 2 == 0 else 180),
                    outcome_available_at=deadline + timedelta(hours=24),
                )
            )
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "split.csv"
            write_csv(csv_path, raw_rows)
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            tr, va, ca, te = train.temporal_split(loaded)
            sets = [
                {r["parentGroupKey"] for r in part}
                for part in (tr, va, ca, te)
            ]
            for i in range(len(sets)):
                for j in range(i + 1, len(sets)):
                    self.assertEqual(sets[i] & sets[j], set())

    def test_h3_causal_replay_boundaries_no_future_leak_no_tick_mixing_and_review_lead_time(self) -> None:
        tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")

        def make_eval_row(
            parcel_key: str,
            local_as_of: datetime,
            deadline_local: datetime,
            *,
            label: int = 1,
            published_local: datetime | None = None,
            handed_over_local: datetime | None = None,
            cancelled_local: datetime | None = None,
        ) -> dict[str, Any]:
            as_of_utc = local_as_of.astimezone(timezone.utc)
            deadline_utc = deadline_local.astimezone(timezone.utc)
            rem_at_as_of = (deadline_utc - as_of_utc).total_seconds() / 60.0
            return {
                "warehouseKey": "wh-hcm-01",
                "warehouseTimeZone": "Asia/Ho_Chi_Minh",
                "warehouseId": WAREHOUSE_ID,
                "parentGroupKey": f"parent-{parcel_key}",
                "parcelKey": parcel_key,
                "asOf": as_of_utc.isoformat(),
                "asOfDt": as_of_utc,
                "publishedAt": published_local.astimezone(timezone.utc).isoformat() if published_local else None,
                "publishedAtDt": published_local.astimezone(timezone.utc) if published_local else None,
                "deadlineAt": deadline_utc.isoformat(),
                "deadlineDt": deadline_utc,
                "stage": "PICKING",
                "orderKind": "SALES",
                "features": {"timeRemainingMinutes": rem_at_as_of},
                "missingMask": {},
                "labelStatus": "FINALIZED",
                "label": label,
                "labelReason": "LATE_HANDOVER" if label == 1 else "ON_TIME_HANDOVER",
                "handedOverAtDt": handed_over_local.astimezone(timezone.utc) if handed_over_local else None,
                "cancelledAtDt": cancelled_local.astimezone(timezone.utc) if cancelled_local else None,
            }

        # 1. Exact reviewAt = 08:00 (+07): 07:55 is valid (within 10m TTL), 08:00 supersedes 07:55 as
        #    one shared snapshot (no mixing), while 08:05 and 08:55 MUST NOT enter 08:00!
        rows = [
            make_eval_row(
                "p-0755-only",
                datetime(2026, 11, 22, 7, 55, tzinfo=tz),
                datetime(2026, 11, 22, 9, 0, tzinfo=tz),
            ),
            make_eval_row(
                "p-0800-live",
                datetime(2026, 11, 22, 8, 0, tzinfo=tz),
                datetime(2026, 11, 22, 9, 0, tzinfo=tz),
            ),
            make_eval_row(
                "p-0800-handed-before-review",
                datetime(2026, 11, 22, 7, 55, tzinfo=tz),
                datetime(2026, 11, 22, 9, 0, tzinfo=tz),
                handed_over_local=datetime(2026, 11, 22, 7, 59, tzinfo=tz),
            ),
            make_eval_row(
                "p-0805-future",
                datetime(2026, 11, 22, 8, 5, tzinfo=tz),
                datetime(2026, 11, 22, 9, 30, tzinfo=tz),
            ),
            make_eval_row(
                "p-0855-future-for-0800",
                datetime(2026, 11, 22, 8, 55, tzinfo=tz),
                datetime(2026, 11, 22, 10, 0, tzinfo=tz),
            ),
        ]
        slots = evaluate.build_shift_slots(rows, tz, review_hours=[8, 9], ttl_seconds=600)
        am_slots = slots["wh-hcm-01|2026-11-22|AM"]
        slot_0800 = am_slots["2026-11-22T08:00"]
        slot_0900 = am_slots["2026-11-22T09:00"]

        # Shared 08:00 tick selected exclusively: 07:55 parcel is NOT mixed in, and 08:05/08:55 are excluded.
        self.assertEqual([r["parcelKey"] for r in slot_0800["rows"]], ["p-0800-live"])
        # 08:55 snapshot (validUntil 09:05) appears at 09:00, never at 08:00.
        self.assertEqual([r["parcelKey"] for r in slot_0900["rows"]], ["p-0855-future-for-0800"])

        # Lead time is computed from reviewAt (09:00 -> deadline 10:00 = 60m), NOT asOf (08:55 -> 65m).
        edf_0855 = evaluate.evaluate_shift_budget(
            [rows[-1]],
            "EDF",
            None,
            tz,
            budget_k=2,
            review_hours=[8, 9],
            ttl_seconds=600,
        )
        self.assertAlmostEqual(edf_0855["medianLeadTimeMinutes"], 60.0, places=5)

        # 2. Strict TTL expiry & publishedAt guard: 07:50 expires at 08:00 (TTL=600s);
        #    07:59 published at 08:01 is not yet visible at 08:00; 07:55 (published 07:56) IS visible.
        ttl_rows = [
            make_eval_row(
                "p-0750-expired",
                datetime(2026, 11, 22, 7, 50, tzinfo=tz),
                datetime(2026, 11, 22, 9, 0, tzinfo=tz),
            ),
            make_eval_row(
                "p-0755-ready",
                datetime(2026, 11, 22, 7, 55, tzinfo=tz),
                datetime(2026, 11, 22, 9, 0, tzinfo=tz),
                published_local=datetime(2026, 11, 22, 7, 56, tzinfo=tz),
            ),
            make_eval_row(
                "p-0759-unready",
                datetime(2026, 11, 22, 7, 59, tzinfo=tz),
                datetime(2026, 11, 22, 9, 0, tzinfo=tz),
                published_local=datetime(2026, 11, 22, 8, 1, tzinfo=tz),
            ),
        ]
        ttl_slots = evaluate.build_shift_slots(ttl_rows, tz, review_hours=[8], ttl_seconds=600)
        self.assertEqual(
            [r["parcelKey"] for r in ttl_slots["wh-hcm-01|2026-11-22|AM"]["2026-11-22T08:00"]["rows"]],
            ["p-0755-ready"],
        )
        # Only expired snapshot at 07:50 -> slot 08:00 exists and is empty (empty slot preserved).
        expired_only = evaluate.build_shift_slots([ttl_rows[0]], tz, review_hours=[8], ttl_seconds=600)
        self.assertEqual(
            expired_only["wh-hcm-01|2026-11-22|AM"]["2026-11-22T08:00"]["rows"],
            [],
        )

        # 3. Shift boundary (13:55 -> 14:00 PM) and midnight rollover (23:55 -> next day 00:00 AM).
        boundary_rows = [
            make_eval_row(
                "p-shift-boundary",
                datetime(2026, 11, 22, 13, 55, tzinfo=tz),
                datetime(2026, 11, 22, 15, 0, tzinfo=tz),
            ),
            make_eval_row(
                "p-midnight-rollover",
                datetime(2026, 11, 22, 23, 55, tzinfo=tz),
                datetime(2026, 11, 23, 1, 0, tzinfo=tz),
            ),
        ]
        boundary_slots = evaluate.build_shift_slots(
            boundary_rows,
            tz,
            review_hours=[0, 14],
            pm_start_hour=14,
            ttl_seconds=600,
        )
        self.assertEqual(
            [r["parcelKey"] for r in boundary_slots["wh-hcm-01|2026-11-22|PM"]["2026-11-22T14:00"]["rows"]],
            ["p-shift-boundary"],
        )
        self.assertEqual(
            [r["parcelKey"] for r in boundary_slots["wh-hcm-01|2026-11-23|AM"]["2026-11-23T00:00"]["rows"]],
            ["p-midnight-rollover"],
        )

    def test_h1_real_exporter_csv_publish_time_competing_only_empty_run_and_failed_run(self) -> None:
        tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")
        # Exact 22-column export.sql CSV format!
        t_0755 = datetime(2026, 11, 22, 7, 55, tzinfo=tz)
        t_0759 = datetime(2026, 11, 22, 7, 59, tzinfo=tz)
        deadline = datetime(2026, 11, 22, 9, 30, tzinfo=tz)

        with tempfile.TemporaryDirectory() as tmp:
            # Case A: Snapshot A (07:55, published 07:56) vs Snapshot B (07:59, published 08:01)
            # At 08:00 review, B is NOT published yet -> slot 08:00 MUST pick A!
            csv_a = pathlib.Path(tmp) / "publish_gate.csv"
            write_csv(
                csv_a,
                [
                    make_feature_row(
                        idx=1,
                        as_of=t_0755,
                        published_at=datetime(2026, 11, 22, 7, 56, tzinfo=tz),
                        run_key="run-a",
                        deadline_at=deadline,
                        parcel_key="p-snap-a",
                        label=1,
                    ),
                    make_feature_row(
                        idx=2,
                        as_of=t_0759,
                        published_at=datetime(2026, 11, 22, 8, 1, tzinfo=tz),
                        run_key="run-b",
                        deadline_at=deadline,
                        parcel_key="p-snap-b",
                        label=1,
                    ),
                ],
            )
            loaded_a = train.load_rows(csv_a, WAREHOUSE_ID)
            slots_a = evaluate.build_shift_slots(loaded_a, tz, review_hours=[8], ttl_seconds=600)
            slot_a = slots_a[f"{'a' * 64}|2026-11-22|AM"]["2026-11-22T08:00"]
            self.assertEqual(slot_a["runKey"], "run-a")
            self.assertEqual([r["parcelKey"] for r in slot_a["rows"]], ["p-snap-a"])

            # Case B: Snapshot B (07:59, published 07:59:30) ONLY has COMPETING_OUTCOME rows.
            # Selecting run BEFORE label filtering means slot 08:00 MUST select B (visible rows =
            # [p-competing], 0 finalized, visibleCompetingCount=1) and NEVER resurrect snapshot A!
            csv_b = pathlib.Path(tmp) / "competing_only.csv"
            write_csv(
                csv_b,
                [
                    make_feature_row(
                        idx=1,
                        as_of=t_0755,
                        published_at=datetime(2026, 11, 22, 7, 56, tzinfo=tz),
                        run_key="run-a",
                        deadline_at=deadline,
                        parcel_key="p-snap-a",
                        label=1,
                    ),
                    make_feature_row(
                        idx=2,
                        as_of=t_0759,
                        published_at=datetime(2026, 11, 22, 7, 59, 30, tzinfo=tz),
                        run_key="run-b-competing",
                        deadline_at=deadline,
                        parcel_key="p-competing",
                        label_status="COMPETING_OUTCOME",
                        label=None,
                    ),
                ],
            )
            loaded_b = train.load_rows(csv_b, WAREHOUSE_ID)
            slots_b = evaluate.build_shift_slots(loaded_b, tz, review_hours=[8], ttl_seconds=600)
            slot_b = slots_b[f"{'a' * 64}|2026-11-22|AM"]["2026-11-22T08:00"]
            self.assertEqual(slot_b["runKey"], "run-b-competing")
            self.assertEqual([r["parcelKey"] for r in slot_b["rows"]], ["p-competing"])
            self.assertEqual(slot_b["visibleFinalizedCount"], 0)
            self.assertEqual(slot_b["visibleCompetingCount"], 1)

            # Case C: Snapshot B (07:59) is a valid EMPTY COMPLETE run (RUN_MARKER).
            # Slot 08:00 selects run-b-empty (empty) and NEVER resurrects A!
            csv_c = pathlib.Path(tmp) / "empty_run.csv"
            write_csv(
                csv_c,
                [
                    make_feature_row(
                        idx=1,
                        as_of=t_0755,
                        published_at=datetime(2026, 11, 22, 7, 56, tzinfo=tz),
                        run_key="run-a",
                        deadline_at=deadline,
                        parcel_key="p-snap-a",
                        label=1,
                    ),
                    make_feature_row(
                        idx=2,
                        as_of=t_0759,
                        published_at=datetime(2026, 11, 22, 7, 59, 20, tzinfo=tz),
                        run_key="run-b-empty",
                        run_state="COMPLETE",
                        record_type="RUN_MARKER",
                        deadline_at=deadline,
                    ),
                ],
            )
            loaded_c = train.load_rows(csv_c, WAREHOUSE_ID)
            slots_c = evaluate.build_shift_slots(loaded_c, tz, review_hours=[8], ttl_seconds=600)
            slot_c = slots_c[f"{'a' * 64}|2026-11-22|AM"]["2026-11-22T08:00"]
            self.assertEqual(slot_c["runKey"], "run-b-empty")
            self.assertEqual(slot_c["rows"], [])
            self.assertFalse(slot_c["blockedByFailedRun"])

            # Case D: Snapshot B (07:59) is a FAILED run (RUN_MARKER).
            # Mirrors GET: slot 08:00 is blockedByFailedRun=True (empty, NEVER falls back to A)!
            csv_d = pathlib.Path(tmp) / "failed_run.csv"
            write_csv(
                csv_d,
                [
                    make_feature_row(
                        idx=1,
                        as_of=t_0755,
                        published_at=datetime(2026, 11, 22, 7, 56, tzinfo=tz),
                        run_key="run-a",
                        deadline_at=deadline,
                        parcel_key="p-snap-a",
                        label=1,
                    ),
                    make_feature_row(
                        idx=2,
                        as_of=t_0759,
                        published_at=datetime(2026, 11, 22, 7, 59, 20, tzinfo=tz),
                        run_key="run-b-failed",
                        run_state="FAILED",
                        record_type="RUN_MARKER",
                        deadline_at=deadline,
                    ),
                ],
            )
            loaded_d = train.load_rows(csv_d, WAREHOUSE_ID)
            slots_d = evaluate.build_shift_slots(loaded_d, tz, review_hours=[8], ttl_seconds=600)
            slot_d = slots_d[f"{'a' * 64}|2026-11-22|AM"]["2026-11-22T08:00"]
            self.assertTrue(slot_d["blockedByFailedRun"])
            self.assertIsNone(slot_d["runKey"])
            self.assertEqual(slot_d["rows"], [])

    def test_h2_rejects_mixed_warehouse_csv_and_enforces_manifest_lineage(self) -> None:
        base = datetime(2026, 10, 1, 1, 0, tzinfo=timezone.utc)
        mixed_rows: list[dict[str, str]] = []
        # Two separate warehouses, 60 late + 60 on-time each -> concatenated would look like 120/120!
        for wh_idx, wh_key in enumerate(("a" * 64, "b" * 64)):
            for i in range(120):
                as_of = base + timedelta(hours=i)
                mixed_rows.append(
                    make_feature_row(
                        idx=wh_idx * 1000 + i,
                        as_of=as_of,
                        deadline_at=as_of + timedelta(hours=2),
                        label=1 if i < 60 else 0,
                        warehouse_key=wh_key,
                        parcel_key=f"wh{wh_idx}-p-{i:04d}",
                    )
                )
        with tempfile.TemporaryDirectory() as tmp:
            mixed_csv = pathlib.Path(tmp) / "mixed.csv"
            write_csv(mixed_csv, mixed_rows)
            with self.assertRaises(ValueError):
                train.load_rows(mixed_csv, WAREHOUSE_ID)

        # Manifest verification checks warehouseId, warehouseKey, warehouseTimeZone, and datasetDigest.
        valid_manifest = {
            "warehouseId": WAREHOUSE_ID,
            "warehouseKey": "a" * 64,
            "warehouseTimeZone": "Asia/Ho_Chi_Minh",
            "datasetDigest": "f" * 64,
        }
        verified = evaluate.verify_export_manifest(
            valid_manifest,
            warehouse_id=WAREHOUSE_ID,
            csv_warehouse_keys={"a" * 64},
            csv_time_zones={"Asia/Ho_Chi_Minh"},
            dataset_digest="f" * 64,
        )
        self.assertEqual(verified["warehouseId"], WAREHOUSE_ID)

        # Wrong third warehouse UUID -> rejected!
        with self.assertRaises(ValueError):
            evaluate.verify_export_manifest(
                valid_manifest,
                warehouse_id="00000400-0000-4000-8000-000000000099",
                csv_warehouse_keys={"a" * 64},
                csv_time_zones={"Asia/Ho_Chi_Minh"},
                dataset_digest="f" * 64,
            )

        # Wrong warehouseKey -> rejected!
        with self.assertRaises(ValueError):
            evaluate.verify_export_manifest(
                valid_manifest,
                warehouse_id=WAREHOUSE_ID,
                csv_warehouse_keys={"b" * 64},
                csv_time_zones={"Asia/Ho_Chi_Minh"},
                dataset_digest="f" * 64,
            )

        # Wrong datasetDigest -> rejected!
        with self.assertRaises(ValueError):
            evaluate.verify_export_manifest(
                valid_manifest,
                warehouse_id=WAREHOUSE_ID,
                csv_warehouse_keys={"a" * 64},
                csv_time_zones={"Asia/Ho_Chi_Minh"},
                dataset_digest="e" * 64,
            )

    def test_holdout_bin_calibration_weights_distinct_parcels_equally(self) -> None:
        # Synthetic logistic artifact that always outputs ~0.85 for every row (bin [0.8, 1.0]).
        stub_logistic = {
            "supportedWarehouses": [WAREHOUSE_ID],
            "supportedOrderKinds": ["SALES"],
            "numericTransforms": {
                k: {
                    "clipMin": -1e6,
                    "clipMax": 1e6,
                    "mean": 0.0,
                    "std": 1.0,
                    "imputeValue": 0.0,
                }
                for k in train.NUMERIC_FEATURES
            },
            "intercept": 0.0,
            "weights": {k: 0.0 for k in train.FEATURE_ORDER},
            "plattCalibration": {"coef": 1.0, "intercept": 1.734601},  # sigmoid(1.734601) ~= 0.85
            "thresholds": {"highProbability": 0.7, "mediumProbability": 0.4},
            "calibratedBins": [
                {"minProbability": 0.8, "maxProbability": 1.0},
            ],
        }
        base = datetime(2026, 11, 20, 1, 0, tzinfo=timezone.utc)
        rows: list[dict[str, Any]] = []
        # 1 late parcel observed 82 times + 29 on-time parcels observed ONCE each!
        # Tick-weighted empirical rate would be 82 / 111 = 0.739 (close to 0.85 -> falsely passes if within tol);
        # distinct-parcel equal-weight empirical rate is 1 / 30 = 0.0333 -> MUST FAIL calibration!
        for tick in range(82):
            rows.append(
                {
                    "warehouseId": WAREHOUSE_ID,
                    "orderKind": "SALES",
                    "stage": "PICKING",
                    "parcelKey": "p-late-repeated",
                    "labelStatus": "FINALIZED",
                    "label": 1,
                    "features": {"timeRemainingMinutes": 30.0},
                    "missingMask": {},
                    "asOfDt": base + timedelta(minutes=tick * 5),
                }
            )
        for i in range(29):
            rows.append(
                {
                    "warehouseId": WAREHOUSE_ID,
                    "orderKind": "SALES",
                    "stage": "PICKING",
                    "parcelKey": f"p-ontime-{i:02d}",
                    "labelStatus": "FINALIZED",
                    "label": 0,
                    "features": {"timeRemainingMinutes": 30.0},
                    "missingMask": {},
                    "asOfDt": base + timedelta(minutes=i * 5),
                }
            )
        bins = evaluate.evaluate_holdout_bins(rows, stub_logistic, min_bin_parcels=30, max_bin_error=0.12)
        self.assertEqual(len(bins), 1)
        b = bins[0]
        self.assertEqual(b["calibrationUnit"], "DISTINCT_PARCEL_EQUAL_WEIGHT")
        self.assertEqual(b["distinctParcels"], 30)
        self.assertEqual(b["tickCount"], 111)
        self.assertAlmostEqual(b["empiricalRate"], 1.0 / 30.0, places=4)
        self.assertFalse(b["verifiedOnHoldout"])
        self.assertFalse(b["calibrated"])

    def test_high1_rejects_holdout_overlapping_training_window_or_parents(self) -> None:
        base = datetime(2026, 9, 1, 1, 0, tzinfo=timezone.utc)
        # 50-day training export (200 observations = 4/day * 50 days)
        full_rows: list[dict[str, str]] = []
        for i in range(200):
            as_of = base + timedelta(hours=i * 6)
            deadline = as_of + timedelta(hours=2)
            full_rows.append(
                make_feature_row(
                    idx=i,
                    as_of=as_of,
                    deadline_at=deadline,
                    label=i % 2,
                    handed_over_at=as_of + timedelta(minutes=30 if i % 2 == 0 else 160),
                    outcome_available_at=deadline + timedelta(hours=24),
                )
            )
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = pathlib.Path(tmp)
            full_csv = tmp_dir / "50days.csv"
            first20_csv = tmp_dir / "first20days.csv"
            write_csv(full_csv, full_rows)
            write_csv(first20_csv, full_rows[:80])

            loaded_full = train.load_rows(full_csv, WAREHOUSE_ID)
            tr, va, ca, te = train.temporal_split(loaded_full)
            baseline = train.fit_empirical_baseline(tr, WAREHOUSE_ID, "emp-v1", min_cohort_samples=10)
            logistic = train.fit_calibrated_logistic(tr, va, ca, WAREHOUSE_ID, "log-v1")
            emp_sha = hashlib.sha256(json.dumps(baseline, sort_keys=True).encode("utf-8")).hexdigest()
            log_sha = hashlib.sha256(json.dumps(logistic, sort_keys=True).encode("utf-8")).hexdigest()
            train_manifest = {
                "warehouseId": WAREHOUSE_ID,
                "trainingLineage": train.build_training_lineage(
                    tr, va, ca, te, warehouse_keys={"a" * 64}
                ),
                "artifacts": {
                    "empirical": {"path": "baseline-empirical.json", "sha256": emp_sha},
                    "logistic": {"path": "calibrated-logistic.json", "sha256": log_sha},
                },
            }

            # 1. Legitimate holdout tail from the same 50-day split passes cleanly!
            ok = evaluate.verify_holdout_disjoint_from_training(
                train_manifest,
                warehouse_id=WAREHOUSE_ID,
                holdout_rows=te,
                empirical_digest=emp_sha,
                logistic_digest=log_sha,
                csv_warehouse_keys={"a" * 64},
            )
            self.assertEqual(ok["warehouseId"], WAREHOUSE_ID)
            self.assertGreater(ok["checkedHoldoutObservations"], 0)

            # 2. Evaluating on the first 20 days (whose 20% tail overlaps the fit window!) MUST FAIL!
            loaded_20 = train.load_rows(first20_csv, WAREHOUSE_ID)
            _, _, _, bad_holdout = train.temporal_split(loaded_20)
            with self.assertRaises(ValueError):
                evaluate.verify_holdout_disjoint_from_training(
                    train_manifest,
                    warehouse_id=WAREHOUSE_ID,
                    holdout_rows=bad_holdout,
                    empirical_digest=emp_sha,
                    logistic_digest=log_sha,
                    csv_warehouse_keys={"a" * 64},
                )

            # 3. Post-fit timestamp that reuses a training parentGroupKey MUST FAIL!
            reused_parent_row = dict(te[0])
            reused_parent_row["parentGroupKey"] = tr[0]["parentGroupKey"]
            with self.assertRaises(ValueError):
                evaluate.verify_holdout_disjoint_from_training(
                    train_manifest,
                    warehouse_id=WAREHOUSE_ID,
                    holdout_rows=[reused_parent_row],
                    empirical_digest=emp_sha,
                    logistic_digest=log_sha,
                    csv_warehouse_keys={"a" * 64},
                )

            # 4. Artifact digest mismatch against training manifest MUST FAIL!
            with self.assertRaises(ValueError):
                evaluate.verify_holdout_disjoint_from_training(
                    train_manifest,
                    warehouse_id=WAREHOUSE_ID,
                    holdout_rows=te,
                    empirical_digest="0" * 64,
                    logistic_digest=log_sha,
                    csv_warehouse_keys={"a" * 64},
                )

    def test_high2_replay_consumes_budget_before_outcome_and_keeps_excluded_rows_for_edf_and_coverage(
        self,
    ) -> None:
        tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")
        t_0758 = datetime(2026, 11, 22, 7, 58, tzinfo=tz)
        t_cancel_after = datetime(2026, 11, 22, 8, 4, tzinfo=tz)
        fmt = lambda dt: dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")

        # Synthetic reproducer from review: K=1 at 08:00.
        # Parcel #1 has nearest deadline (08:30) and cancels at 08:04 (COMPETING_OUTCOME).
        # Parcel #2 has later deadline (09:00) and truly breaches (FINALIZED, label=1).
        # At 08:00 review, manager CANNOT know #1 will cancel 4 minutes later, so EDF MUST
        # spend K=1 on #1 -> precision=0.0, recall=0.0, selectedCompetingCount=1!
        p1 = make_feature_row(
            idx=1,
            as_of=t_0758,
            deadline_at=datetime(2026, 11, 22, 8, 30, tzinfo=tz),
            parcel_key="p-nearest-cancels-0804",
            label_status="COMPETING_OUTCOME",
            label=None,
            time_remaining_min=32.0,
        )
        p1["cancelled_at"] = fmt(t_cancel_after)
        p2 = make_feature_row(
            idx=2,
            as_of=t_0758,
            deadline_at=datetime(2026, 11, 22, 9, 0, tzinfo=tz),
            parcel_key="p-second-truly-late",
            label_status="FINALIZED",
            label=1,
            handed_over_at=datetime(2026, 11, 22, 9, 30, tzinfo=tz),
            time_remaining_min=62.0,
        )
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "replay.csv"
            write_csv(csv_path, [p1, p2])
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            edf = evaluate.evaluate_shift_budget(
                loaded,
                "EDF",
                None,
                tz,
                budget_k=1,
                review_hours=[8],
                ttl_seconds=600,
            )
            self.assertEqual(edf["selectedCount"], 1)
            self.assertEqual(edf["selectedCompetingCount"], 1)
            self.assertEqual(edf["selectedFinalizedCount"], 0)
            self.assertAlmostEqual(edf["precisionAtK"], 0.0, places=5)
            self.assertAlmostEqual(edf["recallAtK"], 0.0, places=5)

            # Excluded observation with a known FINALIZED breach outcome is preserved on load
            # so EDF can rank it and model scorers return None (honest coverage denominator).
            p_excl = make_feature_row(
                idx=3,
                as_of=t_0758,
                deadline_at=datetime(2026, 11, 22, 8, 20, tzinfo=tz),
                parcel_key="p-excluded-breach",
                label_status="FINALIZED",
                label=1,
                handed_over_at=datetime(2026, 11, 22, 9, 10, tzinfo=tz),
                exclusion_code="INSUFFICIENT_DATA",
                time_remaining_min=22.0,
            )
            csv_excl = pathlib.Path(tmp) / "excl.csv"
            write_csv(csv_excl, [p_excl, p2])
            loaded_excl = train.load_rows(csv_excl, WAREHOUSE_ID)
            excl_row = next(r for r in loaded_excl if r["parcelKey"] == "p-excluded-breach")
            self.assertEqual(excl_row["recordType"], "EXCLUDED_OBSERVATION")
            self.assertEqual(excl_row["labelStatus"], "FINALIZED")
            self.assertEqual(excl_row["label"], 1)

            stub_emp = {
                "supportedWarehouses": [WAREHOUSE_ID],
                "supportedOrderKinds": ["SALES"],
                "minCohortSamples": 1,
                "binEdges": {
                    "stageAgeMinutes": [30.0, 90.0],
                    "stageOtherParcelsCount": [10.0, 30.0],
                    "remainingPickQty": [2.0, 6.0],
                },
                "cohorts": {
                    f"{WAREHOUSE_ID}|PICKING|SALES|*|*|*": {
                        "p50Minutes": 45.0,
                        "p80Minutes": 90.0,
                        "distinctParcels": 50,
                    }
                },
            }
            # Model scorer MUST skip excluded observation while EDF still ranks & catches it.
            self.assertIsNone(evaluate.score_empirical(stub_emp, excl_row))
            edf_excl = evaluate.evaluate_shift_budget(
                loaded_excl,
                "EDF",
                None,
                tz,
                budget_k=1,
                review_hours=[8],
                ttl_seconds=600,
            )
            self.assertAlmostEqual(edf_excl["precisionAtK"], 1.0, places=5)
            self.assertAlmostEqual(edf_excl["recallAtK"], 0.5, places=5)

    def test_high2_business_ineligible_excluded_from_edf_while_scorer_only_exclusions_kept(
        self,
    ) -> None:
        """
        Reproducer from 2026-11-23 Manager & Time Review (High #2):
        - PARENT_BLOCKED and UNSUPPORTED_STATUS rows are out of operational scope for BOTH EDF and
          predictive models; if EDF ranks them ahead of eligible parcels, EDF precision collapses to
          0.0 while the model gets 1.0 (false lift).
        - After dropping business-ineligible rows before building the shared cohort, BOTH EDF and
          the model select the eligible late parcel (precision 1.0 vs 1.0, zero false lift).
        - Meanwhile, scorer-only INSUFFICIENT_DATA rows on eligible parcels STILL stay in the shared
          cohort for EDF ranking and honest model recall/coverage accounting.
        """
        tz = evaluate.resolve_timezone("Asia/Ho_Chi_Minh")
        t_0758 = datetime(2026, 11, 22, 7, 58, tzinfo=tz)

        # Business-ineligible on-time parcel with earliest deadline (would trick EDF if not filtered!)
        p_blocked = make_feature_row(
            idx=1,
            as_of=t_0758,
            deadline_at=datetime(2026, 11, 22, 8, 10, tzinfo=tz),
            parcel_key="p-parent-blocked",
            label_status="FINALIZED",
            label=0,
            handed_over_at=datetime(2026, 11, 22, 8, 5, tzinfo=tz),
            exclusion_code="PARENT_BLOCKED",
            time_remaining_min=12.0,
        )
        p_unsupported = make_feature_row(
            idx=2,
            as_of=t_0758,
            deadline_at=datetime(2026, 11, 22, 8, 15, tzinfo=tz),
            parcel_key="p-unsupported-status",
            label_status="FINALIZED",
            label=0,
            handed_over_at=datetime(2026, 11, 22, 8, 10, tzinfo=tz),
            exclusion_code="UNSUPPORTED_STATUS",
            time_remaining_min=17.0,
        )
        # Eligible late parcel (both EDF and empirical model should select this with K=1).
        p_eligible_late = make_feature_row(
            idx=3,
            as_of=t_0758,
            deadline_at=datetime(2026, 11, 22, 8, 30, tzinfo=tz),
            parcel_key="p-eligible-late",
            label_status="FINALIZED",
            label=1,
            handed_over_at=datetime(2026, 11, 22, 9, 10, tzinfo=tz),
            time_remaining_min=32.0,
        )
        # Scorer-only excluded eligible breach (MUST stay in shared cohort for recall denominator!).
        p_insuff_breach = make_feature_row(
            idx=4,
            as_of=t_0758,
            deadline_at=datetime(2026, 11, 22, 8, 45, tzinfo=tz),
            parcel_key="p-insuff-data-breach",
            label_status="FINALIZED",
            label=1,
            handed_over_at=datetime(2026, 11, 22, 9, 20, tzinfo=tz),
            exclusion_code="INSUFFICIENT_DATA",
            time_remaining_min=47.0,
        )
        stub_emp = {
            "supportedWarehouses": [WAREHOUSE_ID],
            "supportedOrderKinds": ["SALES"],
            "minCohortSamples": 1,
            "binEdges": {
                "stageAgeMinutes": [30.0, 90.0],
                "stageOtherParcelsCount": [10.0, 30.0],
                "remainingPickQty": [2.0, 6.0],
            },
            "cohorts": {
                f"{WAREHOUSE_ID}|PICKING|SALES|*|*|*": {
                    "p50Minutes": 45.0,
                    "p80Minutes": 90.0,
                    "distinctParcels": 50,
                }
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = pathlib.Path(tmp) / "ineligible_vs_scorer.csv"
            write_csv(csv_path, [p_blocked, p_unsupported, p_eligible_late, p_insuff_breach])
            loaded = train.load_rows(csv_path, WAREHOUSE_ID)
            slots = evaluate.build_shift_slots(loaded, tz, review_hours=[8], ttl_seconds=600)
            slot_keys = [
                r["parcelKey"]
                for r in slots[f"{'a' * 64}|2026-11-22|AM"]["2026-11-22T08:00"]["rows"]
            ]
            # Business-ineligible rows dropped; eligible + scorer-only INSUFFICIENT_DATA kept!
            self.assertNotIn("p-parent-blocked", slot_keys)
            self.assertNotIn("p-unsupported-status", slot_keys)
            self.assertEqual(sorted(slot_keys), ["p-eligible-late", "p-insuff-data-breach"])

            edf = evaluate.evaluate_shift_budget(
                loaded, "EDF", None, tz, budget_k=1, review_hours=[8], precomputed_shifts=slots
            )
            emp = evaluate.evaluate_shift_budget(
                loaded,
                "EMPIRICAL_DURATION",
                stub_emp,
                tz,
                budget_k=1,
                review_hours=[8],
                precomputed_shifts=slots,
            )
            # Zero artificial lift: both EDF and empirical model achieve 1.0 precision and 0.5 recall!
            self.assertAlmostEqual(edf["precisionAtK"], 1.0, places=5)
            self.assertAlmostEqual(emp["precisionAtK"], 1.0, places=5)
            self.assertAlmostEqual(edf["recallAtK"], 0.5, places=5)
            self.assertAlmostEqual(emp["recallAtK"], 0.5, places=5)

    def test_high3_rejects_holdout_before_calibration_labels_mature(self) -> None:
        """
        Exact reproducer from 2026-11-23 Manager & Time Review (High #3):
        Fit/calibration snapshots end 2026-09-03, but Platt calibration labels only mature on
        2026-09-09. Holdout 2026-09-04..07 starts AFTER fitMaxAsOf (03/09) yet BEFORE modelReadyAt
        (09/09) and MUST be rejected; holdout starting 2026-09-10 passes cleanly.
        """
        fit_end = datetime(2026, 9, 3, 18, 0, tzinfo=timezone.utc)
        cal_label_mature = datetime(2026, 9, 9, 18, 0, tzinfo=timezone.utc)
        holdout_early = datetime(2026, 9, 4, 8, 0, tzinfo=timezone.utc)
        holdout_valid = datetime(2026, 9, 10, 8, 0, tzinfo=timezone.utc)

        tr_row = {
            "recordType": "OBSERVATION",
            "asOfDt": datetime(2026, 9, 1, 8, 0, tzinfo=timezone.utc),
            "outcomeAvailableAtDt": datetime(2026, 9, 2, 12, 0, tzinfo=timezone.utc),
            "handedOverAtDt": datetime(2026, 9, 1, 10, 0, tzinfo=timezone.utc),
            "parentGroupKey": "parent-tr-1",
            "parcelKey": "parcel-tr-1",
        }
        cal_row = {
            "recordType": "OBSERVATION",
            "asOfDt": fit_end,
            "outcomeAvailableAtDt": cal_label_mature,
            "handedOverAtDt": datetime(2026, 9, 8, 12, 0, tzinfo=timezone.utc),
            "parentGroupKey": "parent-cal-1",
            "parcelKey": "parcel-cal-1",
        }
        early_test_row = {
            "recordType": "OBSERVATION",
            "asOfDt": holdout_early,
            "parentGroupKey": "parent-ho-early",
            "parcelKey": "parcel-ho-early",
        }
        valid_test_row = {
            "recordType": "OBSERVATION",
            "asOfDt": holdout_valid,
            "parentGroupKey": "parent-ho-valid",
            "parcelKey": "parcel-ho-valid",
        }

        lineage = train.build_training_lineage(
            [tr_row], [], [cal_row], [valid_test_row], warehouse_keys={"a" * 64}
        )
        self.assertEqual(lineage["fitMaxAsOf"], "2026-09-03T18:00:00Z")
        self.assertEqual(lineage["fitMaxOutcomeAvailableAt"], "2026-09-09T18:00:00Z")
        self.assertEqual(lineage["modelReadyAt"], "2026-09-09T18:00:00Z")

        manifest = {
            "warehouseId": WAREHOUSE_ID,
            "trainingLineage": lineage,
            "artifacts": {
                "empirical": {"path": "baseline-empirical.json", "sha256": "a" * 64},
                "logistic": {"path": "calibrated-logistic.json", "sha256": "b" * 64},
            },
        }

        # Holdout on 04/09 (after 03/09 fitMaxAsOf, before 09/09 calibration maturity) MUST FAIL!
        with self.assertRaises(ValueError):
            evaluate.verify_holdout_disjoint_from_training(
                manifest,
                warehouse_id=WAREHOUSE_ID,
                holdout_rows=[early_test_row],
                empirical_digest="a" * 64,
                logistic_digest="b" * 64,
                csv_warehouse_keys={"a" * 64},
            )

        # Holdout on 10/09 (after 09/09 modelReadyAt) PASSES!
        verified = evaluate.verify_holdout_disjoint_from_training(
            manifest,
            warehouse_id=WAREHOUSE_ID,
            holdout_rows=[valid_test_row],
            empirical_digest="a" * 64,
            logistic_digest="b" * 64,
            csv_warehouse_keys={"a" * 64},
        )
        self.assertEqual(verified["modelReadyAt"], "2026-09-09T18:00:00Z")

        # Legacy manifest missing modelReadyAt MUST fail closed!
        legacy_manifest = json.loads(json.dumps(manifest))
        del legacy_manifest["trainingLineage"]["modelReadyAt"]
        with self.assertRaises(ValueError):
            evaluate.verify_holdout_disjoint_from_training(
                legacy_manifest,
                warehouse_id=WAREHOUSE_ID,
                holdout_rows=[valid_test_row],
                empirical_digest="a" * 64,
                logistic_digest="b" * 64,
                csv_warehouse_keys={"a" * 64},
            )


if __name__ == "__main__":
    unittest.main()
