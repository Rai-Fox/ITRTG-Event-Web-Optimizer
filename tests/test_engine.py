"""Event prices, resource accounting and purchase timing."""

import pytest

from itrtg_web.engines.cpp_local_search import cost_entries, production_rate
from itrtg_web.models import BusyTime, OptimizerInput, OptimizerResult


def test_christmas_defaults_and_upgrade_prices_follow_the_event_rules(engine):
    game_input = OptimizerInput()
    expected_prices = {
        "Glove": (["Sock"], 200, 500),
        "Sock": (["Sock"], 800, 250),
        "Hat": (["Sock"], 200, 500),
        "Mantle": (["Glove", "Sock"], 150, 375),
        "Flower": (["Sock"], 200, 500),
        "Sphere": (["Sock", "Hat"], 150, 375),
        "Free Exp": (["Mantle"], 500, 1250),
        "Dress": (["Sock", "Flower"], 150, 375),
        "Pet Stones": (["Sphere"], 500, 1250),
        "Research Points": (["Mantle", "Flower"], 250, 625),
        "Present": (["Mantle", "Flower", "Sphere"], 300, 750),
        "Growth": (["Sphere", "Dress"], 250, 625),
    }

    metadata = engine.metadata()
    assert metadata.name.startswith("Christmas 2026")
    assert metadata.version != "0.3.0"
    labels = metadata.resource_labels
    assert labels == list(expected_prices)
    assert game_input.duration_seconds == 14 * 86400
    assert game_input.current_levels == [0, 1] + [0] * 23
    assert game_input.resource_counts == [0, 500000] + [0] * 10
    for index, (ingredients, level, speed) in enumerate(expected_prices.values()):
        for upgrade, price in [(index, level), (index + 12, speed)]:
            costs = cost_entries(upgrade, game_input.current_levels[upgrade])
            assert {labels[i]: amount for i, amount in costs} == dict.fromkeys(ingredients, price)
    # Level and Speed prices both keep growing cubically after the first upgrade.
    assert cost_entries(0, 2) == [(1, 5400)]
    assert cost_entries(12, 2) == [(1, 13500)]


def test_christmas_production_cycles_and_speed():
    seconds = [3, 1, 3, 5, 5, 5, 2500, 5, 1200, 1200, 5000, 1800]
    for speed in [0, 1, 10]:
        levels = [2] * 12 + [speed] * 12 + [0]
        for index, cycle in enumerate(seconds):
            assert production_rate(levels, index) == pytest.approx(2 / (cycle * 0.8**speed))


def test_starting_stock_can_buy_sock_and_open_the_present_recipe(engine):
    game_input = OptimizerInput()
    result = engine.simulate(game_input, [1, 13, 0, 2, 4, 3, 5, 10, 24])
    assert [purchase.upgrade_name for purchase in result.purchases] == [
        "Sock Level", "Sock Speed", "Glove Level", "Hat Level", "Flower Level",
        "Mantle Level", "Sphere Level", "Present Level",
    ]
    assert [purchase.elapsed_seconds for purchase in result.purchases] == pytest.approx(
        [0, 0, 0, 0, 0, 450, 450, 1950]
    )
    assert result.snapshots[0].resources[1] == 500000 - 800 - 250 - 3 * 200
    assert result.final_resources[10] == pytest.approx((14 * 86400 - 1950) / 5000)
    assert game_input == OptimizerInput()


def test_purchases_wait_for_resources_then_use_the_new_speed(engine, game_input):
    game_input.duration_seconds = 900
    game_input.resource_counts[1] = 0

    result = engine.simulate(game_input, [0, 12, 24])
    forecast = engine.timeline(result, 800)

    purchase_times = [purchase.elapsed_seconds for purchase in result.purchases]
    assert purchase_times == pytest.approx([200, 700])
    assert result.final_levels[0] == result.final_levels[12] == 1
    assert result.final_resources[0] == pytest.approx(250)
    assert result.final_resources[1] == pytest.approx(200)
    assert forecast.resources[0] == pytest.approx(625 / 3)
    assert forecast.resources[1] == pytest.approx(100)
    assert forecast.production_rates[0] == pytest.approx(5 / 12)
    assert game_input.current_levels[0] == game_input.current_levels[12] == 0


@pytest.mark.parametrize(
    "upgrade, duration",
    [
        pytest.param(0, 200, id="affordable-only-at-event-end"),
        pytest.param(3, 3600, id="required-resource-has-no-producer"),
    ],
)
def test_unavailable_purchases_do_not_spend_resources(
    engine, game_input, upgrade, duration
):
    game_input.duration_seconds = duration
    game_input.resource_counts[1] = 0

    result = engine.simulate(game_input, [upgrade, 24])

    assert result.purchases == []
    assert result.final_levels == game_input.current_levels
    assert result.final_resources[1] == pytest.approx(duration)
    assert result.snapshots[-1].elapsed_seconds == duration


def test_forecast_includes_every_instant_purchase(engine, game_input):
    game_input.resource_counts[1] = 1000

    result = engine.simulate(game_input, [0, 2, 24])
    start = engine.timeline(result, 0)
    one_second_later = engine.timeline(result, 1)

    assert [purchase.elapsed_seconds for purchase in result.purchases] == [0, 0]
    assert start.levels[0] == start.levels[2] == 1
    assert start.resources[1] == 600
    assert one_second_later.resources[:3] == pytest.approx([1 / 3, 601, 1 / 3])
    assert game_input.resource_counts[1] == 1000


