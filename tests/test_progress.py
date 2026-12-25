"""Checks are actual purchases at user-confirmed times, independent of the forecast."""

import pytest

from itrtg_web import storage
from itrtg_web.checklist import estimate_progress
from itrtg_web.continuation import continuation_path
from itrtg_web.engines import cpp_local_search
from itrtg_web.models import (
    DEFAULT_STARTING_PATH, RESOURCE_LABELS, AbsenceCalendar, AbsenceRule, BusyTime,
    OptimizerInput, ProgressRequest, RunLimits, matching_path,
)


def saved_run(engine, data, path):
    result = engine.simulate(data, path)
    stored = storage.create_run(None, result.engine_id, result.engine_version, data, RunLimits())
    return storage.update_run(stored.id, "completed", result=result, score=result.score)


def progress(elapsed, *checks):
    return ProgressRequest(elapsed_seconds=elapsed, completed=[
        {"index": i, "elapsed_seconds": at} for i, at in checks
    ])


def test_preset_requires_same_upgrades_and_handles_reordered_cards():
    assert matching_path(RESOURCE_LABELS) == DEFAULT_STARTING_PATH
    swapped = RESOURCE_LABELS.copy()
    swapped[1], swapped[2] = swapped[2], swapped[1]
    assert matching_path(swapped)[:6] == [14, 0, 14, 14, 1, 2]
    assert matching_path(RESOURCE_LABELS[:-1]) == []
    assert matching_path(RESOURCE_LABELS[:-1] + ["Hat"]) == []
    assert matching_path(["Witch Hat" if name == "Present" else name for name in RESOURCE_LABELS]) == []
    assert matching_path(RESOURCE_LABELS, {"starting_path_resources": RESOURCE_LABELS, "starting_path": [1, 99, 24]}) == []


def test_wrong_upgrade_set_uses_automatic_recipe_planning(engine, monkeypatch):
    monkeypatch.setattr(cpp_local_search, "DEFAULT_STARTING_PATH", [])
    data = OptimizerInput(unlocked_pets=80, starting_path=[])
    first = engine.simulate(data, None)
    assert first.path != DEFAULT_STARTING_PATH
    assert first.purchases and first.final_resources[10] > 0
    assert engine.simulate(data, first.path) == first


def test_early_and_late_purchases_change_resource_estimates(engine, game_input):
    game_input.busy_times = [BusyTime(start_hour=0, end_hour=0.25)]
    plan = engine.simulate(game_input, [0, 12, 24])
    assert plan.purchases[0].elapsed_seconds == 900
    early = estimate_progress(game_input, plan.purchases, progress(1500, (0, 100), (1, 300)))
    late = estimate_progress(game_input, plan.purchases, progress(1500, (0, 1000), (1, 1200)))
    assert early.resources[0] == pytest.approx((200 + 1200 * 1.25) / 3)
    assert late.resources[0] == pytest.approx((200 + 300 * 1.25) / 3)
    assert early.resources[1] == late.resources[1] == 500000 + 1500 - 200 - 500
    assert not early.uncertain_resources
    assert early.estimated_times == 0
    assert game_input.resource_counts[1] == 500000


def test_next_group_respects_actual_unlock_times_and_sleep(engine, game_input):
    purchases = engine.simulate(game_input, [0, 2, 3, 5, 24]).purchases
    assert purchases[2].elapsed_seconds == purchases[3].elapsed_seconds == 450
    late = progress(700, (0, 100), (1, 600))
    state = estimate_progress(game_input, purchases, late)
    # Glove is ready, but Hat needs until t = 600 + 450 to fund Sphere.
    assert state.next_group_at == 1050
    game_input.busy_times = [BusyTime(start_hour=0.25, end_hour=0.5)]
    assert estimate_progress(game_input, purchases, late).next_group_at == 1800
    now = progress(700, (0, 100), (1, 100), (3, 650))
    assert estimate_progress(game_input, purchases, now).next_group_at == 700


