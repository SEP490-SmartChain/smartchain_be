#!/usr/bin/env python3
"""
UC-166 (Report 3 UC-156) temporal evaluation & release-gate checker.

Evaluates Earliest-Deadline-First (EDF), EMPIRICAL_DURATION baseline and
CALIBRATED_LOGISTIC under a distinct-parcel per-(warehouse, local date, shift)
intervention budget K (default K=10) with registered manager review slots and
budget rollover.
- Uses real IANA warehouse timezone (never fixed UTC+7 or UTC date).
- Pairs shifts strictly by (warehouseKey, localDate, shift) and retains shifts
  where a strategy selects zero parcels (scored as 0.0 precision, never dropped).
- Evaluates probability bin calibration independently on the holdout test split
  and emits a signed release-decision manifest binding warehouseId, artifactDigest,
  datasetDigest, evaluationReportSha256, gatePassed, and approvedProbabilityBins.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import pathlib
from datetime import datetime, timedelta, timezone, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np

from train import (
    BUSINESS_INELIGIBLE_EXCLUSION_CODES,
    FEATURE_ORDER,
    assign_bin,
    load_rows,
    parse_iso,
    temporal_split,
    vectorize,
)


def is_business_ineligible(row: dict[str, Any]) -> bool:
    """
    High #2: Separates capture-time business-ineligible exclusions (PARENT_BLOCKED,
    UNSUPPORTED_STATUS, MISSING_CALENDAR, ACTIVE_OVER_30D) from scorer-only exclusions
    on eligible parcels (INSUFFICIENT_DATA, OUT_OF_SCOPE). Business-ineligible rows
    are out of scope for BOTH EDF and predictive models and must never inflate lift.
    """
    code = str(row.get("exclusionCode") or "").strip().upper()
    return code in BUSINESS_INELIGIBLE_EXCLUSION_CODES


def resolve_timezone(tz_name: str) -> tzinfo:
    name = (tz_name or "").strip()
    if not name:
        raise ValueError("warehouse_time_zone is required for shift evaluation")
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        # Fallback for environments without tzdata package installed (e.g. minimal Windows Python).
        fixed_offsets = {
            "UTC": 0,
            "Etc/UTC": 0,
            "Asia/Ho_Chi_Minh": 7,
            "Asia/Saigon": 7,
            "Asia/Bangkok": 7,
            "Asia/Singapore": 8,
            "Asia/Tokyo": 9,
        }
        if name in fixed_offsets:
            return timezone(timedelta(hours=fixed_offsets[name]), name=name)
        raise ValueError(f"Unknown or unavailable IANA timezone: {name}")


def brier_score(y_true: np.ndarray, y_prob: np.ndarray) -> float:
    return float(np.mean((y_true.astype(float) - y_prob.astype(float)) ** 2))


def average_precision(y_true: np.ndarray, y_score: np.ndarray) -> float:
    y = np.asarray(y_true, dtype=int)
    s = np.asarray(y_score, dtype=float)
    total_pos = int(np.sum(y == 1))
    if total_pos == 0:
        return 0.0
    order = np.argsort(-s, kind="mergesort")
    y_sorted = y[order]
    s_sorted = s[order]
    # Group tied scores (matches sklearn.metrics.average_precision_score step integral).
    distinct_idx = np.where(np.diff(s_sorted) != 0)[0]
    threshold_idxs = np.r_[distinct_idx, y_sorted.size - 1]
    tps = np.cumsum(y_sorted)[threshold_idxs]
    fps = (1 + threshold_idxs) - tps
    precisions = tps / np.maximum(tps + fps, 1)
    recalls = tps / total_pos
    recalls_prev = np.r_[0.0, recalls[:-1]]
    return float(np.sum((recalls - recalls_prev) * precisions))


def score_empirical(artifact: dict[str, Any], row: dict[str, Any]) -> tuple[str, float] | None:
    if row.get("recordType", "OBSERVATION") != "OBSERVATION" or row.get("exclusionCode"):
        return None
    if (
        row["warehouseId"] not in artifact["supportedWarehouses"]
        or row["orderKind"] not in artifact["supportedOrderKinds"]
    ):
        return None
    f = row["features"]
    rem = f.get("timeRemainingMinutes")
    if rem is None or rem <= 0:
        return None
    edges = artifact["binEdges"]
    age_bin = assign_bin(f.get("stageAgeMinutes"), edges["stageAgeMinutes"])
    load_bin = assign_bin(f.get("stageOtherParcelsCount"), edges["stageOtherParcelsCount"])
    qty_val = f.get("remainingPickQty") if f.get("remainingPickQty") is not None else f.get("totalItemQty", 0)
    qty_bin = assign_bin(qty_val, edges["remainingPickQty"])
    base = f"{row['warehouseId']}|{row['stage']}|{row['orderKind']}"
    stats = None
    for key in (
        f"{base}|{age_bin}|{load_bin}|{qty_bin}",
        f"{base}|{age_bin}|{load_bin}|*",
        f"{base}|{age_bin}|*|*",
        f"{base}|*|*|*",
    ):
        cand = artifact["cohorts"].get(key)
        if cand and cand["distinctParcels"] >= artifact["minCohortSamples"]:
            stats = cand
            break
    if stats is None:
        return None
    tier = "HIGH" if rem < stats["p50Minutes"] else "MEDIUM" if rem < stats["p80Minutes"] else "LOW"
    return tier, float(stats["p80Minutes"] - rem)


def score_logistic(artifact: dict[str, Any], row: dict[str, Any]) -> tuple[str, float, float] | None:
    if row.get("recordType", "OBSERVATION") != "OBSERVATION" or row.get("exclusionCode"):
        return None
    if (
        row["warehouseId"] not in artifact["supportedWarehouses"]
        or row["orderKind"] not in artifact["supportedOrderKinds"]
    ):
        return None
    f = row["features"]
    rem = f.get("timeRemainingMinutes")
    if rem is None or rem <= 0:
        return None
    vec = vectorize(row, artifact["numericTransforms"])
    raw_logit = artifact["intercept"] + sum(
        artifact["weights"].get(fn, 0.0) * vec.get(fn, 0.0) for fn in FEATURE_ORDER
    )
    platt = artifact["plattCalibration"]
    z = platt["coef"] * raw_logit + platt["intercept"]
    prob = 1.0 / (1.0 + math.exp(-z)) if z >= 0 else math.exp(z) / (1.0 + math.exp(z))
    thr = artifact["thresholds"]
    tier = "HIGH" if prob >= thr["highProbability"] else "MEDIUM" if prob >= thr["mediumProbability"] else "LOW"
    return tier, prob, prob


DEFAULT_TTL_SECONDS = 600


def shift_key(
    dt: datetime,
    warehouse_key: str,
    tz: tzinfo,
    pm_start_hour: int = 14,
) -> tuple[str, datetime]:
    local_dt = dt.astimezone(tz)
    shift = "AM" if local_dt.hour < pm_start_hour else "PM"
    return f"{warehouse_key}|{local_dt.date().isoformat()}|{shift}", local_dt


def _registered_local_review_times_for_date(
    local_date: Any,
    tz: tzinfo,
    review_slot_minutes: int = 60,
    review_hours: list[int] | None = None,
) -> list[tuple[str, datetime]]:
    """Returns ordered (slot_key, review_local_dt) pairs for a single warehouse-local date."""
    out: list[tuple[str, datetime]] = []
    if review_hours:
        for h in sorted(set(int(x) for x in review_hours)):
            if not (0 <= h <= 23):
                raise ValueError(f"Review hour must be between 0 and 23, got {h}")
            dt_local = datetime(local_date.year, local_date.month, local_date.day, h, 0, tzinfo=tz)
            out.append((f"{local_date.isoformat()}T{h:02d}:00", dt_local))
        return out

    step = max(1, int(review_slot_minutes))
    minute_of_day = 0
    slot_idx = 0
    while minute_of_day < 24 * 60:
        h, m = divmod(minute_of_day, 60)
        dt_local = datetime(local_date.year, local_date.month, local_date.day, h, m, tzinfo=tz)
        out.append((f"{local_date.isoformat()}S{slot_idx:04d}", dt_local))
        minute_of_day += step
        slot_idx += 1
    return out


def _row_visible_at_review(row: dict[str, Any], review_at_utc: datetime) -> bool:
    deadline_dt = row.get("deadlineDt")
    if deadline_dt is None or deadline_dt <= review_at_utc:
        return False
    handed_over_dt = row.get("handedOverAtDt")
    if handed_over_dt is not None and handed_over_dt <= review_at_utc:
        return False
    cancelled_dt = row.get("cancelledAtDt")
    if cancelled_dt is not None and cancelled_dt <= review_at_utc:
        return False
    return True


def verify_export_manifest(
    manifest: dict[str, Any],
    *,
    warehouse_id: str,
    csv_warehouse_keys: set[str],
    csv_time_zones: set[str],
    dataset_digest: str,
    cli_time_zone: str = "",
    require_dataset_digest: bool = True,
) -> dict[str, str]:
    """
    H2: Verifies that the exported CSV belongs exclusively to `warehouse_id` via an
    authoritative export manifest binding warehouseId, pseudonymized warehouseKey,
    warehouseTimeZone, and datasetDigest. Fails closed on any mixing or mismatch.
    """
    if not isinstance(manifest, dict):
        raise ValueError("Export manifest must be a JSON object (H2).")
    if len(csv_warehouse_keys) != 1:
        raise ValueError(
            f"Expected exactly 1 warehouse_key in CSV, found {len(csv_warehouse_keys)} (H2)."
        )
    if len(csv_time_zones) > 1:
        raise ValueError(
            f"Expected a single warehouse_time_zone in CSV, found {sorted(csv_time_zones)} (H2)."
        )

    csv_wh_key = next(iter(csv_warehouse_keys))
    csv_tz = next(iter(csv_time_zones), "")

    manifest_wh_id = str(manifest.get("warehouseId") or "").strip()
    manifest_wh_key = str(manifest.get("warehouseKey") or "").strip().lower()
    manifest_tz = str(manifest.get("warehouseTimeZone") or "").strip()
    manifest_digest = str(manifest.get("datasetDigest") or "").strip().lower()

    if not manifest_wh_id or manifest_wh_id.lower() != warehouse_id.strip().lower():
        raise ValueError(
            f"Export manifest warehouseId ({manifest_wh_id}) does not match --warehouse-id ({warehouse_id}) (H2)."
        )
    if not manifest_wh_key or manifest_wh_key != csv_wh_key.lower():
        raise ValueError(
            f"Export manifest warehouseKey ({manifest_wh_key}) does not match CSV warehouse_key ({csv_wh_key}) (H2)."
        )
    if not manifest_tz:
        raise ValueError("Export manifest warehouseTimeZone is required (H2).")
    if csv_tz and manifest_tz != csv_tz:
        raise ValueError(
            f"Export manifest warehouseTimeZone ({manifest_tz}) does not match CSV ({csv_tz}) (H2)."
        )
    if cli_time_zone.strip() and manifest_tz != cli_time_zone.strip():
        raise ValueError(
            f"CLI --warehouse-time-zone ({cli_time_zone.strip()}) does not match manifest ({manifest_tz}) (H2)."
        )
    if require_dataset_digest:
        if not manifest_digest:
            raise ValueError("Export manifest datasetDigest is required for release decisions (H2).")
        if manifest_digest != dataset_digest.lower():
            raise ValueError(
                f"Export manifest datasetDigest ({manifest_digest}) does not match CSV SHA-256 ({dataset_digest}) (H2)."
            )
    elif manifest_digest and manifest_digest != dataset_digest.lower():
        raise ValueError(
            f"Export manifest datasetDigest ({manifest_digest}) does not match CSV SHA-256 ({dataset_digest}) (H2)."
        )

    return {
        "warehouseId": manifest_wh_id,
        "warehouseKey": manifest_wh_key,
        "warehouseTimeZone": manifest_tz,
        "datasetDigest": dataset_digest.lower(),
    }


def verify_holdout_disjoint_from_training(
    train_manifest: dict[str, Any],
    *,
    warehouse_id: str,
    holdout_rows: list[dict[str, Any]],
    empirical_digest: str,
    logistic_digest: str | None = None,
    csv_warehouse_keys: set[str] | None = None,
) -> dict[str, Any]:
    """
    High #1: Verifies that the evaluated artifacts match the training manifest digests AND
    that the evaluated holdout rows are strictly disjoint in both time (asOf > fitMaxAsOf)
    and entity lineage (parentGroupKey & parcelKey) from the fit/val/calibration splits.
    """
    if not isinstance(train_manifest, dict):
        raise ValueError("Training manifest must be a JSON object (High #1).")

    manifest_wh_id = str(train_manifest.get("warehouseId") or "").strip()
    if not manifest_wh_id or manifest_wh_id.lower() != warehouse_id.strip().lower():
        raise ValueError(
            f"Training manifest warehouseId ({manifest_wh_id}) does not match --warehouse-id ({warehouse_id}) (High #1)."
        )

    artifacts = train_manifest.get("artifacts")
    if not isinstance(artifacts, dict):
        raise ValueError("Training manifest artifacts section is required (High #1).")

    emp_sha = str((artifacts.get("empirical") or {}).get("sha256") or "").strip().lower()
    if not emp_sha or emp_sha != empirical_digest.lower():
        raise ValueError(
            f"Empirical artifact SHA-256 ({empirical_digest}) does not match training manifest ({emp_sha}) (High #1)."
        )

    if logistic_digest is not None:
        log_sha = str((artifacts.get("logistic") or {}).get("sha256") or "").strip().lower()
        if not log_sha or log_sha != logistic_digest.lower():
            raise ValueError(
                f"Logistic artifact SHA-256 ({logistic_digest}) does not match training manifest ({log_sha}) (High #1)."
            )

    lineage = train_manifest.get("trainingLineage")
    if not isinstance(lineage, dict):
        raise ValueError(
            "Training manifest is missing trainingLineage (fitMaxAsOf/fitParentKeys/fitParcelKeys) (High #1)."
        )

    fit_max_str = str(lineage.get("fitMaxAsOf") or "").strip()
    if not fit_max_str:
        raise ValueError("Training manifest trainingLineage.fitMaxAsOf is required (High #1).")
    fit_max_dt = parse_iso(fit_max_str)

    # High #3: Holdout cannot precede the earliest timestamp when ALL fit/validation/Platt
    # calibration labels matured (modelReadyAt = max(fitMaxAsOf, fitMaxOutcomeAvailableAt)).
    model_ready_str = str(lineage.get("modelReadyAt") or "").strip()
    if not model_ready_str:
        raise ValueError(
            "Training manifest trainingLineage.modelReadyAt is required to verify label maturity before holdout (High #3)."
        )
    model_ready_dt = parse_iso(model_ready_str)
    fit_max_outcome_str = str(lineage.get("fitMaxOutcomeAvailableAt") or "").strip()
    if fit_max_outcome_str:
        model_ready_dt = max(model_ready_dt, parse_iso(fit_max_outcome_str))
    model_ready_dt = max(model_ready_dt, fit_max_dt)

    lineage_wh_key = str(lineage.get("warehouseKey") or "").strip().lower()
    if lineage_wh_key and csv_warehouse_keys:
        if len(csv_warehouse_keys) != 1 or next(iter(csv_warehouse_keys)).lower() != lineage_wh_key:
            raise ValueError(
                "Holdout CSV warehouse_key does not match training manifest trainingLineage.warehouseKey (High #1)."
            )

    fit_parent_keys = set(str(k) for k in (lineage.get("fitParentKeys") or []) if str(k))
    fit_parcel_keys = set(str(k) for k in (lineage.get("fitParcelKeys") or []) if str(k))

    holdout_obs = [
        r for r in holdout_rows if r.get("recordType", "OBSERVATION") != "RUN_MARKER"
    ]
    if not holdout_obs:
        raise ValueError("Holdout evaluation split contains zero observations (High #1).")

    holdout_min_dt = min(r["asOfDt"] for r in holdout_obs)
    if holdout_min_dt <= fit_max_dt:
        raise ValueError(
            f"Holdout window starts at {holdout_min_dt.isoformat()} which overlaps or precedes "
            f"training fitMaxAsOf ({fit_max_dt.isoformat()}) (High #1)."
        )
    if holdout_min_dt < model_ready_dt:
        raise ValueError(
            f"Holdout window starts at {holdout_min_dt.isoformat()} before training/calibration "
            f"labels matured at modelReadyAt ({model_ready_dt.isoformat()}) (High #3)."
        )

    holdout_parents = {str(r["parentGroupKey"]) for r in holdout_obs if r.get("parentGroupKey")}
    parent_overlap = sorted(fit_parent_keys & holdout_parents)
    if parent_overlap:
        raise ValueError(
            f"Holdout shares {len(parent_overlap)} parentGroupKey(s) with training fit splits "
            f"(first: {parent_overlap[0]}) (High #1)."
        )

    holdout_parcels = {str(r["parcelKey"]) for r in holdout_obs if r.get("parcelKey")}
    parcel_overlap = sorted(fit_parcel_keys & holdout_parcels)
    if parcel_overlap:
        raise ValueError(
            f"Holdout shares {len(parcel_overlap)} parcelKey(s) with training fit splits "
            f"(first: {parcel_overlap[0]}) (High #1)."
        )

    return {
        "warehouseId": manifest_wh_id,
        "splitProtocol": str(lineage.get("splitProtocol") or ""),
        "fitMaxAsOf": fit_max_str,
        "fitMaxOutcomeAvailableAt": fit_max_outcome_str or model_ready_str,
        "modelReadyAt": model_ready_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        "holdoutMinAsOf": holdout_min_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        "checkedHoldoutObservations": len(holdout_obs),
        "checkedHoldoutParents": len(holdout_parents),
        "checkedHoldoutParcels": len(holdout_parcels),
    }


def build_shift_slots(
    test_rows: list[dict[str, Any]],
    tz: tzinfo,
    review_slot_minutes: int = 60,
    review_hours: list[int] | None = None,
    pm_start_hour: int = 14,
    ttl_seconds: int = DEFAULT_TTL_SECONDS,
) -> dict[str, dict[str, dict[str, Any]]]:
    """
    Causal manager-visibility replay (H1 + H3):
    For each (warehouseKey, localDate, shift) and registered review timestamp `reviewAt`
    in warehouse-local time:
      1. Builds the complete run timeline BEFORE label filtering — including FINALIZED,
         CENSORED, COMPETING_OUTCOME, INVALID, empty COMPLETE RUN_MARKERs, and FAILED runs.
      2. Mirrors GET (`orca_sla_risk_read_latest`):
         - Finds the latest run known by `reviewAt` (`asOf <= reviewAt` and
           `publishedAt <= reviewAt` when present).
         - If that latest run is `FAILED`, slot yields MODEL_UNAVAILABLE (empty, never
           falling back to an older COMPLETE run).
         - Otherwise selects at most ONE shared `COMPLETE` run with `asOf <= reviewAt < asOf + ttl`
           and `publishedAt <= reviewAt` — even if that run only contains COMPETING_OUTCOME,
           CENSORED, or empty rows (never resurrecting an earlier snapshot).
      3. Drops parcels whose deadline, handover, or cancellation already occurred at or
         before `reviewAt`, and attaches finalized labels for evaluation while reporting
         visible CENSORED/COMPETING counts transparently.
      4. Preserves empty registered slots and shifts within the test window.
    """
    ttl = timedelta(seconds=max(1, int(ttl_seconds)))
    if not test_rows:
        return {}

    # Group ALL rows (before label filtering!) into atomic runs by (warehouseKey, runKey or asOfDt).
    raw_wh_runs: dict[str, dict[tuple[datetime, str], list[dict[str, Any]]]] = {}
    for r in test_rows:
        wh = r["warehouseKey"]
        rk = str(r.get("runKey") or r["asOfDt"].isoformat())
        raw_wh_runs.setdefault(wh, {}).setdefault((r["asOfDt"], rk), []).append(r)

    runs_by_wh: dict[str, list[dict[str, Any]]] = {}
    for wh, grouped in raw_wh_runs.items():
        wh_list: list[dict[str, Any]] = []
        for (as_of_dt, rk), batch_rows in sorted(grouped.items(), key=lambda kv: (kv[0][0], kv[0][1])):
            pub_times = [
                row["publishedAtDt"] for row in batch_rows if row.get("publishedAtDt") is not None
            ]
            batch_pub = max(pub_times) if pub_times else None
            is_failed = any((row.get("runState") or "COMPLETE").upper() == "FAILED" for row in batch_rows)
            run_state = "FAILED" if is_failed else "COMPLETE"
            # High #2: Exclude capture-time business-ineligible rows (PARENT_BLOCKED, UNSUPPORTED_STATUS,
            # MISSING_CALENDAR, ACTIVE_OVER_30D) BEFORE building the shared EDF/model cohort, while
            # retaining all eligible OBSERVATION and scorer-excluded (INSUFFICIENT_DATA / OUT_OF_SCOPE)
            # rows and keeping empty COMPLETE runs intact as run markers.
            unique_by_parcel: dict[str, dict[str, Any]] = {}
            if run_state == "COMPLETE":
                for row in batch_rows:
                    if row.get("recordType", "OBSERVATION") == "RUN_MARKER":
                        continue
                    if is_business_ineligible(row):
                        continue
                    pk = row.get("parcelKey") or ""
                    if pk:
                        unique_by_parcel[pk] = row
            wh_list.append(
                {
                    "runKey": rk,
                    "runState": run_state,
                    "asOfDt": as_of_dt,
                    "publishedAtDt": batch_pub,
                    "rows": list(unique_by_parcel.values()),
                }
            )
        wh_list.sort(
            key=lambda item: (
                item["asOfDt"],
                item["publishedAtDt"] or item["asOfDt"],
                item["runKey"],
            )
        )
        runs_by_wh[wh] = wh_list

    result: dict[str, dict[str, dict[str, Any]]] = {}
    for wh, wh_runs in sorted(runs_by_wh.items()):
        if not wh_runs:
            continue
        min_as_of = wh_runs[0]["asOfDt"]
        max_valid_until = wh_runs[-1]["asOfDt"] + ttl
        start_local_date = min_as_of.astimezone(tz).date()
        end_local_date = (max_valid_until - timedelta(microseconds=1)).astimezone(tz).date()

        days = (end_local_date - start_local_date).days + 1
        candidate_slots_by_shift: dict[str, dict[str, dict[str, Any]]] = {}
        active_shifts: set[str] = set()

        for offset in range(max(1, days)):
            d = start_local_date + timedelta(days=offset)
            for slot_k, review_local in _registered_local_review_times_for_date(
                d,
                tz,
                review_slot_minutes=review_slot_minutes,
                review_hours=review_hours,
            ):
                review_utc = review_local.astimezone(timezone.utc)
                sk, _ = shift_key(review_utc, wh, tz, pm_start_hour=pm_start_hour)

                known_runs = [
                    run
                    for run in wh_runs
                    if run["asOfDt"] <= review_utc
                    and (run["publishedAtDt"] is None or run["publishedAtDt"] <= review_utc)
                ]
                latest_known = known_runs[-1] if known_runs else None
                blocked_by_failed = False
                chosen_run: dict[str, Any] | None = None

                if latest_known is not None:
                    if latest_known["runState"] == "FAILED":
                        # Mirrors GET: newer FAILED run blocks serving older COMPLETE runs even within TTL.
                        blocked_by_failed = True
                    else:
                        for run in reversed(known_runs):
                            if run["runState"] != "COMPLETE":
                                continue
                            if review_utc < run["asOfDt"] + ttl:
                                chosen_run = run
                            break

                visible_rows = (
                    [row for row in chosen_run["rows"] if _row_visible_at_review(row, review_utc)]
                    if chosen_run is not None
                    else []
                )
                visible_finalized = sum(
                    1
                    for row in visible_rows
                    if row["labelStatus"] == "FINALIZED" and row["label"] in (0, 1)
                )
                visible_censored = sum(1 for row in visible_rows if row["labelStatus"] == "CENSORED")
                visible_competing = sum(
                    1 for row in visible_rows if row["labelStatus"] == "COMPETING_OUTCOME"
                )
                visible_invalid = sum(1 for row in visible_rows if row["labelStatus"] == "INVALID")
                visible_excluded = sum(
                    1
                    for row in visible_rows
                    if row.get("recordType", "OBSERVATION") == "EXCLUDED_OBSERVATION"
                    or bool(row.get("exclusionCode"))
                )

                if chosen_run is not None or blocked_by_failed or (min_as_of <= review_utc < max_valid_until):
                    active_shifts.add(sk)
                # High #2: Keep ALL observable pre-review rows (including COMPETING_OUTCOME, CENSORED,
                # EXCLUDED_OBSERVATION) in slot["rows"] so budget K is ranked & consumed strictly from
                # information observable at reviewAt, BEFORE attaching future outcomes.
                candidate_slots_by_shift.setdefault(sk, {})[slot_k] = {
                    "reviewAt": review_utc,
                    "asOf": chosen_run["asOfDt"] if chosen_run is not None else None,
                    "runKey": chosen_run["runKey"] if chosen_run is not None else None,
                    "blockedByFailedRun": blocked_by_failed,
                    "rows": visible_rows,
                    "visibleFinalizedCount": visible_finalized,
                    "visibleCensoredCount": visible_censored,
                    "visibleCompetingCount": visible_competing,
                    "visibleInvalidCount": visible_invalid,
                    "visibleExcludedCount": visible_excluded,
                }

        for run in wh_runs:
            sk_as_of, _ = shift_key(run["asOfDt"], wh, tz, pm_start_hour=pm_start_hour)
            if sk_as_of in candidate_slots_by_shift:
                active_shifts.add(sk_as_of)

        for sk in sorted(active_shifts):
            slots = candidate_slots_by_shift.get(sk, {})
            if slots:
                result[sk] = dict(sorted(slots.items()))

    return result


def evaluate_shift_budget(
    test_rows: list[dict[str, Any]],
    strategy: str,
    artifact: dict[str, Any] | None,
    tz: tzinfo,
    budget_k: int = 10,
    review_slot_minutes: int = 60,
    review_hours: list[int] | None = None,
    pm_start_hour: int = 14,
    ttl_seconds: int = DEFAULT_TTL_SECONDS,
    precomputed_shifts: dict[str, dict[str, dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """
    Replay registered review slots chronologically per (warehouse, local date, shift).
    Allocates K distinct parcel slots across registered review slots with rollover,
    computes lead time strictly from `reviewAt` (deadlineDt - reviewAt), and retains
    every shift key (0.0 precision on zero-selection shifts) for paired bootstrap.
    """
    by_shift = (
        precomputed_shifts
        if precomputed_shifts is not None
        else build_shift_slots(
            test_rows,
            tz,
            review_slot_minutes=review_slot_minutes,
            review_hours=review_hours,
            pm_start_hour=pm_start_hour,
            ttl_seconds=ttl_seconds,
        )
    )

    selected_labels: list[int] = []
    lead_times: list[float] = []
    all_breaches: set[str] = {
        r["parcelKey"]
        for r in test_rows
        if r.get("recordType", "OBSERVATION") != "RUN_MARKER"
        and not is_business_ineligible(r)
        and r["labelStatus"] == "FINALIZED"
        and r["label"] == 1
    }
    caught_breaches: set[str] = set()
    shift_precision_by_key: dict[str, float] = {}
    zero_selection_shifts = 0
    selected_finalized_count = 0
    selected_competing_count = 0
    selected_censored_count = 0
    selected_other_non_finalized_count = 0

    for sk in sorted(by_shift.keys()):
        slots = by_shift[sk]
        sorted_slots = sorted(slots.items())
        n_slots = max(1, len(sorted_slots))
        seen_in_shift: set[str] = set()
        used = 0
        shift_tp = 0
        shift_selected = 0

        for idx, (_, slot_entry) in enumerate(sorted_slots):
            review_at_utc: datetime = slot_entry["reviewAt"]
            slot_rows: list[dict[str, Any]] = slot_entry["rows"]
            target_cum = math.ceil((idx + 1) * budget_k / n_slots)
            allowance = max(0, target_cum - used)
            if allowance == 0:
                continue
            candidates: list[tuple[int, float, float, str, dict[str, Any]]] = []
            for r in slot_rows:
                if r["parcelKey"] in seen_in_shift:
                    continue
                deadline_dt = r.get("deadlineDt")
                if deadline_dt is None or deadline_dt <= review_at_utc:
                    continue
                rem_at_review = (deadline_dt - review_at_utc).total_seconds() / 60.0
                if strategy == "EDF":
                    candidates.append((1, -rem_at_review, rem_at_review, r["parcelKey"], r))
                elif strategy == "EMPIRICAL_DURATION" and artifact:
                    scored = score_empirical(artifact, r)
                    if scored and scored[0] in ("HIGH", "MEDIUM"):
                        t_ord = 2 if scored[0] == "HIGH" else 1
                        candidates.append((t_ord, scored[1], rem_at_review, r["parcelKey"], r))
                elif strategy == "CALIBRATED_LOGISTIC" and artifact:
                    scored = score_logistic(artifact, r)
                    if scored and scored[0] in ("HIGH", "MEDIUM"):
                        t_ord = 2 if scored[0] == "HIGH" else 1
                        candidates.append((t_ord, scored[1], rem_at_review, r["parcelKey"], r))

            candidates.sort(key=lambda c: (-c[0], -c[1], c[2], c[3]))
            for _, _, _, pk, r in candidates[:allowance]:
                seen_in_shift.add(pk)
                used += 1
                shift_selected += 1
                # High #2: Attach outcome strictly AFTER budget selection.
                # A parcel that cancels (COMPETING_OUTCOME) or remains CENSORED after reviewAt
                # still consumed an intervention slot and counts as 0 true breach caught.
                status = r.get("labelStatus")
                raw_label = r.get("label")
                if status == "FINALIZED" and raw_label in (0, 1):
                    selected_finalized_count += 1
                    lbl = int(raw_label)
                elif status == "COMPETING_OUTCOME":
                    selected_competing_count += 1
                    lbl = 0
                elif status == "CENSORED":
                    selected_censored_count += 1
                    lbl = 0
                else:
                    selected_other_non_finalized_count += 1
                    lbl = 0
                selected_labels.append(lbl)
                if lbl == 1:
                    shift_tp += 1
                    caught_breaches.add(pk)
                    lead_min = (r["deadlineDt"] - review_at_utc).total_seconds() / 60.0
                    lead_times.append(max(0.0, float(lead_min)))

        if shift_selected == 0:
            zero_selection_shifts += 1
            shift_precision_by_key[sk] = 0.0
        else:
            shift_precision_by_key[sk] = shift_tp / shift_selected

    precision = float(np.mean(selected_labels)) if selected_labels else 0.0
    shift_mean_precision = (
        float(np.mean(list(shift_precision_by_key.values())))
        if shift_precision_by_key
        else 0.0
    )
    recall = len(caught_breaches) / len(all_breaches) if all_breaches else 0.0
    return {
        "evaluatedShiftCount": len(shift_precision_by_key),
        "zeroSelectionShifts": zero_selection_shifts,
        "selectedCount": len(selected_labels),
        "selectedFinalizedCount": selected_finalized_count,
        "selectedCompetingCount": selected_competing_count,
        "selectedCensoredCount": selected_censored_count,
        "selectedOtherNonFinalizedCount": selected_other_non_finalized_count,
        "precisionAtK": precision,
        "shiftMeanPrecisionAtK": shift_mean_precision,
        "recallAtK": recall,
        "medianLeadTimeMinutes": float(np.median(lead_times)) if lead_times else 0.0,
        "p25LeadTimeMinutes": float(np.quantile(lead_times, 0.25)) if lead_times else 0.0,
        "shiftPrecisionByKey": shift_precision_by_key,
    }


def bootstrap_diff_ci(
    a_by_shift: dict[str, float],
    b_by_shift: dict[str, float],
    shift_keys: list[str] | None = None,
    seed: int = 42,
    n_boot: int = 1000,
) -> tuple[float, float]:
    """Paired bootstrap 95% CI strictly matched by (warehouse, local date, shift) key."""
    keys = sorted(shift_keys) if shift_keys is not None else sorted(set(a_by_shift) | set(b_by_shift))
    if not keys:
        return 0.0, 0.0
    arr_a = np.array([float(a_by_shift.get(k, 0.0)) for k in keys], dtype=float)
    arr_b = np.array([float(b_by_shift.get(k, 0.0)) for k in keys], dtype=float)
    diffs_base = arr_a - arr_b
    n = len(keys)
    rng = np.random.default_rng(seed)
    boot_means = [float(np.mean(diffs_base[rng.integers(0, n, size=n)])) for _ in range(n_boot)]
    return float(np.quantile(boot_means, 0.025)), float(np.quantile(boot_means, 0.975))


def evaluate_holdout_bins(
    finalized_test: list[dict[str, Any]],
    logistic_art: dict[str, Any],
    min_bin_parcels: int = 30,
    max_bin_error: float = 0.10,
) -> list[dict[str, Any]]:
    """
    Independently verifies every registered probability bin on the holdout test split
    using equal-weight per-distinct-parcel calibration (1 unit per distinct parcel in the bin)
    so repeated ticks of a single late parcel can never overwhelm distinct on-time parcels.
    """
    scored_pairs: list[tuple[dict[str, Any], float]] = []
    for r in finalized_test:
        res = score_logistic(logistic_art, r)
        if res is not None:
            scored_pairs.append((r, res[1]))

    bins_spec = logistic_art.get("calibratedBins") or [
        {"minProbability": lo, "maxProbability": hi}
        for lo, hi in [(0.0, 0.2), (0.2, 0.4), (0.4, 0.6), (0.6, 0.8), (0.8, 1.0)]
    ]
    out: list[dict[str, Any]] = []
    for idx, spec in enumerate(bins_spec):
        lo = float(spec["minProbability"])
        hi = float(spec["maxProbability"])
        is_last = idx == len(bins_spec) - 1
        matched = [
            (r, p)
            for r, p in scored_pairs
            if p >= lo and (p <= hi if is_last else p < hi)
        ]
        # Aggregate equally per distinct parcel (1 unit = 1 distinct parcel in this bin).
        by_parcel: dict[str, tuple[int, list[float]]] = {}
        for r, p in matched:
            pk = r["parcelKey"]
            lbl = int(r["label"])
            if pk not in by_parcel:
                by_parcel[pk] = (lbl, [p])
            else:
                by_parcel[pk][1].append(p)
        distinct = len(by_parcel)
        if distinct > 0:
            parcel_labels = [lbl for lbl, _ in by_parcel.values()]
            parcel_mean_probs = [float(np.mean(probs)) for _, probs in by_parcel.values()]
            emp_rate = float(np.mean(parcel_labels))
            mean_pred = float(np.mean(parcel_mean_probs))
        else:
            emp_rate = 0.0
            mean_pred = (lo + hi) / 2.0
        abs_err = abs(emp_rate - mean_pred)
        passed = distinct >= min_bin_parcels and abs_err <= max_bin_error
        out.append(
            {
                "minProbability": lo,
                "maxProbability": hi,
                "distinctParcels": distinct,
                "tickCount": len(matched),
                "calibrationUnit": "DISTINCT_PARCEL_EQUAL_WEIGHT",
                "empiricalRate": emp_rate,
                "meanPredicted": mean_pred,
                "absError": abs_err,
                "verifiedOnHoldout": passed,
                "calibrated": passed,
            }
        )
    return out


def build_release_decision(
    *,
    warehouse_id: str,
    warehouse_time_zone: str,
    source: str,
    model_version: str,
    artifact_digest: str,
    dataset_digest: str,
    evaluation_report_sha256: str,
    gate_passed: bool,
    approved_probability_bins: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        "schemaVersion": "1.0",
        "warehouseId": warehouse_id,
        "warehouseTimeZone": warehouse_time_zone,
        "source": source,
        "modelVersion": model_version,
        "artifactDigest": artifact_digest,
        "datasetDigest": dataset_digest,
        "evaluationReportSha256": evaluation_report_sha256,
        "evaluatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "gatePassed": bool(gate_passed),
        "approvedProbabilityBins": [
            {
                "minProbability": b["minProbability"],
                "maxProbability": b["maxProbability"],
                "distinctParcels": b["distinctParcels"],
                "empiricalRate": b["empiricalRate"],
                "meanPredicted": b["meanPredicted"],
                "verifiedOnHoldout": bool(b["verifiedOnHoldout"]),
                "calibrated": bool(gate_passed and b["verifiedOnHoldout"]),
            }
            for b in approved_probability_bins
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=pathlib.Path)
    parser.add_argument("--manifest", required=False, type=pathlib.Path)
    parser.add_argument("--train-manifest", required=False, type=pathlib.Path)
    parser.add_argument("--holdout-full-input", action="store_true")
    parser.add_argument("--warehouse-id", required=True)
    parser.add_argument("--warehouse-time-zone", default="")
    parser.add_argument("--empirical", required=True, type=pathlib.Path)
    parser.add_argument("--logistic", required=False, type=pathlib.Path)
    parser.add_argument("--budget-k", type=int, default=10)
    parser.add_argument("--review-slot-minutes", type=int, default=60)
    parser.add_argument("--review-hours", default="")
    parser.add_argument("--ttl-seconds", type=int, default=DEFAULT_TTL_SECONDS)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--report-out", required=False, type=pathlib.Path)
    parser.add_argument("--release-decision-out", required=False, type=pathlib.Path)
    parser.add_argument("--approved-artifact-out", required=False, type=pathlib.Path)
    args = parser.parse_args()

    dataset_digest = hashlib.sha256(args.input.read_bytes()).hexdigest()
    rows = load_rows(args.input, args.warehouse_id)

    csv_warehouse_keys = {r["warehouseKey"] for r in rows if r.get("warehouseKey")}
    csv_time_zones = {r["warehouseTimeZone"] for r in rows if r.get("warehouseTimeZone")}

    if args.release_decision_out and not args.manifest:
        raise ValueError(
            "--manifest is required when generating --release-decision-out so warehouse lineage "
            "and datasetDigest are verified (H2)."
        )
    if args.release_decision_out and not args.train_manifest:
        raise ValueError(
            "--train-manifest is required when generating --release-decision-out so holdout "
            "disjointness from fit/calibration splits is verified (High #1)."
        )
    if args.holdout_full_input and not args.train_manifest:
        raise ValueError(
            "--train-manifest is required when using --holdout-full-input (High #1)."
        )
    verified_lineage: dict[str, str] | None = None
    if args.manifest:
        manifest_data = json.loads(args.manifest.read_bytes().decode("utf-8"))
        verified_lineage = verify_export_manifest(
            manifest_data,
            warehouse_id=args.warehouse_id,
            csv_warehouse_keys=csv_warehouse_keys,
            csv_time_zones=csv_time_zones,
            dataset_digest=dataset_digest,
            cli_time_zone=args.warehouse_time_zone,
            require_dataset_digest=bool(args.release_decision_out),
        )

    if args.holdout_full_input:
        test_rows = rows
    else:
        _, _, _, test_rows = temporal_split(rows)

    csv_tz = next(iter(csv_time_zones), None)
    tz_name = (
        verified_lineage["warehouseTimeZone"]
        if verified_lineage is not None
        else (args.warehouse_time_zone.strip() or csv_tz or "")
    )
    tz = resolve_timezone(tz_name)

    review_hours = (
        [int(h.strip()) for h in args.review_hours.split(",") if h.strip()]
        if args.review_hours.strip()
        else None
    )

    empirical_bytes = args.empirical.read_bytes()
    empirical_digest = hashlib.sha256(empirical_bytes).hexdigest()
    empirical_art = json.loads(empirical_bytes.decode("utf-8"))
    logistic_bytes = args.logistic.read_bytes() if args.logistic else None
    logistic_digest = hashlib.sha256(logistic_bytes).hexdigest() if logistic_bytes else None
    logistic_art = json.loads(logistic_bytes.decode("utf-8")) if logistic_bytes else None

    verified_train_lineage: dict[str, Any] | None = None
    if args.train_manifest:
        train_manifest_data = json.loads(args.train_manifest.read_bytes().decode("utf-8"))
        verified_train_lineage = verify_holdout_disjoint_from_training(
            train_manifest_data,
            warehouse_id=args.warehouse_id,
            holdout_rows=test_rows,
            empirical_digest=empirical_digest,
            logistic_digest=logistic_digest,
            csv_warehouse_keys=csv_warehouse_keys,
        )

    # High #2: Drop business-ineligible rows (PARENT_BLOCKED, UNSUPPORTED_STATUS, MISSING_CALENDAR,
    # ACTIVE_OVER_30D) BEFORE forming the shared evaluation cohort, while keeping scorer-only
    # excluded eligible rows (INSUFFICIENT_DATA, OUT_OF_SCOPE) so EDF comparison and model coverage
    # share the exact same operational population denominator.
    business_ineligible_count = sum(
        1
        for r in test_rows
        if r.get("recordType", "OBSERVATION") in ("OBSERVATION", "EXCLUDED_OBSERVATION")
        and is_business_ineligible(r)
    )
    obs_test_rows = [
        r
        for r in test_rows
        if r.get("recordType", "OBSERVATION") in ("OBSERVATION", "EXCLUDED_OBSERVATION")
        and not is_business_ineligible(r)
    ]
    finalized_test = [
        r for r in obs_test_rows if r["labelStatus"] == "FINALIZED" and r["label"] in (0, 1)
    ]
    pos_parcels = len({r["parcelKey"] for r in finalized_test if r["label"] == 1})
    neg_parcels = len({r["parcelKey"] for r in finalized_test if r["label"] == 0})

    shared_shifts = build_shift_slots(
        test_rows,
        tz,
        review_slot_minutes=args.review_slot_minutes,
        review_hours=review_hours,
        ttl_seconds=args.ttl_seconds,
    )
    all_shift_keys = sorted(shared_shifts.keys())
    failed_blocked_slots = sum(
        1
        for slots in shared_shifts.values()
        for entry in slots.values()
        if entry.get("blockedByFailedRun")
    )
    visible_censored_in_slots = sum(
        int(entry.get("visibleCensoredCount", 0))
        for slots in shared_shifts.values()
        for entry in slots.values()
    )
    visible_competing_in_slots = sum(
        int(entry.get("visibleCompetingCount", 0))
        for slots in shared_shifts.values()
        for entry in slots.values()
    )
    visible_excluded_in_slots = sum(
        int(entry.get("visibleExcludedCount", 0))
        for slots in shared_shifts.values()
        for entry in slots.values()
    )

    edf_res = evaluate_shift_budget(
        test_rows,
        "EDF",
        None,
        tz,
        budget_k=args.budget_k,
        review_slot_minutes=args.review_slot_minutes,
        review_hours=review_hours,
        ttl_seconds=args.ttl_seconds,
        precomputed_shifts=shared_shifts,
    )
    emp_res = evaluate_shift_budget(
        test_rows,
        "EMPIRICAL_DURATION",
        empirical_art,
        tz,
        budget_k=args.budget_k,
        review_slot_minutes=args.review_slot_minutes,
        review_hours=review_hours,
        ttl_seconds=args.ttl_seconds,
        precomputed_shifts=shared_shifts,
    )

    emp_scored_rows = [(r, score_empirical(empirical_art, r)) for r in finalized_test]
    emp_scored_count = sum(1 for _, s in emp_scored_rows if s is not None)
    emp_valid = [(r["label"], s[1]) for r, s in emp_scored_rows if s is not None]
    emp_pr_auc = (
        average_precision(
            np.array([v[0] for v in emp_valid], dtype=int),
            np.array([v[1] for v in emp_valid], dtype=float),
        )
        if emp_valid and len({v[0] for v in emp_valid}) > 1
        else 0.0
    )

    emp_ci = bootstrap_diff_ci(
        emp_res["shiftPrecisionByKey"],
        edf_res["shiftPrecisionByKey"],
        all_shift_keys,
        args.seed,
    )
    emp_gate_pass = (
        pos_parcels >= 100
        and neg_parcels >= 100
        and emp_ci[0] > 0.0
        and emp_res["medianLeadTimeMinutes"] >= 15.0
    )

    report: dict[str, Any] = {
        "warehouseId": args.warehouse_id,
        "warehouseKey": next(iter(csv_warehouse_keys), None),
        "warehouseTimeZone": tz_name,
        "datasetDigest": dataset_digest,
        "manifestVerified": verified_lineage is not None,
        "trainManifestVerified": verified_train_lineage is not None,
        "trainingLineageCheck": verified_train_lineage,
        "calibrationUnit": "DISTINCT_PARCEL_EQUAL_WEIGHT",
        "budgetK": args.budget_k,
        "reviewSlotMinutes": args.review_slot_minutes,
        "reviewHours": review_hours,
        "ttlSeconds": args.ttl_seconds,
        "counts": {
            "testObservations": len(obs_test_rows),
            "businessIneligibleExcludedObservations": business_ineligible_count,
            "excludedObservations": sum(
                1
                for r in obs_test_rows
                if r.get("recordType", "OBSERVATION") == "EXCLUDED_OBSERVATION"
                or bool(r.get("exclusionCode"))
            ),
            "evaluatedShifts": len(all_shift_keys),
            "failedRunBlockedSlots": failed_blocked_slots,
            "visibleCensoredInSelectedSlots": visible_censored_in_slots,
            "visibleCompetingInSelectedSlots": visible_competing_in_slots,
            "visibleExcludedInSelectedSlots": visible_excluded_in_slots,
            "finalizedPositiveParcels": pos_parcels,
            "finalizedNegativeParcels": neg_parcels,
            "censored": sum(1 for r in obs_test_rows if r["labelStatus"] == "CENSORED"),
            "competingOutcome": sum(1 for r in obs_test_rows if r["labelStatus"] == "COMPETING_OUTCOME"),
            "invalid": sum(1 for r in obs_test_rows if r["labelStatus"] == "INVALID"),
        },
        "edf": {k: v for k, v in edf_res.items() if k != "shiftPrecisionByKey"},
        "empirical": {
            **{k: v for k, v in emp_res.items() if k != "shiftPrecisionByKey"},
            "artifactDigest": hashlib.sha256(empirical_bytes).hexdigest(),
            "prAuc": emp_pr_auc,
            "coverage": {
                "scoredObservations": emp_scored_count,
                "unscoredObservations": len(finalized_test) - emp_scored_count,
                "scoredRate": (emp_scored_count / len(finalized_test)) if finalized_test else 0.0,
            },
            "gatePassed": emp_gate_pass,
        },
        "empiricalVsEdfCi95": list(emp_ci),
    }

    holdout_bins: list[dict[str, Any]] = []
    release_source = "EMPIRICAL_DURATION"
    release_model_version = empirical_art["modelVersion"]
    release_artifact_digest = hashlib.sha256(empirical_bytes).hexdigest()
    release_gate_passed = emp_gate_pass

    if logistic_art is not None and logistic_bytes is not None:
        log_res = evaluate_shift_budget(
            test_rows,
            "CALIBRATED_LOGISTIC",
            logistic_art,
            tz,
            budget_k=args.budget_k,
            review_slot_minutes=args.review_slot_minutes,
            review_hours=review_hours,
            ttl_seconds=args.ttl_seconds,
            precomputed_shifts=shared_shifts,
        )
        scored_rows = [(r, score_logistic(logistic_art, r)) for r in finalized_test]
        log_scored_count = sum(1 for _, s in scored_rows if s is not None)
        valid = [(r["label"], s[1]) for r, s in scored_rows if s is not None]
        if valid:
            y_true = np.array([v[0] for v in valid], dtype=int)
            y_prob = np.array([v[1] for v in valid], dtype=float)
            prev = float(np.mean(y_true))
            brier = brier_score(y_true, y_prob)
            brier_prev = prev * (1.0 - prev)
            pr_auc = average_precision(y_true, y_prob) if len(set(y_true.tolist())) > 1 else 0.0
        else:
            brier = brier_prev = pr_auc = 0.0

        # Apples-to-apples PR-AUC on the common subset scored by BOTH empirical baseline and logistic.
        common_pairs = [
            (r["label"], emp_s[1], log_s[1])
            for (r, emp_s), (_, log_s) in zip(emp_scored_rows, scored_rows)
            if emp_s is not None and log_s is not None
        ]
        if common_pairs and len({c[0] for c in common_pairs}) > 1:
            common_y = np.array([c[0] for c in common_pairs], dtype=int)
            common_emp_pr_auc = average_precision(
                common_y, np.array([c[1] for c in common_pairs], dtype=float)
            )
            common_log_pr_auc = average_precision(
                common_y, np.array([c[2] for c in common_pairs], dtype=float)
            )
        else:
            common_emp_pr_auc = 0.0
            common_log_pr_auc = 0.0

        log_ci = bootstrap_diff_ci(
            log_res["shiftPrecisionByKey"],
            edf_res["shiftPrecisionByKey"],
            all_shift_keys,
            args.seed,
        )
        log_vs_emp_ci = bootstrap_diff_ci(
            log_res["shiftPrecisionByKey"],
            emp_res["shiftPrecisionByKey"],
            all_shift_keys,
            args.seed,
        )
        holdout_bins = evaluate_holdout_bins(finalized_test, logistic_art)
        any_bin_calibrated = any(b["verifiedOnHoldout"] for b in holdout_bins)
        beats_baseline_ranking = (
            log_res["shiftMeanPrecisionAtK"] >= emp_res["shiftMeanPrecisionAtK"]
            and log_res["recallAtK"] >= emp_res["recallAtK"]
            and (
                log_vs_emp_ci[0] > 0.0
                or common_log_pr_auc > common_emp_pr_auc
                or log_res["recallAtK"] > emp_res["recallAtK"]
            )
        )
        gate_pass = (
            pos_parcels >= 100
            and neg_parcels >= 100
            and log_ci[0] > 0.0
            and beats_baseline_ranking
            and log_res["medianLeadTimeMinutes"] >= 15.0
            and brier < brier_prev
            and any_bin_calibrated
        )

        target_artifact_bytes = logistic_bytes
        if args.approved_artifact_out:
            approved_art = dict(logistic_art)
            approved_art["calibratedBins"] = [
                {
                    "minProbability": b["minProbability"],
                    "maxProbability": b["maxProbability"],
                    "distinctParcels": b["distinctParcels"],
                    "empiricalRate": b["empiricalRate"],
                    "meanPredicted": b["meanPredicted"],
                    "verifiedOnHoldout": bool(b["verifiedOnHoldout"]),
                    "calibrated": bool(gate_pass and b["verifiedOnHoldout"]),
                }
                for b in holdout_bins
            ]
            target_artifact_bytes = json.dumps(approved_art, indent=2, sort_keys=True).encode("utf-8")
            args.approved_artifact_out.parent.mkdir(parents=True, exist_ok=True)
            args.approved_artifact_out.write_bytes(target_artifact_bytes)

        release_source = "CALIBRATED_LOGISTIC"
        release_model_version = logistic_art["modelVersion"]
        release_artifact_digest = hashlib.sha256(target_artifact_bytes).hexdigest()
        release_gate_passed = gate_pass

        report["logistic"] = {
            **{k: v for k, v in log_res.items() if k != "shiftPrecisionByKey"},
            "artifactDigest": release_artifact_digest,
            "prAuc": pr_auc,
            "brier": brier,
            "brierPrevalence": brier_prev,
            "coverage": {
                "scoredObservations": log_scored_count,
                "unscoredObservations": len(finalized_test) - log_scored_count,
                "scoredRate": (log_scored_count / len(finalized_test)) if finalized_test else 0.0,
            },
            "commonScoredComparison": {
                "observationCount": len(common_pairs),
                "empiricalPrAuc": common_emp_pr_auc,
                "logisticPrAuc": common_log_pr_auc,
            },
            "logisticVsEdfCi95": list(log_ci),
            "logisticVsEmpiricalCi95": list(log_vs_emp_ci),
            "beatsBaselineRanking": beats_baseline_ranking,
            "holdoutBins": holdout_bins,
            "probabilityDisplayApproved": bool(gate_pass and any_bin_calibrated),
            "gatePassed": gate_pass,
        }

    report_bytes = (json.dumps(report, indent=2, sort_keys=True) + "\n").encode("utf-8")
    report_sha256 = hashlib.sha256(report_bytes).hexdigest()
    if args.report_out:
        args.report_out.parent.mkdir(parents=True, exist_ok=True)
        args.report_out.write_bytes(report_bytes)

    if args.release_decision_out:
        decision = build_release_decision(
            warehouse_id=args.warehouse_id,
            warehouse_time_zone=tz_name,
            source=release_source,
            model_version=release_model_version,
            artifact_digest=release_artifact_digest,
            dataset_digest=dataset_digest,
            evaluation_report_sha256=report_sha256,
            gate_passed=release_gate_passed,
            approved_probability_bins=holdout_bins,
        )
        args.release_decision_out.parent.mkdir(parents=True, exist_ok=True)
        args.release_decision_out.write_text(
            json.dumps(decision, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )

    print(report_bytes.decode("utf-8"))


if __name__ == "__main__":
    main()