def test_busy_periods_delay_purchases_but_keep_producing(engine, game_input):
    game_input.duration_seconds = 3 * 3600
    game_input.resource_counts[1] = 0
    game_input.busy_times = [
        BusyTime(start_hour=1, end_hour=2),
        BusyTime(start_hour=0.5, end_hour=1.5),
        BusyTime(start_hour=0, end_hour=0.5),
    ]

    result = engine.simulate(game_input, [0, 24])

    assert result.purchases[0].elapsed_seconds == 2 * 3600
    assert result.final_resources[0] == pytest.approx(1200)
    assert result.final_resources[1] == pytest.approx(10600)


def test_special_rewards_use_game_visible_units(engine, game_input):
    game_input.duration_seconds = 10
    game_input.dungeon_levels = 5
    game_input.adventure_level = 150
    game_input.unlocked_pets = 50
    game_input.current_levels = [0] * 25
    for resource in (6, 9, 11):
        game_input.current_levels[resource] = 1
    game_input.resource_counts[6] = 10100
    game_input.resource_counts[9] = 200
    game_input.resource_counts[11] = 50

    result = engine.simulate(game_input, [24])

    assert result.snapshots[0].resources == pytest.approx(game_input.resource_counts)
    assert result.snapshots[0].production_rates[6] == pytest.approx(101 / 2500)
    assert result.snapshots[0].production_rates[9] == pytest.approx(2 / 1200)
    assert result.snapshots[0].production_rates[11] == pytest.approx(0.5 / 1800)
    assert result.final_resources[6] == pytest.approx(10100 + 10 * 101 / 2500)
    assert result.final_resources[9] == pytest.approx(200 + 10 * 2 / 1200)
    assert result.final_resources[11] == pytest.approx(50 + 10 * 0.5 / 1800)


def test_score_applies_reward_weights_and_the_present_cap(engine, game_input):
    game_input.current_levels = [0] * 25
    game_input.dungeon_levels = 5
    game_input.adventure_level = 150
    game_input.unlocked_pets = 50
    game_input.resource_counts[6] = 10100
    game_input.resource_counts[8] = 40
    game_input.resource_counts[9] = 200
    game_input.resource_counts[10] = 11000
    game_input.resource_counts[11] = 50
    game_input.weights = {
        "event_currency": 1,
        "free_exp": 2,
        "pet_stones": 3,
        "research_points": 4,
        "growth": 5,
    }

    result = engine.simulate(game_input, [24])

    # Weights use internal units. The game stops awarding Presents at 10,000.
    expected_score = 10000 + 100 * 2 + 40 * 3 + 100 * 4 + 100 * 5
    assert result.score == pytest.approx(expected_score)
    assert result.final_resources[10] == 10000


def test_reward_caps_apply_in_visible_units_during_and_after_a_saved_forecast(engine):
    data = OptimizerInput(unlocked_pets=50, dungeon_levels=500, adventure_level=150, duration_seconds=20000)
    caps = {6: 1_000_000_000, 8: 300_000, 9: 1_500_000, 10: 10_000, 11: 150_000}
    for index, cap in caps.items():
        data.current_levels[index] = 1
        data.resource_counts[index] = cap - 1
    plan = engine.simulate(data, [24])
    restored = OptimizerResult.model_validate_json(plan.model_dump_json())
    assert restored.reward_caps == caps
    early = engine.timeline(restored, 1)
    later = engine.timeline(restored, 10000)
    for index, cap in caps.items():
        assert early.resources[index] < cap
        assert early.production_rates[index] > 0
        assert later.resources[index] == restored.final_resources[index] == cap
        assert later.production_rates[index] == restored.snapshots[-1].production_rates[index] == 0


def test_capped_present_needs_no_more_upgrades(engine, game_input):
    game_input.resource_counts[3:6] = [3000] * 3
    game_input.resource_counts[10] = 10000
    result = engine.simulate(game_input, [10, 22, 24])
    assert result.purchases == []
    assert result.final_resources[3:6] == [3000] * 3
    assert result.final_resources[10] == 10000


@pytest.mark.parametrize("busy", [False, True], ids=["waiting-for-materials", "busy"])
def test_present_caps_before_purchase_and_leaves_materials_available(engine, busy):
    data = OptimizerInput(duration_seconds=20000)
    data.current_levels[3:6] = [1] * 3
    data.current_levels[10] = 1
    data.resource_counts[10] = 9999
    if busy:
        data.resource_counts[3:6] = [3000] * 3
        data.busy_times = [BusyTime(start_hour=0, end_hour=2)]

    # Present fills in 5,000 s. Its next level becomes available after 12,000 s
    # of production or after 7,200 s away with enough ingredients on hand.
    result = engine.simulate(data, [10, 0, 24])
    assert result.path == [0, 24]
    assert result.purchases[0].elapsed_seconds == (7200 if busy else 0)
    assert result.final_resources[3:6] == pytest.approx([7000 if busy else 4000] * 3)
    assert result.final_resources[10] == 10000
