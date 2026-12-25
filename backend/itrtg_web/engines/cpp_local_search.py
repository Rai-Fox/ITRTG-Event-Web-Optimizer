from __future__ import annotations

import random
import time
from math import inf
from threading import Event

from itrtg_web.engines.base import OptimizerEngine, ProgressCallback
from itrtg_web.models import (
    DEFAULT_STARTING_PATH,
    EngineMetadata,
    EVENT,
    INITIAL_LEVELS,
    OptimizerInput,
    OptimizerResult,
    Purchase,
    RESOURCE_KEYS,
    RESOURCE_LABELS,
    RESOURCES,
    RunLimits,
    ScoreHistoryPoint,
    SearchStats,
    TimelineSnapshot,
)

NUM_RESOURCES = len(RESOURCES)
NUM_UPGRADES = NUM_RESOURCES * 2
COMPLETE = NUM_UPGRADES
MAX_SPEED = 10
SPEED_COST = 2.5
SPEED_GAIN = 0.25
FREE_EXP, PET_STONES, RESEARCH, CURRENCY, GROWTH = (
    RESOURCE_KEYS.index(key) for key in ("free_exp", "pet_stones", "research_points", "event_currency", "growth")
)

CYCLE_TIME_MULTIPLIER = [1.0 / item["cycle_seconds"] for item in RESOURCES]
BASE_COSTS = [
    [(RESOURCE_KEYS.index(key), amount) for key, amount in item["base_cost"].items()]
    for item in RESOURCES
]
SPEED_MULTIPLIERS = [(1 + SPEED_GAIN)**i for i in range(MAX_SPEED + 1)]


def resource_display_multipliers(input_data: OptimizerInput) -> list[float]:
    multipliers = [1.0] * NUM_RESOURCES
    multipliers[FREE_EXP] = (500.0 + input_data.dungeon_levels) / 5.0
    multipliers[RESEARCH] = 0.5 + input_data.adventure_level / 100.0
    multipliers[GROWTH] = input_data.unlocked_pets / 100.0
    return multipliers


def to_internal_resources(input_data: OptimizerInput, resources: list[float]) -> list[float]:
    internal = [float(value) for value in resources]
    for index, multiplier in enumerate(resource_display_multipliers(input_data)):
        if multiplier == 0:
            internal[index] = 0.0
        else:
            internal[index] /= multiplier
    return internal


def to_display_resources(input_data: OptimizerInput, resources: list[float]) -> list[float]:
    return [
        float(value) * multiplier
        for value, multiplier in zip(resources, resource_display_multipliers(input_data), strict=True)
    ]


def reward_caps(input_data: OptimizerInput) -> dict[int, float]:
    caps = {index: item["cap"] for index, item in enumerate(RESOURCES) if "cap" in item}
    caps[GROWTH] = RESOURCES[GROWTH]["cap_per_pet"] * input_data.unlocked_pets
    return caps


def apply_caps(resources: list[float], rates: list[float], caps: dict[int, float]) -> None:
    for index, limit in caps.items():
        if resources[index] >= limit:
            resources[index] = limit
            rates[index] = 0.0


def upgrade_name(upgrade_type: int) -> str:
    if upgrade_type == COMPLETE:
        return "Complete"
    suffix = "Level" if upgrade_type < NUM_RESOURCES else "Speed"
    return f"{RESOURCE_LABELS[upgrade_type % NUM_RESOURCES]} {suffix}"


def production_rate(levels: list[int], index: int) -> float:
    speed_level = max(0, min(MAX_SPEED, levels[index + NUM_RESOURCES]))
    return levels[index] * CYCLE_TIME_MULTIPLIER[index] * SPEED_MULTIPLIERS[speed_level]


def production_rates(levels: list[int]) -> list[float]:
    return [production_rate(levels, i) for i in range(NUM_RESOURCES)]


def cost_entries(upgrade_type: int, current_level: int) -> list[tuple[int, float]]:
    if upgrade_type == COMPLETE:
        return []
    resource_type = upgrade_type % NUM_RESOURCES
    multiplier = float((current_level + 1) ** 3)
    if upgrade_type >= NUM_RESOURCES:
        multiplier *= SPEED_COST
    return [(index, amount * multiplier) for index, amount in BASE_COSTS[resource_type]]


def wait_for_resources(costs: list[tuple[int, float]], resources: list[float], rates: list[float]) -> float:
    wait = 0.0
    for index, amount in costs:
        missing = amount - resources[index]
        if missing > 0:
            if rates[index] <= 0:
                return inf
            wait = max(wait, missing / rates[index])
    return wait