def test_next_group_sums_shared_ingredient_costs(engine):
    data = OptimizerInput(duration_seconds=5000)
    purchases = engine.simulate(data, [0, 2, 24]).purchases
    data.resource_counts[1] = 50
    state = estimate_progress(data, purchases, progress(0))
    assert state.next_group_at == 350


def test_legacy_and_missing_earlier_levels_are_estimates(engine, game_input):
    purchases = engine.simulate(game_input, [0, 2, 0, 12, 24]).purchases
    current = estimate_progress(game_input, purchases, progress(500, (2, None)))
    assert current.levels[0] == 2
    assert current.levels[2] == current.levels[12] == 0
    assert current.estimated_times == 2
    assert current.resources[1] == 500000 + 500 - 200 - 1600


def test_materials_that_could_not_have_arrived_in_time_are_flagged(engine, game_input):
    purchases = engine.simulate(game_input, [0, 3, 24]).purchases
    current = estimate_progress(game_input, purchases, progress(500, (0, 10), (1, 200)))
    assert current.uncertain_resources == [0]
    assert current.next_group_at is None
    assert current.levels[3] == 1
    assert all(value >= 0 for value in current.resources)


def test_replay_all_417_purchases_reproduces_untouched_resources_and_reward_caps(engine):
    data = OptimizerInput(unlocked_pets=80, dungeon_levels=7191, adventure_level=419)
    plan = engine.simulate(data, None)
    all_marks = [(p.index, p.elapsed_seconds) for p in reversed(plan.purchases)]
    state = estimate_progress(data, plan.purchases, progress(data.duration_seconds, *all_marks))
    assert state.levels == plan.final_levels
    assert state.resources == pytest.approx(plan.final_resources)
    assert state.uncertain_resources == []
    assert state.resources[10] == 10000


@pytest.mark.parametrize("marks", [
    progress(100, (0, 101)), progress(100, (0, 20), (0, 40)),
    progress(100, (10, 0)), progress(100, (0, 70), (1, 60)), progress(3601, (0, 20)),
])
def test_bad_marks_are_rejected_without_writing_to_history(client, engine, game_input, marks):
    run = saved_run(engine, game_input, [0, 0, 24])
    response = client.post(f"/api/runs/{run.id}/progress", json=marks.model_dump())
    assert response.status_code == 400
    assert storage.get_run(run.id) == run


def test_checks_and_continuation_use_out_of_order_purchases(client, engine, game_input, wait_for_search):
    run = saved_run(engine, game_input, [0, 2, 12, 14, 24])
    response = client.post(f"/api/runs/{run.id}/progress", json=progress(600, (1, 100), (3, 200)).model_dump())
    assert response.status_code == 200
    state = response.json()
    assert state["levels"][2] == state["levels"][14] == 1
    assert state["levels"][0] == state["levels"][12] == 0
    updated = game_input.model_copy(update={
        "current_levels": state["levels"], "resource_counts": state["resources"], "duration_seconds": 3000,
    })
    assert continuation_path(run, updated) == [0, 12, 24]
    result = client.post("/api/runs", json={
        "parent_run_id": run.id, "input": updated.model_dump(),
        "limits": {"time_limit_seconds": 1, "max_iterations": 1},
    })
    assert result.status_code == 200
    wait_for_search(result.json()["id"])
    assert result.json()["input"]["starting_path"] == [0, 12, 24]
    assert storage.get_run(run.id) == run


