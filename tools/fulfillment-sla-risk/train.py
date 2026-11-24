#!/usr/bin/env python3
"""
UC-166 (Report 3 UC-156) offline training & artifact builder.

Deterministic temporal pipeline (pure NumPy; no scikit-learn runtime dependency required):
1. Reads exported pseudonymized CSV (from orca_sla_risk_export / export.sql).
2. Enforces chronological train -> validation -> calibration -> test split,
   removes parent_group_key rows crossing split boundaries, and verifies
   outcome_available_at <= split cutpoint so future labels never leak into
   training, validation, or calibration.
3. Fits EMPIRICAL_DURATION baseline strictly on FINALIZED rows with non-negative
   physical handover durations (never consuming CENSORED/INVALID/negative rows).
4. Fits L2 binary logistic regression + Platt sigmoid calibration on an isolated
   Platt-fit slice, evaluating provisional bin reliability on a separate
   calibration-check slice and leaving verifiedOnHoldout=False until evaluate.py
   verifies every bin on the independent holdout test set.
5. Writes signed SHA-256 manifest and JSON artifacts.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import pathlib
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

STAGES = [
    "WAITING_PICK",
    "PICKING",
    "WAITING_PACK",
    "WAITING_LABEL",
    "WAITING_HANDOVER",
]
ORDER_KINDS = ["SALES", "WITHDRAWAL"]
# Business-ineligible capture exclusions (outside forecast & EDF operational scope).
# Scorer-only exclusions on eligible parcels (INSUFFICIENT_DATA, OUT_OF_SCOPE) stay in the
# shared evaluation cohort so EDF comparison and model coverage/recall remain honest (High #2).
BUSINESS_INELIGIBLE_EXCLUSION_CODES = frozenset(
    {
        "PARENT_BLOCKED",
        "UNSUPPORTED_STATUS",
        "MISSING_CALENDAR",
        "ACTIVE_OVER_30D",
    }
)
NUMERIC_FEATURES = [
    "timeRemainingMinutes",
    "parcelAgeMinutes",
    "stageAgeMinutes",
    "distinctSkuCount",
    "totalItemQty",
    "totalAllocatedQty",
    "totalPickedQty",
    "remainingPickQty",
    "stageOtherParcelsCount",
    "warehouseTotalActiveCount",
    "warehouseBlockedCount",
    "handoversLast60mCount",
]
BINARY_FEATURES = [
    "hasOpenPickShort",
    "hasReservationIssue",
    "isLabelVerifying",
    "isDispatchFailed",
    "isSplitParcel",
    "missing_stageAgeMinutes",
    "missing_labelMilestoneExact",
    "missing_lotProgress",
    "missing_handoverThroughputWindow",
]

FEATURE_ORDER = (
    NUMERIC_FEATURES
    + BINARY_FEATURES
    + [f"stage_{s}" for s in STAGES]
    + [f"kind_{k}" for k in ORDER_KINDS]
    + [f"stage_{s}__x__timeRemainingMinutes" for s in STAGES]
    + [f"stage_{s}__x__stageOtherParcelsCount" for s in STAGES]
)


def feature_to_group(name: str) -> str | None:
    if name == "timeRemainingMinutes" or name.endswith("__x__timeRemainingMinutes"):
        return "TIME_TO_CUTOFF"
    if name in ("stageAgeMinutes", "missing_stageAgeMinutes"):
        return "STAGE_AGE"
    if name == "stageOtherParcelsCount" or name.endswith("__x__stageOtherParcelsCount"):
        return "STAGE_LOAD"
    if name in (
        "distinctSkuCount",
        "totalItemQty",
        "totalAllocatedQty",
        "totalPickedQty",
        "remainingPickQty",
        "missing_lotProgress",
    ):
        return "WORKLOAD_SIZE"
    if name in (
        "warehouseTotalActiveCount",
        "warehouseBlockedCount",
        "handoversLast60mCount",
        "missing_handoverThroughputWindow",
    ):
        return "WAREHOUSE_CONGESTION"
    if name == "hasOpenPickShort":
        return "PICK_SHORT"
    if name == "hasReservationIssue":
        return "RESERVATION"
    if name in ("isLabelVerifying", "missing_labelMilestoneExact"):
        return "LABEL_VERIFY"
    if name == "isDispatchFailed":
        return "DISPATCH_FAIL"
    return None


def parse_iso(ts: str) -> datetime:
    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def stable_sigmoid_vec(z: np.ndarray) -> np.ndarray:
    z_clip = np.clip(z, -500.0, 500.0)
    return np.where(
        z_clip >= 0.0,
        1.0 / (1.0 + np.exp(-z_clip)),
        np.exp(z_clip) / (1.0 + np.exp(z_clip)),
    )


def fit_l2_logistic(
    x: np.ndarray,
    y: np.ndarray,
    l2_reg: float = 1.0,
    max_iter: int = 100,
    tol: float = 1e-10,
) -> tuple[np.ndarray, float]:
    """Deterministic L2-regularized binary logistic regression via damped Newton-IRLS (unpenalized intercept)."""
    n_samples, n_features = x.shape
    if n_samples == 0:
        raise ValueError("Cannot fit logistic regression on empty dataset")
    y_arr = np.asarray(y, dtype=float)
    uniq = set(y_arr.tolist())
    if len(uniq) < 2:
        raise ValueError("Logistic regression requires both positive and negative classes")

    # Augment with intercept column at index 0 (unpenalized)
    x_aug = np.hstack([np.ones((n_samples, 1), dtype=float), np.asarray(x, dtype=float)])
    theta = np.zeros(n_features + 1, dtype=float)
    pen = np.diag([0.0] + [float(l2_reg)] * n_features)

    def objective(th: np.ndarray) -> float:
        z = x_aug @ th
        # log(1 + exp(z)) - y * z (numerically stable)
        loss = np.sum(np.logaddexp(0.0, z) - y_arr * z)
        reg = 0.5 * float(l2_reg) * float(np.dot(th[1:], th[1:]))
        return float(loss + reg)

    cur_obj = objective(theta)
    for _ in range(max_iter):
        z = x_aug @ theta
        p = stable_sigmoid_vec(z)
        w = np.maximum(p * (1.0 - p), 1e-12)
        grad = x_aug.T @ (p - y_arr)
        grad[1:] += float(l2_reg) * theta[1:]
        if float(np.max(np.abs(grad))) < tol:
            break
        hess = (x_aug.T * w) @ x_aug + pen + np.eye(n_features + 1) * 1e-10
        try:
            step = np.linalg.solve(hess, grad)
        except np.linalg.LinAlgError:
            step = np.linalg.lstsq(hess, grad, rcond=None)[0]

        alpha = 1.0
        accepted = False
        while alpha >= 1e-8:
            cand = theta - alpha * step
            cand_obj = objective(cand)
            if math.isfinite(cand_obj) and cand_obj <= cur_obj + 1e-12:
                theta = cand
                cur_obj = cand_obj
                accepted = True
                break
            alpha *= 0.5
        if not accepted or float(np.linalg.norm(alpha * step)) < tol:
            break

    return theta[1:], float(theta[0])


def load_rows(
    csv_path: pathlib.Path,
    warehouse_uuid: str,
    default_lag_hours: int = 24,
    *,
    allow_multi_warehouse: bool = False,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen_warehouse_keys: set[str] = set()
    seen_time_zones: set[str] = set()
    with csv_path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            wh_key = (row.get("warehouse_key") or "").strip()
            if wh_key:
                seen_warehouse_keys.add(wh_key)
            wh_tz = (row.get("warehouse_time_zone") or "").strip()
            if wh_tz:
                seen_time_zones.add(wh_tz)

            record_type = (row.get("record_type") or "OBSERVATION").strip().upper() or "OBSERVATION"
            run_state = (row.get("run_state") or "COMPLETE").strip().upper() or "COMPLETE"
            run_key = (row.get("run_key") or "").strip() or None
            as_of_dt = parse_iso(row["as_of"])
            published_str = (row.get("published_at") or row.get("completed_at") or "").strip() or None
            published_dt = parse_iso(published_str) if published_str else None
            label_status = (row.get("label_status") or "").strip() or (
                "RUN_MARKER" if record_type == "RUN_MARKER" else ""
            )

            # Preserve RUN_MARKER rows (empty valid COMPLETE batches and FAILED runs) in the timeline
            # so causal replay matches GET visibility without resurrecting earlier snapshots (H1).
            if record_type == "RUN_MARKER" or label_status == "RUN_MARKER" or run_state == "FAILED":
                rows.append(
                    {
                        "warehouseKey": wh_key,
                        "warehouseTimeZone": wh_tz or None,
                        "warehouseId": warehouse_uuid,
                        "runKey": run_key,
                        "runState": run_state,
                        "recordType": "RUN_MARKER",
                        "parentGroupKey": "",
                        "parcelKey": "",
                        "asOf": row["as_of"],
                        "asOfDt": as_of_dt,
                        "publishedAt": published_str,
                        "publishedAtDt": published_dt,
                        "deadlineAt": "",
                        "deadlineDt": None,
                        "stage": "",
                        "orderKind": "",
                        "features": {},
                        "missingMask": {},
                        "exclusionCode": "",
                        "labelStatus": "RUN_MARKER",
                        "label": None,
                        "labelReason": row.get("label_reason") or ("RUN_FAILED" if run_state == "FAILED" else "EMPTY_RUN"),
                        "outcomeAvailableAt": None,
                        "outcomeAvailableAtDt": None,
                        "handedOverAt": None,
                        "handedOverAtDt": None,
                        "cancelledAt": None,
                        "cancelledAtDt": None,
                    }
                )
                continue

            exclusion_code = (row.get("exclusion_code") or "").strip()
            features = json.loads(row["features_json"]) if (row.get("features_json") or "").strip() else {}
            mask = json.loads(row["missing_mask_json"]) if (row.get("missing_mask_json") or "").strip() else {}
            deadline_str = row.get("deadline_at") or ""
            deadline_dt = parse_iso(deadline_str) if deadline_str else None
            handed_over_str = row.get("handed_over_at") or None
            handed_over_dt = parse_iso(handed_over_str) if handed_over_str else None
            cancelled_str = row.get("cancelled_at") or None
            cancelled_dt = parse_iso(cancelled_str) if cancelled_str else None

            outcome_avail_str = row.get("outcome_available_at") or None
            outcome_avail_dt: datetime | None = None
            if outcome_avail_str:
                outcome_avail_dt = parse_iso(outcome_avail_str)
            elif label_status in ("FINALIZED", "COMPETING_OUTCOME") and deadline_dt is not None:
                maturity = deadline_dt + timedelta(hours=default_lag_hours)
                outcome_avail_dt = (
                    max(maturity, handed_over_dt)
                    if label_status == "FINALIZED" and handed_over_dt is not None
                    else maturity
                )

            # High #2: Preserve real outcomes, deadlines, and parent/parcel keys on EXCLUDED_OBSERVATION
            # rows so offline replay retains them for EDF comparison and honest model coverage reporting,
            # while fit functions and model scorers exclude them via recordType/exclusionCode.
            effective_record_type = "EXCLUDED_OBSERVATION" if exclusion_code else "OBSERVATION"
            rows.append(
                {
                    "warehouseKey": wh_key,
                    "warehouseTimeZone": wh_tz or None,
                    "warehouseId": warehouse_uuid,
                    "runKey": run_key,
                    "runState": run_state,
                    "recordType": effective_record_type,
                    "parentGroupKey": row.get("parent_group_key") or "",
                    "parcelKey": row.get("parcel_key") or "",
                    "asOf": row["as_of"],
                    "asOfDt": as_of_dt,
                    "publishedAt": published_str,
                    "publishedAtDt": published_dt,
                    "deadlineAt": deadline_str,
                    "deadlineDt": deadline_dt,
                    "stage": row.get("stage") or "",
                    "orderKind": row.get("order_kind") or "",
                    "features": features,
                    "missingMask": mask,
                    "exclusionCode": exclusion_code,
                    "labelStatus": label_status,
                    "label": int(row["label"]) if (row.get("label") or "") != "" else None,
                    "labelReason": row.get("label_reason") or exclusion_code,
                    "outcomeAvailableAt": outcome_avail_str,
                    "outcomeAvailableAtDt": outcome_avail_dt,
                    "handedOverAt": handed_over_str,
                    "handedOverAtDt": handed_over_dt,
                    "cancelledAt": cancelled_str,
                    "cancelledAtDt": cancelled_dt,
                }
            )
    if not allow_multi_warehouse:
        if len(seen_warehouse_keys) > 1:
            raise ValueError(
                f"Export CSV mixes multiple warehouse_key values ({len(seen_warehouse_keys)}); "
                "single-warehouse lineage is required (H2)."
            )
        if len(seen_time_zones) > 1:
            raise ValueError(
                f"Export CSV mixes multiple warehouse_time_zone values ({sorted(seen_time_zones)}); "
                "single-warehouse lineage is required (H2)."
            )
    rows.sort(key=lambda r: (r["asOfDt"], r.get("runKey") or "", r["parcelKey"]))
    return rows


def temporal_split(
    rows: list[dict[str, Any]],
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
]:
    """
    Chronological 50% train / 15% val / 15% calib / 20% test split.
    1. Computes cutpoints over observation rows and drops parentGroupKey crossing any split boundary.
    2. Enforces outcome_available_at <= split cutpoint on train/val/calib so outcomes
       that only materialize after the simulated cutpoint never leak into earlier splits.
    3. Preserves RUN_MARKER and EXCLUDED_OBSERVATION timeline markers in their chronological bucket
       (especially test) so causal replay sees empty runs and FAILED runs accurately (H1).
    """
    obs_rows = [r for r in rows if r.get("recordType", "OBSERVATION") == "OBSERVATION"]
    n = len(obs_rows)
    if n < 40:
        raise ValueError(f"Need at least 40 observations for temporal split, got {n}")
    t1 = obs_rows[int(n * 0.50)]["asOfDt"]
    t2 = obs_rows[int(n * 0.65)]["asOfDt"]
    t3 = obs_rows[int(n * 0.80)]["asOfDt"]
    cutpoints = (t1, t2, t3)

    parent_splits: dict[str, set[int]] = {}
    for r in rows:
        rec_type = r.get("recordType", "OBSERVATION")
        if rec_type == "RUN_MARKER":
            continue
        dt = r["asOfDt"]
        idx = 0 if dt < t1 else 1 if dt < t2 else 2 if dt < t3 else 3
        pk = r.get("parentGroupKey") or ""
        if pk:
            parent_splits.setdefault(pk, set()).add(idx)

    leaky_parents = {p for p, s in parent_splits.items() if len(s) > 1}
    buckets: list[list[dict[str, Any]]] = [[], [], [], []]
    for r in rows:
        dt = r["asOfDt"]
        idx = 0 if dt < t1 else 1 if dt < t2 else 2 if dt < t3 else 3
        rec_type = r.get("recordType", "OBSERVATION")
        if rec_type == "RUN_MARKER":
            if idx == 3:
                buckets[3].append(r)
            continue
        if r["parentGroupKey"] in leaky_parents:
            continue
        if rec_type == "EXCLUDED_OBSERVATION":
            if idx == 3:
                buckets[3].append(r)
            continue
        if idx < 3:
            avail_dt = r.get("outcomeAvailableAtDt")
            if avail_dt is None or avail_dt > cutpoints[idx]:
                continue
        buckets[idx].append(r)
    return buckets[0], buckets[1], buckets[2], buckets[3]


def assign_bin(value: float | None, edges: list[float]) -> str:
    if value is None or not math.isfinite(value) or value < 0:
        return "M"
    for idx, edge in enumerate(edges):
        if value < edge:
            return str(idx)
    return str(len(edges))


def fit_empirical_baseline(
    train_rows: list[dict[str, Any]],
    warehouse_uuid: str,
    model_version: str,
    min_cohort_samples: int = 30,
) -> dict[str, Any]:
    # Strictly filter to non-excluded FINALIZED observations with physically valid non-negative duration.
    eligible_rows: list[tuple[dict[str, Any], float]] = []
    for r in train_rows:
        if r.get("recordType", "OBSERVATION") != "OBSERVATION" or r.get("exclusionCode"):
            continue
        if r["labelStatus"] != "FINALIZED" or r["label"] not in (0, 1):
            continue
        if r["handedOverAt"] is None:
            continue
        ho_dt = r.get("handedOverAtDt") or parse_iso(r["handedOverAt"])
        duration_min = (ho_dt - r["asOfDt"]).total_seconds() / 60.0
        if not math.isfinite(duration_min) or duration_min < 0.0:
            continue
        eligible_rows.append((r, duration_min))

    valid_train = [r for r, _ in eligible_rows]
    ages = [
        float(r["features"]["stageAgeMinutes"])
        for r in valid_train
        if r["features"].get("stageAgeMinutes") is not None
    ]
    loads = [float(r["features"]["stageOtherParcelsCount"]) for r in valid_train]
    qtys = [
        float(
            r["features"].get("remainingPickQty")
            if r["features"].get("remainingPickQty") is not None
            else r["features"].get("totalItemQty", 0)
        )
        for r in valid_train
    ]

    age_edges = [float(np.quantile(ages, q)) for q in (0.33, 0.67)] if ages else [30.0, 90.0]
    load_edges = [float(np.quantile(loads, q)) for q in (0.5, 0.8)] if loads else [10.0, 30.0]
    qty_edges = [float(np.quantile(qtys, q)) for q in (0.5, 0.8)] if qtys else [2.0, 6.0]

    # One representative observation per (parcelKey, stage, ageBin) with verified physical handover.
    dedup: dict[tuple[str, str, str], tuple[dict[str, Any], float]] = {}
    for r, duration_min in eligible_rows:
        age_bin = assign_bin(r["features"].get("stageAgeMinutes"), age_edges)
        key = (r["parcelKey"], r["stage"], age_bin)
        if key not in dedup:
            dedup[key] = (r, duration_min)

    cohorts: dict[str, list[tuple[str, float]]] = {}
    for (_, stage, age_bin), (r, duration_min) in dedup.items():
        load_bin = assign_bin(r["features"].get("stageOtherParcelsCount"), load_edges)
        qty_val = r["features"].get("remainingPickQty")
        if qty_val is None:
            qty_val = r["features"].get("totalItemQty", 0)
        qty_bin = assign_bin(qty_val, qty_edges)
        base = f"{warehouse_uuid}|{stage}|{r['orderKind']}"
        for ckey in (
            f"{base}|{age_bin}|{load_bin}|{qty_bin}",
            f"{base}|{age_bin}|{load_bin}|*",
            f"{base}|{age_bin}|*|*",
            f"{base}|*|*|*",
        ):
            cohorts.setdefault(ckey, []).append((r["parcelKey"], duration_min))

    cohort_stats: dict[str, dict[str, Any]] = {}
    for ckey, entries in cohorts.items():
        distinct_parcels = len({p for p, _ in entries})
        if distinct_parcels < min_cohort_samples:
            continue
        vals = np.array([d for _, d in entries], dtype=float)
        parts = ckey.split("|")
        cohort_stats[ckey] = {
            "p50Minutes": float(np.quantile(vals, 0.5)),
            "p80Minutes": float(np.quantile(vals, 0.8)),
            "distinctParcels": distinct_parcels,
            "observationCount": len(entries),
            "distinguishesLoad": parts[4] != "*",
        }

    return {
        "schemaVersion": "1.0",
        "source": "EMPIRICAL_DURATION",
        "featureVersion": "v1",
        "modelVersion": model_version,
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "minCohortSamples": min_cohort_samples,
        "supportedWarehouses": [warehouse_uuid],
        "supportedOrderKinds": sorted({r["orderKind"] for r in valid_train}) or ["SALES"],
        "binEdges": {
            "stageAgeMinutes": age_edges,
            "stageOtherParcelsCount": load_edges,
            "remainingPickQty": qty_edges,
        },
        "cohorts": cohort_stats,
    }


def fit_numeric_transforms(train_rows: list[dict[str, Any]]) -> dict[str, dict[str, float]]:
    transforms: dict[str, dict[str, float]] = {}
    for name in NUMERIC_FEATURES:
        vals = [
            float(r["features"][name])
            for r in train_rows
            if r["features"].get(name) is not None and math.isfinite(float(r["features"][name]))
        ]
        if not vals:
            transforms[name] = {
                "clipMin": 0.0,
                "clipMax": 1.0,
                "mean": 0.0,
                "std": 1.0,
                "imputeValue": 0.0,
            }
            continue
        arr = np.array(vals, dtype=float)
        cmin = float(np.quantile(arr, 0.01))
        cmax = float(np.quantile(arr, 0.99))
        if cmax <= cmin:
            cmax = cmin + 1.0
        clipped = np.clip(arr, cmin, cmax)
        std = float(np.std(clipped))
        transforms[name] = {
            "clipMin": cmin,
            "clipMax": cmax,
            "mean": float(np.mean(clipped)),
            "std": std if std > 1e-6 else 1.0,
            "imputeValue": float(np.median(arr)),
        }
    return transforms


def vectorize(
    row: dict[str, Any], transforms: dict[str, dict[str, float]]
) -> dict[str, float]:
    f = row["features"]
    m = row["missingMask"]
    vec: dict[str, float] = {}
    for name in NUMERIC_FEATURES:
        tr = transforms[name]
        raw = f.get(name)
        val = float(raw) if raw is not None and math.isfinite(float(raw)) else tr["imputeValue"]
        clipped = min(tr["clipMax"], max(tr["clipMin"], val))
        vec[name] = (clipped - tr["mean"]) / tr["std"]
    for name in BINARY_FEATURES:
        if name.startswith("missing_"):
            vec[name] = 1.0 if m.get(name[len("missing_") :], False) else 0.0
        else:
            vec[name] = 1.0 if f.get(name, False) else 0.0
    for s in STAGES:
        ind = 1.0 if row["stage"] == s else 0.0
        vec[f"stage_{s}"] = ind
        vec[f"stage_{s}__x__timeRemainingMinutes"] = ind * vec["timeRemainingMinutes"]
        vec[f"stage_{s}__x__stageOtherParcelsCount"] = ind * vec["stageOtherParcelsCount"]
    for k in ORDER_KINDS:
        vec[f"kind_{k}"] = 1.0 if row["orderKind"] == k else 0.0
    return vec


def split_calibration_slice(
    labeled_cal: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Chronologically separates Platt fit rows from provisional calibration-check rows with parent isolation."""
    if len(labeled_cal) < 6:
        return labeled_cal, []
    sorted_cal = sorted(labeled_cal, key=lambda r: (r["asOfDt"], r["parcelKey"]))
    cut = sorted_cal[len(sorted_cal) // 2]["asOfDt"]
    parent_sides: dict[str, set[int]] = {}
    sides: list[int] = []
    for r in sorted_cal:
        side = 0 if r["asOfDt"] < cut else 1
        sides.append(side)
        parent_sides.setdefault(r["parentGroupKey"], set()).add(side)
    leaky = {p for p, s in parent_sides.items() if len(s) > 1}
    platt_fit: list[dict[str, Any]] = []
    cal_check: list[dict[str, Any]] = []
    for r, side in zip(sorted_cal, sides):
        if r["parentGroupKey"] in leaky:
            continue
        if side == 0:
            avail = r.get("outcomeAvailableAtDt")
            if avail is not None and avail <= cut:
                platt_fit.append(r)
        else:
            cal_check.append(r)
    if len({r["label"] for r in platt_fit}) < 2:
        return sorted_cal, []
    return platt_fit, cal_check


def fit_calibrated_logistic(
    train_rows: list[dict[str, Any]],
    val_rows: list[dict[str, Any]],
    cal_rows: list[dict[str, Any]],
    warehouse_uuid: str,
    model_version: str,
    seed: int = 42,
) -> dict[str, Any]:
    _ = seed  # Newton-IRLS is deterministic without RNG dependence.
    labeled_train = [
        r
        for r in train_rows
        if r.get("recordType", "OBSERVATION") == "OBSERVATION"
        and not r.get("exclusionCode")
        and r["labelStatus"] == "FINALIZED"
        and r["label"] in (0, 1)
    ]
    labeled_val = [
        r
        for r in val_rows
        if r.get("recordType", "OBSERVATION") == "OBSERVATION"
        and not r.get("exclusionCode")
        and r["labelStatus"] == "FINALIZED"
        and r["label"] in (0, 1)
    ]
    labeled_cal = [
        r
        for r in cal_rows
        if r.get("recordType", "OBSERVATION") == "OBSERVATION"
        and not r.get("exclusionCode")
        and r["labelStatus"] == "FINALIZED"
        and r["label"] in (0, 1)
    ]
    if len(labeled_train) < 20 or len(labeled_cal) < 10:
        raise ValueError("Insufficient finalized labels to fit calibrated logistic model")

    transforms = fit_numeric_transforms(labeled_train)
    x_train = np.array(
        [[vectorize(r, transforms)[fn] for fn in FEATURE_ORDER] for r in labeled_train],
        dtype=float,
    )
    y_train = np.array([int(r["label"]) for r in labeled_train], dtype=int)

    coef_vec, intercept = fit_l2_logistic(x_train, y_train, l2_reg=1.0)
    weights = {fn: float(w) for fn, w in zip(FEATURE_ORDER, coef_vec)}

    def raw_logits(rows: list[dict[str, Any]]) -> np.ndarray:
        x = np.array(
            [[vectorize(r, transforms)[fn] for fn in FEATURE_ORDER] for r in rows],
            dtype=float,
        )
        return x @ coef_vec + intercept

    # Fit Platt sigmoid strictly on the isolated Platt-fit subset (never evaluate bins on the same rows).
    platt_fit_rows, cal_check_rows = split_calibration_slice(labeled_cal)
    platt_logits = raw_logits(platt_fit_rows).reshape(-1, 1)
    y_platt = np.array([int(r["label"]) for r in platt_fit_rows], dtype=int)
    platt_w, platt_intercept = fit_l2_logistic(platt_logits, y_platt, l2_reg=1e-6)
    platt_coef = float(platt_w[0])

    def cal_probs(rows: list[dict[str, Any]]) -> np.ndarray:
        if not rows:
            return np.array([], dtype=float)
        z = platt_coef * raw_logits(rows) + platt_intercept
        return stable_sigmoid_vec(z)

    # Freeze thresholds on validation split (or cal_check if validation is empty).
    thr_rows = labeled_val if labeled_val else (cal_check_rows if cal_check_rows else platt_fit_rows)
    val_probs = cal_probs(thr_rows)
    high_thr = float(np.quantile(val_probs, 0.80))
    med_thr = float(np.quantile(val_probs, 0.50))

    # Provisional reliability bins measured ONLY on cal_check_rows (disjoint from platt_fit_rows).
    # calibrated & verifiedOnHoldout stay False until evaluate.py verifies them independently on holdout test_rows.
    check_p = cal_probs(cal_check_rows)
    edges = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]
    bins_out: list[dict[str, Any]] = []
    for i in range(len(edges) - 1):
        lo, hi = edges[i], edges[i + 1]
        is_last = i == len(edges) - 2
        idxs = [
            j
            for j, p in enumerate(check_p)
            if p >= lo and (p <= hi if is_last else p < hi)
        ]
        distinct = len({cal_check_rows[j]["parcelKey"] for j in idxs})
        emp_rate = float(np.mean([cal_check_rows[j]["label"] for j in idxs])) if idxs else 0.0
        mean_pred = float(np.mean([check_p[j] for j in idxs])) if idxs else (lo + hi) / 2.0
        bins_out.append(
            {
                "minProbability": lo,
                "maxProbability": hi,
                "distinctParcels": distinct,
                "empiricalRate": emp_rate,
                "meanPredicted": mean_pred,
                "calibrated": False,
                "verifiedOnHoldout": False,
            }
        )

    # Reference group contributions per stage on training set
    ref_contrib: dict[str, dict[str, float]] = {}
    for stage in STAGES:
        stage_rows = [r for r in labeled_train if r["stage"] == stage]
        if not stage_rows:
            stage_rows = labeled_train
        group_sums: dict[str, list[float]] = {}
        for r in stage_rows:
            v = vectorize(r, transforms)
            per_row: dict[str, float] = {}
            for fn in FEATURE_ORDER:
                grp = feature_to_group(fn)
                if grp:
                    per_row[grp] = per_row.get(grp, 0.0) + weights[fn] * v[fn]
            for grp, val in per_row.items():
                group_sums.setdefault(grp, []).append(val)
        ref_contrib[f"*|{stage}"] = {
            grp: float(np.mean(vals)) for grp, vals in group_sums.items()
        }

    return {
        "schemaVersion": "1.0",
        "source": "CALIBRATED_LOGISTIC",
        "featureVersion": "v1",
        "modelVersion": model_version,
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "supportedWarehouses": [warehouse_uuid],
        "supportedOrderKinds": sorted({r["orderKind"] for r in labeled_train}) or ["SALES"],
        "featureOrder": FEATURE_ORDER,
        "numericTransforms": transforms,
        "weights": weights,
        "intercept": intercept,
        "plattCalibration": {"coef": platt_coef, "intercept": platt_intercept},
        "thresholds": {
            "highProbability": max(high_thr, med_thr),
            "mediumProbability": min(high_thr, med_thr),
        },
        "calibratedBins": bins_out,
        "referenceContributions": ref_contrib,
    }