def needed_generators(resources: list[float], caps: dict[int, float]) -> set[int]:
    # Follow the recipes backwards from rewards that are still available.
    # For example, Dress is only useful while Growth can still increase.
    needed = {i for i, cap in caps.items() if resources[i] < cap}
    pending = list(needed)
    while pending:
        for ingredient, _ in BASE_COSTS[pending.pop()]:
            if ingredient not in needed:
                needed.add(ingredient)
                pending.append(ingredient)
    return needed


def automatic_upgrade(
    levels: list[int], resources: list[float], rates: list[float], caps: dict[int, float], remaining: float,
) -> int:
    """Choose affordable upgrades from this event's recipes if there is no compatible preset."""
    best = (remaining, inf, COMPLETE)
    for index in needed_generators(resources, caps):
        level, speed = levels[index], levels[index + NUM_RESOURCES]
        buy_speed = speed < MAX_SPEED and level * SPEED_GAIN * (level + 1)**3 > SPEED_COST * (speed + 1)**3
        step = index + NUM_RESOURCES if buy_speed else index
        costs = cost_entries(step, levels[step])
        wait = wait_for_resources(costs, resources, rates)
        if wait < remaining:
            best = min(best, (wait, sum(amount for _, amount in costs), step))
    return best[-1]


def remaining_event_path(
    levels: list[int], resources: list[float], caps: dict[int, float],
) -> list[int]:
    """Keep the supplied purchase order, skipping targets already reached in game."""
    needed = needed_generators(resources, caps)

    targets = INITIAL_LEVELS.copy()
    path = []
    for step in DEFAULT_STARTING_PATH:
        if step == COMPLETE:
            break
        targets[step] += 1
        if targets[step] > levels[step] and step % NUM_RESOURCES in needed:
            path.append(step)
    return path + [COMPLETE]


def activate_before_speed(path: list[int], levels: list[int]) -> None:
    """Keep mutations productive without reordering a player's explicit path."""
    inactive = {i for i in range(NUM_RESOURCES) if not levels[i]}
    for position, step in enumerate(path):
        if not inactive or step == COMPLETE:
            break
        index = step % NUM_RESOURCES
        if index not in inactive:
            continue
        inactive.remove(index)
        if step >= NUM_RESOURCES:
            # The first level costs less than Speed and starts production.
            # Swap with a later level if the mutation left one in the plan.
            if index in path:
                path[path.index(index)] = step
            path[position] = index


def busy_windows(input_data: OptimizerInput) -> list[tuple[float, float]]:
    periods = input_data.busy_times + (input_data.calendar.intervals if input_data.calendar else [])
    ranges = []
    for period in sorted(periods, key=lambda item: item.start_hour):
        start, end = round(period.start_hour * 3600, 6), round(period.end_hour * 3600, 6)
        if ranges and start <= ranges[-1][1]:
            ranges[-1] = (ranges[-1][0], max(ranges[-1][1], end))
        else:
            ranges.append((start, end))
    return ranges


def busy_delay(windows: list[tuple[float, float]], expected_elapsed: float) -> float:
    available = expected_elapsed
    for start, end in windows:
        if start > available:
            break
        if start <= available < end:
            available = end
    return available - expected_elapsed


