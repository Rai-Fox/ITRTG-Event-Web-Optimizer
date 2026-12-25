from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationInfo, ValidatorFunctionWrapHandler, field_validator, model_validator


EVENT = json.loads(Path(__file__).with_name("event.json").read_text(encoding="utf-8"))
RESOURCES = EVENT["resources"]
RESOURCE_KEYS = [item["key"] for item in RESOURCES]
RESOURCE_LABELS = [item["label"] for item in RESOURCES]
INITIAL_LEVELS = [item.get("initial_level", 0) for item in RESOURCES] + [0] * (len(RESOURCES) + 1)


def matching_path(labels: list[str], preset: dict = EVENT) -> list[int]:
    """Translate the two banks of Level/Speed codes by resource name."""
    names = preset.get("starting_path_resources", [])
    path = preset.get("starting_path", [])
    size = len(labels)
    if size != 12 or len(names) != size or len(set(labels)) != size or set(names) != set(labels):
        return []
    if not path or path[-1] != size * 2 or any(
        type(step) is not int or not 0 <= step < size * 2 for step in path[:-1]
    ):
        return []
    positions = [labels.index(name) for name in names]
    return [positions[step % size] + (step // size) * size for step in path[:-1]] + [size * 2]


DEFAULT_STARTING_PATH = matching_path(RESOURCE_LABELS)


class EngineMetadata(BaseModel):
    id: str
    name: str
    version: str
    capabilities: list[str]
    resource_labels: list[str] = Field(default_factory=lambda: RESOURCE_LABELS.copy())
    config_schema: dict[str, Any]


class BusyTime(BaseModel):
    start_hour: float = Field(ge=0)
    end_hour: float = Field(ge=0)

    @model_validator(mode="after")
    def validate_interval(self):
        if self.end_hour <= self.start_hour:
            raise ValueError("A busy period must end after it starts")
        return self


class AbsenceRule(BaseModel):
    days: list[int] = Field(default_factory=list, max_length=7)
    date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    start: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")

    @model_validator(mode="after")
    def validate_rule(self):
        if self.start == self.end or bool(self.date) == bool(self.days):
            raise ValueError("Choose weekdays or a date and two different times")
        if any(day < 0 or day > 6 for day in self.days):
            raise ValueError("Invalid weekday")
        if self.date:
            datetime.strptime(self.date, "%Y-%m-%d")
        return self


class AbsenceCalendar(BaseModel):
    time_zone: str = Field(min_length=1, max_length=120)
    rules: list[AbsenceRule]
    # Snapshots keep the exact local-time intervals used by this run.
    intervals: list[BusyTime] = Field(default_factory=list)


class RunLimits(BaseModel):
    time_limit_seconds: float = Field(default=30.0, ge=0.1, le=3600)
    max_iterations: int | None = Field(default=None, ge=1, le=5000000)
    seed: int | None = None


class OptimizerInput(BaseModel):
    duration_seconds: int = Field(default=EVENT["duration_days"] * 86400, gt=0)
    current_levels: list[int] = Field(default_factory=INITIAL_LEVELS.copy)
    resource_counts: list[float] = Field(
        default_factory=lambda: [float(item.get("initial_count", 0)) for item in RESOURCES],
        description="Game-visible resource values.",
    )
    unlocked_pets: int = Field(default=1, ge=1)
    dungeon_levels: int = Field(default=1, ge=1)
    adventure_level: int = Field(default=1, ge=1)
    weights: dict[str, float] = Field(default_factory=lambda: {
        "event_currency": 100e-5,
        "free_exp": 6e-5,
        "pet_stones": 3.5e-5,
        "research_points": 2e-5,
        "growth": 8e-5,
    })
    busy_times: list[BusyTime] = Field(default_factory=list)
    calendar: AbsenceCalendar | None = None
    starting_path: list[int] = Field(default_factory=DEFAULT_STARTING_PATH.copy)

    @field_validator("unlocked_pets", "dungeon_levels", "adventure_level", mode="wrap")
    @classmethod
    def player_setting(cls, value: Any, validate: ValidatorFunctionWrapHandler, info: ValidationInfo) -> int:
        # Older drafts and clients used zero for unset stats. Preserve it only
        # when reading a past run, whose score was calculated without Growth.
        if value in (0, "0"):
            return 0 if (info.context or {}).get("saved_run") else 1
        return validate(value)

    @property
    def uses_default_path(self) -> bool:
        # Older drafts and clients send [] when there is no manual CSV.
        return (not self.starting_path or self.starting_path == DEFAULT_STARTING_PATH
                or self.starting_path == EVENT.get("starting_path"))

    @field_validator("current_levels")
    @classmethod
    def validate_levels(cls, value: list[int]) -> list[int]:
        if len(value) != 25:
            raise ValueError("current_levels must contain 25 values")
        return value

    @field_validator("resource_counts")
    @classmethod
    def validate_counts(cls, value: list[float]) -> list[float]:
        if len(value) != 12:
            raise ValueError("resource_counts must contain 12 values")
        return value


class Purchase(BaseModel):
    index: int
    upgrade_type: int
    upgrade_name: str
    elapsed_seconds: float
    level_after: int


class TimelineSnapshot(BaseModel):
    elapsed_seconds: float
    levels: list[int]
    resources: list[float]
    production_rates: list[float]


class PurchaseMark(BaseModel):
    index: int = Field(ge=0)
    elapsed_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class ProgressPlayerStats(BaseModel):
    unlocked_pets: int = Field(ge=1)
    dungeon_levels: int = Field(ge=1)
    adventure_level: int = Field(ge=1)


class ProgressRequest(BaseModel):
    elapsed_seconds: int = Field(ge=0)
    completed: list[PurchaseMark]
    player_stats: ProgressPlayerStats | None = None


class ProgressEstimate(BaseModel):
    elapsed_seconds: int
    levels: list[int]
    resources: list[float]
    uncertain_resources: list[int]
    estimated_times: int
    next_group_at: float | None = None


class ScoreHistoryPoint(BaseModel):
    elapsed_seconds: float = Field(ge=0)
    score: float
    segment_start: bool = False


class SearchStats(BaseModel):
    elapsed_seconds: float = Field(ge=0)
    elapsed_seconds_offset: float = Field(default=0, ge=0)
    iterations: int = Field(ge=0)
    stop_reason: Literal["time_limit", "iteration_limit", "user_stop", "reward_caps"] | None = None
    score_history: list[ScoreHistoryPoint] = Field(default_factory=list)
    last_improvement_elapsed_seconds: float | None = Field(default=None, ge=0)


class OptimizerResult(BaseModel):
    engine_id: str
    engine_version: str
    score: float
    path: list[int]
    purchases: list[Purchase]
    final_levels: list[int]
    final_resources: list[float]
    snapshots: list[TimelineSnapshot]
    # Keep historical forecasts independent of changes to the current event.
    reward_caps: dict[int, float] = Field(default_factory=dict)
    stopped: bool = False
    search_stats: SearchStats | None = None


class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    engine_id: str = "cpp-local-search"
    input: OptimizerInput = Field(default_factory=OptimizerInput)
    limits: RunLimits | None = None


class Profile(ProfileIn):
    id: int
    engine_version: str


class ProfilePage(BaseModel):
    items: list[Profile]
    total: int
    page: int
    page_size: int


class RunCreate(BaseModel):
    profile_id: int | None = None
    parent_run_id: int | None = Field(default=None, ge=1)
    engine_id: str = "cpp-local-search"
    input: OptimizerInput
    limits: RunLimits = Field(default_factory=RunLimits)


class SimulateRequest(BaseModel):
    input: OptimizerInput
    path: list[int]


class RunRecord(BaseModel):
    id: int
    profile_id: int | None
    parent_run_id: int | None = None
    engine_id: str
    engine_version: str
    status: Literal["queued", "running", "completed", "stopped", "failed", "interrupted"]
    score: float | None = None
    input: OptimizerInput
    limits: RunLimits | None = None
    result: OptimizerResult | None = None
    error: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class RunPage(BaseModel):
    items: list[RunRecord]
    total: int
    page: int
    page_size: int


class OcrParseResult(BaseModel):
    detected_event: str | None = None
    levels: list[int | None] = Field(min_length=12, max_length=12)
    speeds: list[int | None] = Field(min_length=12, max_length=12)
    counts: list[int | None] = Field(min_length=12, max_length=12)
    duration_seconds: int | None = Field(default=None, ge=0)
    warnings: list[str] = Field(default_factory=list)
    complete: bool = False
