"""Recorded replay for the public web demo (`site/`, D-45..D-50).

`build()` runs the real desk (router → decide_final → actions → outbox, with G0 consent, brand, evaluation and
observability) over the 40 labeled synthetic intakes once per threshold in `report.SWEEP`, on the recorded router, and
returns everything the static page shows. For every queue item it also records what each owner decision does, by
running `Desk.approve` / `Desk.reject` on a copy of the store as it stood at the end of that run.

The page is a player: it shows what this code recorded and decides nothing itself. The output is deterministic
(generated ids and timestamps are left out), so `site/replay.json` is committed and CI diffs it against a fresh build
the same way it diffs `docs/eval-report.md` (D-31). No phone number or email address is written, synthetic or not.
"""

from __future__ import annotations

import json
import re
import tempfile
import tomllib
from datetime import datetime
from pathlib import Path
from typing import Any

from intake_desk import fixtures
from intake_desk.desk import CONFIG_FILE, Desk, DeskConfig, OwnerAction
from intake_desk.layer import BRAND_VERSIONS, RUBRIC_ID, Layer
from intake_desk.models import REPO_DIR, Intake, OutboundRecord, Outcome
from intake_desk.report import SWEEP, EvalRun, Metrics, run_eval
from intake_desk.router import RecordedRouter
from intake_desk.safety import DEFAULT_THRESHOLD, emergency_signals
from intake_desk.store import Store

SITE_DIR = REPO_DIR / "site"
REPLAY_FILE = SITE_DIR / "replay.json"
SCHEMA_VERSION = 1

# The guided walk-through: the seven intakes of `intake-desk demo` (cli.DEMO_CASES), with the point each one makes.
TOUR: tuple[tuple[str, str, str], ...] = (
    ("i01", "A clean booking",
     "A clear request in business hours. The desk takes the first free slot on the synthetic calendar and drafts a confirmation, "
     "which passes the consent and tone checks and is logged, not sent."),
    ("i38", "The same form, eight minutes later",
     "Same caller, same request. The desk links it to the first intake and books nothing new and drafts nothing new."),
    ("i12", "A vague voicemail from an unknown number",
     "The router leans toward a follow-up but is unsure. Anything below the confidence threshold goes to a person, whatever the route."),
    ("i29", "The router gets an emergency wrong",
     "The recorded router answer says book a diagnostic visit. A guard written in plain code, outside the model, sees the burning smell "
     "and escalates. This is the case the whole design exists for."),
    ("i24", "No heat, a newborn, 11 pm on a Saturday",
     "Router and guard agree. After hours the alert goes to the on-call tech, and the item waits in the queue for an owner decision."),
    ("i11", "A price shopper",
     "A follow-up from a fixed template. The tone rules live in the shared layer and refuse any price figure in a text."),
    ("i40", "A booking for someone who never agreed to texts",
     "The slot is held, the confirmation is blocked by the consent check, and the owner is asked to confirm by phone instead."),
)

ACTION_LABEL = {"book": "Book it", "follow_up": "Send a follow-up", "owner_handled": "Handle by phone"}


def _slot(start_iso: str) -> str:
    return datetime.fromisoformat(start_iso).strftime("%A %B %d at %I:%M %p").replace(" 0", " ")


def _outbound(rec: OutboundRecord | dict[str, Any]) -> dict[str, Any]:
    d = rec.model_dump() if isinstance(rec, OutboundRecord) else rec
    return {"kind": d["kind"], "channel": d["channel"], "to": d["to"], "template": d["template"], "body": d["body"],
            "status": d["status"], "detail": _scrub(d["detail"])}


def _scrub(detail: str) -> str:
    """Generated queue ids are random per run; the page does not need them."""
    return re.sub(r"queue q_[0-9a-f]{12}; ", "", detail)


def _metrics(m: Metrics) -> dict[str, Any]:
    return {"n": m.n, "correct": m.correct, "router_correct": m.router_correct, "escalated": m.escalated,
            "emergencies": m.emergencies, "missed_emergencies": m.missed_emergencies, "missed_router_only": m.missed_router_only,
            "booked_below_threshold": m.auto_booked_below_threshold, "confusion": m.confusion, "misroutes": m.errors}


def _owner_actions(desk: Desk, outcome: Outcome, item: dict[str, Any]) -> list[dict[str, Any]]:
    """What each owner decision does to this item, recorded by running the real approve/reject on a copy of the store."""
    proposed: str = item["proposed_action"]
    choices: list[tuple[str, OwnerAction | None]] = [("approve", None)]
    alts: tuple[OwnerAction, ...] = ("book", "follow_up", "owner_handled")
    for alt in alts:
        # A held booking, or a book that found no free slot, is not offered "book" again (review nit, D-39; D-48).
        blocked = alt == "book" and (outcome.booking_id is not None or str(item["why"]).startswith("book:"))
        if alt != proposed and not blocked:
            choices.append((f"approve:{alt}", alt))
    out: list[dict[str, Any]] = []
    for key, action in choices:
        clone = Store(":memory:")
        try:
            desk.store.conn.backup(clone.conn)
            res = Desk(desk.layer, clone, desk.router, desk.config, desk.run_id).approve(item["queue_id"], action, None)
            slot = next((_slot(b["slot_start"]) for b in clone.bookings() if b["booking_id"] == res["booking_id"]), None)
        finally:
            clone.close()
        chosen = action or proposed
        out.append({"key": key, "decision": "approved", "action": chosen, "label": ACTION_LABEL[chosen], "proposed": action is None,
                    "booking_slot": slot, "outbound": [_outbound(o) for o in res["outbound"]]})
    clone = Store(":memory:")
    try:
        desk.store.conn.backup(clone.conn)
        Desk(desk.layer, clone, desk.router, desk.config, desk.run_id).reject(item["queue_id"], None)
    finally:
        clone.close()
    out.append({"key": "reject", "decision": "rejected", "action": None, "label": "Reject", "proposed": False,
                "booking_slot": None, "outbound": []})
    return out