class CppLocalSearchEngine(OptimizerEngine):
    def metadata(self) -> EngineMetadata:
        return EngineMetadata(
            id="cpp-local-search",
            name=f"{EVENT['name']} (C++ Local Search Compatible)",
            version="0.4.0",
            capabilities=["simulate", "optimize", "timeline", "timed-runs", "csv-path-export",
                          "checklist-replay", "absence-calendar"],
            config_schema=self.schema(),
        )

    def schema(self) -> dict:
        return {
            "runLimits": {
                "timeLimitSeconds": {"type": "number", "default": 30, "minimum": 0.1},
                "maxIterations": {"type": ["integer", "null"], "default": None, "minimum": 1},
                "seed": {"type": ["integer", "null"], "default": None},
            },
            "advancedSettings": {
                "weights": RESOURCE_KEYS,
                "busyTimes": "Array of {start_hour, end_hour}, relative to run start.",
            },
        }

    def validate(self, input_data: OptimizerInput) -> None:
        if len(input_data.current_levels) != 25:
            raise ValueError("current_levels must have 25 values")
        if len(input_data.resource_counts) != NUM_RESOURCES:
            raise ValueError("resource_counts must have 12 values")
        if input_data.unlocked_pets == 0 and (input_data.current_levels[GROWTH] > 0 or input_data.resource_counts[GROWTH] > 0):
            raise ValueError("Enter your unlocked pet count to calculate Growth")

    def simulate(self, input_data: OptimizerInput, path: list[int] | None) -> OptimizerResult:
        self.validate(input_data)
        levels = input_data.current_levels.copy()
        # All costs and reward caps use the values shown in the game. Convert
        # only when scoring so a player's bonuses don't change the weights.
        resources = input_data.resource_counts.copy()
        multipliers = resource_display_multipliers(input_data)
        rates = to_display_resources(input_data, production_rates(levels))
        caps = reward_caps(input_data)
        apply_caps(resources, rates, caps)
        remaining = float(input_data.duration_seconds)
        windows = busy_windows(input_data)
        purchases: list[Purchase] = []
        snapshots = [self._snapshot(levels, resources, rates, 0.0)]
        actual_path: list[int] = []

        # Only the event default uses absolute targets. Manual CSVs and saved
        # continuations already describe the next purchases from this state.
        if path is None:
            if all(resources[i] + rates[i] * remaining >= cap for i, cap in caps.items()):
                path = [COMPLETE]
            elif DEFAULT_STARTING_PATH:
                path = remaining_event_path(levels, resources, caps)
        steps = path if path is not None else (
            automatic_upgrade(levels, resources, rates, caps, remaining) for _ in range(500)
        )
        for upgrade_type in steps:
            if remaining <= 1e-3:
                break
            if upgrade_type < 0 or upgrade_type > COMPLETE:
                continue
            if upgrade_type == COMPLETE:
                actual_path.append(COMPLETE)
                break
            if upgrade_type >= NUM_RESOURCES and levels[upgrade_type] >= MAX_SPEED:
                continue
            index = upgrade_type % NUM_RESOURCES
            time_taken = self._perform_upgrade(
                input_data, levels, resources, rates, upgrade_type, remaining, caps.get(index), windows,
            )
            if time_taken is None:
                continue
            remaining -= time_taken
            actual_path.append(upgrade_type)
            if remaining > 0:
                rates[index] = production_rate(levels, index) * multipliers[index]
                purchases.append(
                    Purchase(
                        index=len(purchases),
                        upgrade_type=upgrade_type,
                        upgrade_name=upgrade_name(upgrade_type),
                        elapsed_seconds=input_data.duration_seconds - remaining,
                        level_after=levels[upgrade_type],
                    )
                )
            apply_caps(resources, rates, caps)
            snapshot = self._snapshot(levels, resources, rates, input_data.duration_seconds - remaining)
            if snapshot.elapsed_seconds == snapshots[-1].elapsed_seconds:
                snapshots[-1] = snapshot
            else:
                snapshots.append(snapshot)

        if remaining > 1e-3:
            for index in range(NUM_RESOURCES):
                resources[index] += rates[index] * remaining
            apply_caps(resources, rates, caps)
            snapshots.append(self._snapshot(levels, resources, rates, input_data.duration_seconds))

        score = self._score(input_data, to_internal_resources(input_data, resources))
        return OptimizerResult(
            engine_id=self.metadata().id,
            engine_version=self.metadata().version,
            score=score,
            path=actual_path,
            purchases=purchases,
            final_levels=levels,
            final_resources=resources,
            snapshots=snapshots,
            reward_caps=caps,
        )

    def optimize(
        self,
        input_data: OptimizerInput,
        limits: RunLimits,
        stop_event: Event | None = None,
        progress: ProgressCallback | None = None,
    ) -> OptimizerResult:
        started_at = time.monotonic()
        deadline = started_at + limits.time_limit_seconds
        rng = random.Random(limits.seed)
        best = self.simulate(input_data, None if input_data.uses_default_path else input_data.starting_path)
        iterations = 0
        last_progress = time.monotonic()
        last_improvement = max(0, last_progress - started_at)
        score_history = [ScoreHistoryPoint(elapsed_seconds=last_improvement, score=best.score)]
        history_interval = limits.time_limit_seconds / 300
        history_bucket = None

        def search_stats(now: float, reason=None) -> SearchStats:
            return SearchStats(
                elapsed_seconds=max(0, now - started_at),
                iterations=iterations,
                stop_reason=reason,
                score_history=score_history.copy(),
                last_improvement_elapsed_seconds=last_improvement,
            )

        best.search_stats = search_stats(last_progress)
        if progress:
            progress(best.model_copy())

        stop_reason = "iteration_limit"
        while limits.max_iterations is None or iterations < limits.max_iterations:
            if stop_event and stop_event.is_set():
                best.stopped = True
                stop_reason = "user_stop"
                break
            if not best.purchases and best.reward_caps and all(
                best.final_resources[i] >= cap for i, cap in best.reward_caps.items()
            ):
                stop_reason = "reward_caps"
                break
            if time.monotonic() >= deadline:
                stop_reason = "time_limit"
                break

            candidate_path = self._mutate_path(rng, best.path, iterations)
            activate_before_speed(candidate_path, input_data.current_levels)
            candidate = self.simulate(input_data, candidate_path)
            iterations += 1
            now = time.monotonic()
            if candidate.score > best.score:
                best = candidate
                last_improvement = max(0, now - started_at)
                point = ScoreHistoryPoint(elapsed_seconds=last_improvement, score=best.score)
                bucket = int(last_improvement / history_interval)
                if len(score_history) > 1 and bucket == history_bucket:
                    score_history[-1] = point
                else:
                    score_history.append(point)
                history_bucket = bucket
            if progress and now - last_progress >= 0.25:
                best.search_stats = search_stats(now)
                progress(best.model_copy())
                last_progress = now

        if stop_event and stop_event.is_set():
            best.stopped = True
            stop_reason = "user_stop"
        best.search_stats = search_stats(time.monotonic(), stop_reason)
        if progress:
            progress(best.model_copy())
        return best

    def timeline(self, result: OptimizerResult, t_seconds: float) -> TimelineSnapshot:
        if not result.snapshots:
            raise ValueError("Run result has no timeline snapshots")
        t_seconds = max(0.0, min(float(t_seconds), result.snapshots[-1].elapsed_seconds))
        base = result.snapshots[0]
        for snapshot in result.snapshots:
            if snapshot.elapsed_seconds <= t_seconds:
                base = snapshot
            else:
                break
        elapsed_delta = t_seconds - base.elapsed_seconds
        resources = [
            base.resources[index] + base.production_rates[index] * elapsed_delta
            for index in range(NUM_RESOURCES)
        ]
        rates = base.production_rates.copy()
        apply_caps(resources, rates, result.reward_caps)
        return TimelineSnapshot(
            elapsed_seconds=t_seconds,
            levels=base.levels.copy(),
            resources=resources,
            production_rates=rates,
        )

    def _perform_upgrade(
        self,
        input_data: OptimizerInput,
        levels: list[int],
        resources: list[float],
        rates: list[float],
        upgrade_type: int,
        remaining: float,
        cap: float | None,
        windows: list[tuple[float, float]],
    ) -> float | None:
        costs = cost_entries(upgrade_type, levels[upgrade_type])
        needed_time = wait_for_resources(costs, resources, rates)
        elapsed = input_data.duration_seconds - remaining
        needed_time = min(needed_time, remaining)
        needed_time = min(remaining, needed_time + busy_delay(windows, elapsed + needed_time))
        target = upgrade_type % NUM_RESOURCES
        # A reward may reach its limit while waiting for ingredients or a busy
        # period to end. Try the next purchase from the original state instead.
        if cap is not None and resources[target] + rates[target] * needed_time >= cap:
            return None
        for index in range(NUM_RESOURCES):
            resources[index] += rates[index] * needed_time

        if needed_time < remaining:
            for resource_idx, amount in costs:
                # Waiting for exactly the price may leave a tiny rounding error.
                resources[resource_idx] = max(0.0, resources[resource_idx] - amount)
            levels[upgrade_type] += 1
        return needed_time

    def _snapshot(
        self,
        levels: list[int],
        resources: list[float],
        rates: list[float],
        elapsed: float,
    ) -> TimelineSnapshot:
        return TimelineSnapshot(
            elapsed_seconds=elapsed,
            levels=levels.copy(),
            resources=resources.copy(),
            production_rates=rates.copy(),
        )

    def _score(self, input_data: OptimizerInput, resources: list[float]) -> float:
        score = sum(value * 1e-15 for value in resources)
        weights = input_data.weights
        score += resources[CURRENCY] * weights.get("event_currency", 100e-5)
        score += resources[FREE_EXP] * weights.get("free_exp", 6e-5)
        score += resources[PET_STONES] * weights.get("pet_stones", 3.5e-5)
        score += resources[RESEARCH] * weights.get("research_points", 2e-5)
        score += resources[GROWTH] * weights.get("growth", 8e-5)
        return score

    def _random_path(self, rng: random.Random, length: int) -> list[int]:
        path = [rng.randrange(NUM_UPGRADES) for _ in range(min(int(length), 400))]
        path.append(COMPLETE)
        return path

    def _mutate_path(self, rng: random.Random, path: list[int], iteration: int) -> list[int]:
        candidate = path.copy()
        if not candidate:
            return self._random_path(rng, 24)
        if candidate[-1] != COMPLETE:
            candidate.append(COMPLETE)
        body_len = max(1, len(candidate) - 1)
        strategy = iteration % 100
        if strategy < 20:
            candidate.insert(rng.randrange(body_len + 1), rng.randrange(NUM_UPGRADES))
        elif strategy < 40 and body_len > 1:
            del candidate[rng.randrange(body_len)]
        elif strategy < 65:
            candidate[rng.randrange(body_len)] = rng.randrange(NUM_UPGRADES)
        elif strategy < 90 and body_len > 1:
            a, b = rng.sample(range(body_len), 2)
            candidate[a], candidate[b] = candidate[b], candidate[a]
        elif body_len > 3:
            start = rng.randrange(0, body_len - 2)
            end = rng.randrange(start + 2, body_len)
            item = candidate.pop(start)
            candidate.insert(end, item)
        return candidate
