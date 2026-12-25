"""Search limits, warm starts and the progress shown to the user."""

from dataclasses import dataclass
from itertools import count, repeat
from threading import Event
from types import SimpleNamespace

import pytest

from itrtg_web.engines import cpp_local_search
from itrtg_web.models import OptimizerInput, RunLimits


def test_default_path_reproduces_the_christmas_plan_before_search(engine):
    data = OptimizerInput(unlocked_pets=80, dungeon_levels=7191, adventure_level=419)
    updates = []
    result = engine.optimize(data, RunLimits(time_limit_seconds=5, max_iterations=1, seed=7), progress=updates.append)
    initial = updates[0]
    assert initial.path == data.starting_path
    assert len(initial.purchases) == 417
    assert initial.path[-1] == 24
    assert initial.path.count(24) == 1
    assert initial.path[:18] == [13, 0, 13, 13, 2, 1, 13, 13, 4, 1, 1, 13, 13, 13, 1, 1, 1, 1]
    assert [int(item.elapsed_seconds) for item in initial.purchases[:22]] == [0] * 18 + [450, 450, 572, 602]
    assert int(initial.purchases[-1].elapsed_seconds) == 1207991
    assert initial.final_levels == [26, 26, 32, 36, 18, 38, 21, 18, 20, 23, 15, 25] + [10] * 12 + [0]
    assert initial.score == pytest.approx(28.6729, abs=0.00005)
    assert result.score >= initial.score
    data.starting_path.clear()
    assert OptimizerInput().starting_path == initial.path


def test_empty_legacy_csv_uses_the_event_path_after_screenshot_import(engine):
    data = OptimizerInput(duration_seconds=1209546, unlocked_pets=150, dungeon_levels=5500, adventure_level=205)
    data.resource_counts[1] = 500053
    data.starting_path = []
    updates = []
    engine.optimize(data, RunLimits(time_limit_seconds=5, max_iterations=1, seed=7), progress=updates.append)
    initial = updates[0]
    start = engine.timeline(initial, 0)
    assert initial.path == OptimizerInput().starting_path
    assert start.resources[1] == 45953
    assert start.levels[:12] == [1, 8, 1, 0, 1] + [0] * 7
    assert start.levels[12:] == [0, 8] + [0] * 11
    assert initial.final_resources[10] == 10000
    assert all(min(snapshot.resources) >= 0 for snapshot in initial.snapshots)
    assert engine.simulate(data, initial.path).purchases == initial.purchases
    assert engine.simulate(data, []).purchases == []


def test_default_path_skips_owned_targets_even_if_bought_out_of_order(engine):
    data = OptimizerInput(unlocked_pets=80)
    data.current_levels[1] = 8
    data.current_levels[13] = 8
    data.current_levels[2] = 2
    data.current_levels[4] = 1
    original = data.starting_path.copy()
    plan = engine.simulate(data, None)
    assert plan.path[:7] == [0, 3, 5, 1, 14, 4, 16]
    assert [p.level_after for p in plan.purchases[:7]] == [1, 1, 1, 9, 1, 2, 1]
    assert data.starting_path == original
    assert engine.simulate(data, plan.path) == plan


def test_default_path_keeps_the_exact_remainder_after_every_purchase_group(engine):
    data = OptimizerInput(unlocked_pets=80, dungeon_levels=7191, adventure_level=419)
    plan = engine.simulate(data, None)
    for snapshot in plan.snapshots[:-1]:
        completed = sum(snapshot.levels) - sum(data.current_levels)
        remaining = cpp_local_search.remaining_event_path(snapshot.levels, snapshot.resources, plan.reward_caps)
        assert remaining == data.starting_path[completed:]
    assert completed == 417
    assert remaining == [24]