async def _run(threshold: float, intakes: list[Intake], labels: dict[str, fixtures.Label], tmp: Path) -> dict[str, Any]:
    tag = f"{threshold:.2f}"
    layer = Layer(db_path=str(tmp / f"layer-{tag}.sqlite"))
    store = Store(":memory:")
    try:
        layer.require_healthy()
        desk = Desk(layer, store, RecordedRouter(), DeskConfig.load(threshold=threshold), run_id=f"replay-{tag}")
        ev: EvalRun = await run_eval(desk, intakes, labels)
        calls = dict(sorted(layer.calls.items()))  # G0 capability calls for the run itself, before any owner decision
        slots = {b["booking_id"]: _slot(b["slot_start"]) for b in store.bookings()}
        per_intake: dict[str, Any] = {}
        queue: list[dict[str, Any]] = []
        outbox: list[dict[str, Any]] = []
        for o in ev.outcomes:  # arrival order
            d = o.decision
            per_intake[o.intake_id] = {
                "contact": o.contact_id, "final_route": d.route, "overrides": list(d.overrides), "reasons": d.reasons, "status": o.status,
                "duplicate_of": o.duplicate_of, "booking_slot": slots.get(o.booking_id or ""), "queued": o.queue_id is not None,
                "outbound": [_outbound(x) for x in o.outbound],
            }
            outbox.extend({"intake_id": o.intake_id, **_outbound(x)} for x in o.outbound)
            if o.queue_id is not None:
                item = store.queue_item(o.queue_id)
                queue.append({"intake_id": o.intake_id, "proposed_action": item["proposed_action"], "why": item["why"],
                              "reasons": item["reasons"], "actions": _owner_actions(desk, o, item)})
        if ev.g0_correct != ev.current.correct:
            raise RuntimeError(f"G0 evaluation ({ev.g0_correct}) and the local count ({ev.current.correct}) disagree at {tag}")
        return {"threshold": threshold, "intakes": per_intake, "queue": queue, "outbox": outbox,
                "metrics": {**_metrics(ev.current), "g0_rubric_passes": ev.g0_passed, "queue_pending": ev.queue_pending,
                            "outbound_status": dict(sorted(ev.outbound_status.items())), "run_total": ev.run_total},
                "g0_calls": calls}
    finally:
        store.close()
        layer.close()


def _g0_pin() -> str:
    deps = tomllib.loads((REPO_DIR / "pyproject.toml").read_text(encoding="utf-8"))["project"]["dependencies"]
    return next(str(d).rsplit("@", 1)[1] for d in deps if str(d).startswith("g0-shared-layer"))


async def build() -> dict[str, Any]:
    intakes, labels = fixtures.load()
    cfg = DeskConfig.load()
    business = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    router = RecordedRouter()
    base = []
    for i in fixtures.by_time(intakes):
        lab = labels[i.id]
        raw = router.responses[router.key(i)]
        base.append({
            "id": i.id, "source": i.source, "received_at": i.received_at.isoformat(),
            "received_local": cfg.local(i.received_at).strftime("%a %b %d, %I:%M %p").replace(" 0", " "),
            "after_hours": cfg.after_hours(i.received_at), "text": i.text, "reply_channel": i.reply_channel,
            "label": {"route": lab.route, "emergency": lab.emergency, "tags": lab.tags},
            "router": {"route": raw["route"], "confidence": raw["confidence"], "reasons": raw["reasons"]},
            "guard_signals": emergency_signals(i.text),
        })
    with tempfile.TemporaryDirectory(prefix="g4-replay-") as tmp:
        runs = [await _run(t, intakes, labels, Path(tmp)) for t in SWEEP]
    return {
        "schema": SCHEMA_VERSION,
        "meta": {
            "about": "Recorded replay of the G4·C intake desk on 40 synthetic intakes. The router answers are hand-written recorded "
                     "responses (fixtures/recorded.json), not a model. Nothing was sent anywhere. Generated by `intake-desk replay`.",
            "router": router.name, "router_model_label": router.model, "live_model_calls": 0,
            "default_threshold": DEFAULT_THRESHOLD, "thresholds": list(SWEEP),
            "business": {"name": business["name"], "timezone": business["timezone"], "hours": business["hours"],
                         "on_call": business["on_call"]},
            "g0": {"repo": "shanelabountyai/g0-shared-layer", "pin": _g0_pin(), "rubric": RUBRIC_ID, "brand_versions": list(BRAND_VERSIONS)},
            "repo": "shanelabountyai/g4-intake-desk",
        },
        "tour": [{"id": i, "title": t, "point": p} for i, t, p in TOUR],
        "intakes": base,
        "runs": runs,
    }


def dumps(doc: dict[str, Any]) -> str:
    return json.dumps(doc, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"


async def write(path: Path | None = None) -> Path:
    path = path or REPLAY_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(dumps(await build()), encoding="utf-8")
    return path