def test_review_and_recalculation_use_current_player_stats_without_changing_history(client, engine, wait_for_search):
    original = OptimizerInput()
    run = saved_run(engine, original, original.starting_path)
    stats = {"unlocked_pets": 102, "dungeon_levels": 7800, "adventure_level": 361}
    elapsed = 86400
    marks = [(p.index, p.elapsed_seconds) for p in run.result.purchases if p.elapsed_seconds <= elapsed]
    body = progress(elapsed, *marks).model_dump()
    url = f"/api/runs/{run.id}/progress"
    previous = client.post(url, json=body).raise_for_status().json()
    reviewed = client.post(url, json={**body, "player_stats": stats}).raise_for_status().json()
    expected = engine.timeline(engine.simulate(OptimizerInput(**stats), original.starting_path), elapsed)
    assert reviewed["levels"] == previous["levels"] == expected.levels
    assert reviewed["resources"] == pytest.approx(expected.resources)
    assert reviewed["resources"][11] == pytest.approx(previous["resources"][11] * 102)
    assert reviewed["resources"][6] > previous["resources"][6]
    assert reviewed["resources"][9] > previous["resources"][9]

    next_input = {
        **original.model_dump(), **stats, "current_levels": reviewed["levels"],
        "resource_counts": reviewed["resources"], "duration_seconds": original.duration_seconds - elapsed,
    }
    created = client.post("/api/runs", json={
        "parent_run_id": run.id, "input": next_input,
        "limits": {"time_limit_seconds": 1, "max_iterations": 1, "seed": 7},
    }).raise_for_status().json()
    wait_for_search(created["id"])
    child = storage.get_run(created["id"])
    assert child.status == "completed"
    assert child.parent_run_id == run.id
    assert all(getattr(child.input, key) == value for key, value in stats.items())
    assert child.input.starting_path == run.result.path[len(marks):]
    assert child.result.final_resources[11] > 100_000
    assert storage.get_run(run.id) == run


def test_archived_or_running_plans_cannot_replay_checks(client, engine, game_input):
    run = saved_run(engine, game_input, [0, 24])
    payload = progress(100, (0, 1)).model_dump()
    storage.update_run(run.id, "running")
    assert client.post(f"/api/runs/{run.id}/progress", json=payload).status_code == 409
    storage.update_run(run.id, "completed")
    with storage.connect() as conn:
        conn.execute("UPDATE runs SET engine_version = '0.3.0' WHERE id = ?", (run.id,))
    assert client.post(f"/api/runs/{run.id}/progress", json=payload).status_code == 409
    assert client.post("/api/runs/999/progress", json=payload).status_code == 404


@pytest.mark.parametrize("stats", [
    {"unlocked_pets": 102},
    {"unlocked_pets": 0, "dungeon_levels": 7800, "adventure_level": 361},
])
def test_invalid_player_override_does_not_replace_saved_settings(client, engine, game_input, stats):
    run = saved_run(engine, game_input, [0, 24])
    body = progress(100, (0, 1)).model_dump() | {"player_stats": stats}
    assert client.post(f"/api/runs/{run.id}/progress", json=body).status_code == 422
    assert storage.get_run(run.id) == run


def test_calendar_and_manual_hours_delay_purchases_but_allow_production(client, engine):
    data = OptimizerInput(
        duration_seconds=10 * 3600,
        busy_times=[BusyTime(start_hour=0, end_hour=1.5)],
        calendar=AbsenceCalendar(
            time_zone="Europe/Moscow",
            rules=[AbsenceRule(days=[5], start="23:00", end="07:00")],
            intervals=[BusyTime(start_hour=1, end_hour=9)],
        ),
    )
    plan = engine.simulate(data, [0, 24])
    assert plan.purchases[0].elapsed_seconds == 9 * 3600
    assert plan.final_resources[0] == pytest.approx(1200)
    assert plan.final_resources[1] == 500000 + 36000 - 200
    stored = client.post("/api/profiles", json={"name": "Sleep", "input": data.model_dump()})
    assert stored.status_code == 200
    assert client.get("/api/profiles").json()["items"][0]["input"]["calendar"] == data.calendar.model_dump()


@pytest.mark.parametrize("values", [
    {"days": [], "start": "20:00", "end": "07:00"},
    {"days": [8], "start": "20:00", "end": "07:00"},
    {"days": [2], "start": "07:00", "end": "07:00"},
    {"date": "2026-02-29", "start": "20:00", "end": "07:00"},
])
def test_invalid_absences_rejected(values):
    with pytest.raises(ValueError):
        AbsenceRule.model_validate(values)