@pytest.mark.parametrize("settings", [{}, {"unlocked_pets": 0, "dungeon_levels": 0, "adventure_level": 0}])
def test_minimum_player_stats_keep_dress_and_growth_in_the_default_path(engine, settings):
    data = OptimizerInput(**settings)
    assert (data.unlocked_pets, data.dungeon_levels, data.adventure_level) == (1, 1, 1)
    plan = engine.simulate(data, None)
    assert plan.path == data.starting_path
    assert len(plan.purchases) == 417
    assert plan.final_resources[11] == pytest.approx(1039.41, abs=0.01)
    assert plan.score == pytest.approx(28.6729, abs=0.00005)


def test_manual_path_remains_relative_to_current_levels(engine):
    data = OptimizerInput(starting_path=[13, 1, 24])
    data.current_levels[1] = data.current_levels[13] = 2
    updates = []
    engine.optimize(data, RunLimits(time_limit_seconds=5, max_iterations=1), progress=updates.append)
    assert updates[0].path == [13, 1, 24]
    assert [p.level_after for p in updates[0].purchases] == [3, 3]


def test_full_reward_counters_need_no_further_purchases_or_search(engine, game_input):
    game_input.unlocked_pets = 5
    game_input.resource_counts[6:] = [1_000_000_000, 0, 300_000, 1_500_000, 10_000, 15_000]
    result = engine.optimize(game_input, RunLimits(time_limit_seconds=1, max_iterations=5))

    assert result.purchases == []
    assert result.path == [24]
    assert result.search_stats.stop_reason == "reward_caps"
    assert result.search_stats.iterations == 0


def test_search_activates_generators_before_speed_but_keeps_manual_order(engine):
    data = OptimizerInput()
    path = [13, 12, 14, 0, 24]  # Sock is active, Glove and Hat are new.
    assert engine.simulate(data, path).path == path
    cpp_local_search.activate_before_speed(path, data.current_levels)
    assert path == [13, 0, 2, 12, 24]


def test_mid_event_state_does_not_repeat_the_opening_or_invest_in_finished_rewards(engine):
    data = OptimizerInput(duration_seconds=7200, unlocked_pets=20)
    data.current_levels[1] = 15
    data.current_levels[13] = 10
    data.resource_counts[3:6] = [100_000] * 3
    data.resource_counts[10] = 10_000
    data.resource_counts[11] = 60_000
    initial = engine.simulate(data, None)

    assert initial.purchases
    assert all(step not in initial.path for step in (7, 10, 11, 13, 19, 22, 23))
    assert initial.final_resources[8] > 0
    assert engine.simulate(data, initial.path) == initial


@dataclass
class SearchClock:
    elapsed_seconds: float = 0

    def advance(self, seconds):
        self.elapsed_seconds += seconds


@pytest.fixture
def search_clock(monkeypatch):
    clock = SearchClock()
    monkeypatch.setattr(
        cpp_local_search,
        "time",
        SimpleNamespace(monotonic=lambda: clock.elapsed_seconds),
    )
    return clock


@pytest.fixture
def scripted_scores(engine, game_input, search_clock, monkeypatch):
    baseline = engine.simulate(game_input, [24])

    def configure(scores, seconds_per_evaluation=0.25):
        scores = iter(scores)

        def evaluate(_input, _path):
            search_clock.advance(seconds_per_evaluation)
            return baseline.model_copy(update={"score": next(scores)})

        monkeypatch.setattr(engine, "simulate", evaluate)

    return configure


@pytest.mark.parametrize(
    "evaluation_seconds, expected_iterations, expected_elapsed",
    [
        pytest.param(0.25, 3, 1, id="time-budget-ends-the-search"),
        pytest.param(1.5, 0, 1.5, id="initial-plan-already-uses-the-budget"),
    ],
)
def test_search_time_budget_includes_the_initial_plan(
    engine, game_input, scripted_scores, evaluation_seconds, expected_iterations, expected_elapsed
):
    scripted_scores(repeat(7), seconds_per_evaluation=evaluation_seconds)

    result = engine.optimize(game_input, RunLimits(time_limit_seconds=1))

    assert result.search_stats.stop_reason == "time_limit"
    assert result.search_stats.iterations == expected_iterations
    assert result.search_stats.elapsed_seconds == pytest.approx(expected_elapsed)
    assert result.score == 7
    assert not result.stopped


