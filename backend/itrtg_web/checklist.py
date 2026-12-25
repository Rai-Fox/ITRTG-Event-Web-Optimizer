"""Estimate a live game state from a saved plan and user-confirmed purchases."""

from collections import defaultdict

from itrtg_web.engines.cpp_local_search import (
    NUM_RESOURCES, apply_caps, busy_delay, busy_windows, cost_entries, production_rate, wait_for_resources,
    production_rates, resource_display_multipliers, reward_caps, to_display_resources,
)
from itrtg_web.models import OptimizerInput, ProgressEstimate, ProgressRequest, Purchase


def next_group_time(
    data: OptimizerInput, purchases: list[Purchase], elapsed: int, levels: list[int],
    resources: list[float], rates: list[float],
) -> float | None:
    """Earliest time when the entire next displayed batch is affordable together."""
    totals = defaultdict(float)
    planned = None
    for purchase in purchases:
        step = purchase.upgrade_type
        if levels[step] >= purchase.level_after:
            continue
        if planned is None:
            planned = purchase.elapsed_seconds
        if purchase.elapsed_seconds - planned > 1e-6:
            break
        for index, price in cost_entries(step, purchase.level_after - 1):
            totals[index] += price
    if not totals:
        return None
    ready = elapsed + wait_for_resources(list(totals.items()), resources, rates)
    if ready >= data.duration_seconds:
        return None
    ready += busy_delay(busy_windows(data), ready)
    return ready if ready < data.duration_seconds else None


def estimate_progress(
    data: OptimizerInput, purchases: list[Purchase], progress: ProgressRequest,
) -> ProgressEstimate:
    if progress.player_stats is not None:
        # Use the corrected multipliers and Growth cap without editing history.
        data = data.model_copy(update=progress.player_stats.model_dump())
    if progress.elapsed_seconds > data.duration_seconds:
        raise ValueError("The plan has already ended.")
    marks = {entry.index: entry.elapsed_seconds for entry in progress.completed}
    if len(marks) != len(progress.completed) or not marks.keys() <= {p.index for p in purchases}:
        raise ValueError("These checkmarks do not belong to this plan.")
    if any(t is not None and t > progress.elapsed_seconds for t in marks.values()):
        raise ValueError("A purchase cannot be in the future.")

    # Older checklists only recorded indices. A later level implies all earlier
    # levels of that same stat, independent of other purchases in the plan.
    events = []
    next_time = {}
    estimated = 0
    for purchase in reversed(purchases):
        step = purchase.upgrade_type
        if purchase.index not in marks and step not in next_time:
            continue
        latest = next_time.get(step, progress.elapsed_seconds)
        at = marks.get(purchase.index)
        if at is None:
            at = min(latest, purchase.elapsed_seconds)
            estimated += 1
        if at > latest:
            raise ValueError("Purchase times for the same upgrade must follow level order.")
        events.append((at, purchase.index, purchase))
        next_time[step] = at

    levels = data.current_levels.copy()
    resources = data.resource_counts.copy()
    rates = to_display_resources(data, production_rates(levels))
    multipliers = resource_display_multipliers(data)
    caps = reward_caps(data)
    uncertain = set()
    elapsed = 0.0

    def advance(until: float) -> None:
        nonlocal elapsed
        for index, rate in enumerate(rates):
            resources[index] += rate * (until - elapsed)
        apply_caps(resources, rates, caps)
        elapsed = until

    # Player actions are facts, including actions taken during scheduled absences.
    for at, _, purchase in sorted(events):
        advance(at)
        step = purchase.upgrade_type
        if not 0 <= step < 2 * NUM_RESOURCES or levels[step] + 1 != purchase.level_after:
            raise ValueError("These checkmarks do not belong to this plan.")
        for ingredient, cost in cost_entries(step, levels[step]):
            if resources[ingredient] + 1e-6 < cost:
                uncertain.add(ingredient)
            resources[ingredient] = max(0.0, resources[ingredient] - cost)
        levels[step] += 1
        target = step % NUM_RESOURCES
        rates[target] = production_rate(levels, target) * multipliers[target]
    advance(progress.elapsed_seconds)
    return ProgressEstimate(
        elapsed_seconds=progress.elapsed_seconds,
        levels=levels, resources=resources,
        uncertain_resources=sorted(uncertain), estimated_times=estimated,
        next_group_at=None if uncertain else next_group_time(
            data, purchases, progress.elapsed_seconds, levels, resources, rates,
        ),
    )