def build_training_lineage(
    train_rows: list[dict[str, Any]],
    val_rows: list[dict[str, Any]],
    cal_rows: list[dict[str, Any]],
    test_rows: list[dict[str, Any]],
    *,
    warehouse_keys: set[str],
) -> dict[str, Any]:
    """Records exact fit/calibration temporal bounds, label maturity cutoff, and pseudonymized keys for holdout isolation."""
    fit_rows = [
        r
        for r in (train_rows + val_rows + cal_rows)
        if r.get("recordType", "OBSERVATION") != "RUN_MARKER"
    ]
    holdout_obs = [
        r for r in test_rows if r.get("recordType", "OBSERVATION") != "RUN_MARKER"
    ]
    fmt = lambda dt: dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    fit_max_as_of = max((r["asOfDt"] for r in fit_rows), default=None)
    # High #3: Compute the earliest simulated timestamp when EVERY label used across train,
    # validation, and Platt calibration has actually matured (outcomeAvailableAt / handover / cancel).
    fit_maturity_times = [
        t
        for r in fit_rows
        for t in (
            r.get("outcomeAvailableAtDt"),
            r.get("handedOverAtDt"),
            r.get("cancelledAtDt"),
            r.get("asOfDt"),
        )
        if t is not None
    ]
    fit_max_outcome_available_at = max(fit_maturity_times, default=fit_max_as_of)
    model_ready_at = (
        max(fit_max_as_of, fit_max_outcome_available_at)
        if fit_max_as_of is not None and fit_max_outcome_available_at is not None
        else (fit_max_outcome_available_at or fit_max_as_of)
    )
    holdout_min_as_of = min((r["asOfDt"] for r in holdout_obs), default=None)
    fit_parent_keys = sorted({r["parentGroupKey"] for r in fit_rows if r.get("parentGroupKey")})
    fit_parcel_keys = sorted({r["parcelKey"] for r in fit_rows if r.get("parcelKey")})
    return {
        "splitProtocol": "CHRONOLOGICAL_50_15_15_20",
        "warehouseKey": next(iter(sorted(warehouse_keys)), None),
        "fitMaxAsOf": fmt(fit_max_as_of) if fit_max_as_of else None,
        "fitMaxOutcomeAvailableAt": (
            fmt(fit_max_outcome_available_at) if fit_max_outcome_available_at else None
        ),
        "modelReadyAt": fmt(model_ready_at) if model_ready_at else None,
        "holdoutMinAsOf": fmt(holdout_min_as_of) if holdout_min_as_of else None,
        "fitParentCount": len(fit_parent_keys),
        "fitParcelCount": len(fit_parcel_keys),
        "fitParentKeys": fit_parent_keys,
        "fitParcelKeys": fit_parcel_keys,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=pathlib.Path)
    parser.add_argument("--warehouse-id", required=True)
    parser.add_argument("--out-dir", required=True, type=pathlib.Path)
    parser.add_argument("--model-version", default="uc166-v1")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    input_digest = hashlib.sha256(args.input.read_bytes()).hexdigest()
    rows = load_rows(args.input, args.warehouse_id)
    warehouse_keys = {r["warehouseKey"] for r in rows if r.get("warehouseKey")}
    train_rows, val_rows, cal_rows, test_rows = temporal_split(rows)

    baseline = fit_empirical_baseline(
        train_rows, args.warehouse_id, f"{args.model_version}-empirical"
    )
    baseline_bytes = json.dumps(baseline, indent=2, sort_keys=True).encode("utf-8")
    baseline_path = args.out_dir / "baseline-empirical.json"
    baseline_path.write_bytes(baseline_bytes)

    logistic = fit_calibrated_logistic(
        train_rows,
        val_rows,
        cal_rows,
        args.warehouse_id,
        f"{args.model_version}-logistic",
        seed=args.seed,
    )
    logistic_bytes = json.dumps(logistic, indent=2, sort_keys=True).encode("utf-8")
    logistic_path = args.out_dir / "calibrated-logistic.json"
    logistic_path.write_bytes(logistic_bytes)

    manifest = {
        "schemaVersion": "1.0",
        "featureVersion": "v1",
        "warehouseId": args.warehouse_id,
        "seed": args.seed,
        "datasetDigest": input_digest,
        "inputSha256": input_digest,
        "splitCounts": {
            "train": len(train_rows),
            "validation": len(val_rows),
            "calibration": len(cal_rows),
            "test": len(test_rows),
        },
        "trainingLineage": build_training_lineage(
            train_rows,
            val_rows,
            cal_rows,
            test_rows,
            warehouse_keys=warehouse_keys,
        ),
        "artifacts": {
            "empirical": {
                "path": str(baseline_path.name),
                "sha256": hashlib.sha256(baseline_bytes).hexdigest(),
            },
            "logistic": {
                "path": str(logistic_path.name),
                "sha256": hashlib.sha256(logistic_bytes).hexdigest(),
            },
        },
    }
    (args.out_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