def test_iteration_limit_can_finish_before_the_time_budget(
    engine, game_input, scripted_scores
):
    scripted_scores(repeat(7))

    result = engine.optimize(game_input, RunLimits(time_limit_seconds=10, max_iterations=3))

    assert result.search_stats.stop_reason == "iteration_limit"
    assert result.search_stats.iterations == 3
    assert result.search_stats.elapsed_seconds == pytest.approx(1)


def test_user_stop_keeps_the_best_plan_found_before_cancellation(
    engine, game_input, scripted_scores
):
    scripted_scores([7, 8])
    stop = Event()

    def stop_after_improvement(plan):
        if plan.score > 7:
            stop.set()

    result = engine.optimize(
        game_input,
        RunLimits(time_limit_seconds=10),
        stop_event=stop,
        progress=stop_after_improvement,
    )

    assert result.stopped
    assert result.search_stats.stop_reason == "user_stop"
    assert result.search_stats.iterations == 1
    assert result.score == 8


def test_search_starts_from_the_given_path_and_never_returns_a_worse_plan(
    engine, game_input
):
    game_input.starting_path = [0, 12, 24]
    game_input.resource_counts[1] = 5000
    initial_plan = engine.simulate(game_input, game_input.starting_path)
    updates = []

    result = engine.optimize(
        game_input,
        RunLimits(time_limit_seconds=10, max_iterations=5, seed=7),
        progress=updates.append,
    )

    assert updates[0].path == initial_plan.path
    assert updates[0].score == initial_plan.score
    scores = [update.score for update in updates]
    assert scores == sorted(scores)
    assert updates[-1].score == result.score
    assert result.score >= initial_plan.score


def test_only_strict_improvements_change_history_and_improvement_time(
    engine, game_input, scripted_scores
):
    scripted_scores([0, 2, 2, 1, 3, 1], seconds_per_evaluation=0.05)

    result = engine.optimize(game_input, RunLimits(time_limit_seconds=10, max_iterations=5))

    history = result.search_stats.score_history
    assert [point.score for point in history] == [0, 2, 3]
    assert [point.elapsed_seconds for point in history] == pytest.approx([0.05, 0.1, 0.25])
    assert result.search_stats.last_improvement_elapsed_seconds == pytest.approx(0.25)
    assert result.search_stats.elapsed_seconds == pytest.approx(0.3)
    assert result.score == 3


def test_plateau_progress_keeps_the_last_improvement_time(
    engine, game_input, scripted_scores
):
    scripted_scores(repeat(0))
    updates = []

    result = engine.optimize(
        game_input,
        RunLimits(time_limit_seconds=1.25),
        progress=updates.append,
    )

    iterations = [update.search_stats.iterations for update in updates]
    assert any(0 < iteration < result.search_stats.iterations for iteration in iterations)
    assert all(update.score == 0 for update in updates)
    improvement_times = [
        update.search_stats.last_improvement_elapsed_seconds for update in updates
    ]
    assert improvement_times == [0.25] * len(updates)
    assert len(result.search_stats.score_history) == 1
    assert result.search_stats.elapsed_seconds == pytest.approx(1.25)


def test_dense_history_is_bounded_and_earlier_updates_stay_unchanged(
    engine, game_input, scripted_scores
):
    scripted_scores(count(), seconds_per_evaluation=0.001)
    updates = []

    result = engine.optimize(game_input, RunLimits(time_limit_seconds=10), progress=updates.append)

    history = result.search_stats.score_history
    assert len(history) <= 303
    assert history[0].score == 0
    assert history[-1].score == result.score
    assert history[-1].elapsed_seconds == result.search_stats.last_improvement_elapsed_seconds
    assert all(first.score < second.score for first, second in zip(history, history[1:]))
    assert [point.score for point in updates[0].search_stats.score_history] == [0]
    assert all(update.search_stats.score_history[-1].score == update.score for update in updates)
