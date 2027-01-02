"""API와 실행기가 공유하는 Data Workspace 입력 계약."""

from datetime import datetime
from typing import Annotated, Literal, NotRequired
from unicodedata import category

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictInt,
    StrictStr,
    StringConstraints,
    computed_field,
    field_validator,
    model_validator,
)
from typing_extensions import TypedDict

from .analysis_topics import topic
from .feature_metadata import FeatureMetadata, FeatureMetadataMap, feature_metadata
from .ml_capabilities import (
    ExplanationMethod,
    explanation_methods,
    playground_input_kind,
    playground_supported,
)
from .ml_if_config import (
    DEFAULT_IF_CONFIG,
    IF_MAX_ESTIMATORS,
    IF_MAX_RANDOM_STATE,
    IsolationForestConfig,
)
from .ml_input import MAX_PLAYGROUND_FEATURES
from .ml_outputs import ImportedModelAlgorithm, revision_output_contract
from .mlflow_registry import REGISTRY_PREFIXES
from .model_use import use_blocked


class Step(BaseModel):
    """검증 및 직렬화가 가능한 피처 변환 단계."""

    op: Literal[
        "select", "filter_not_null", "fill_null", "null_non_finite", "cast", "rename", "lag", "rolling_mean",
    ]
    column: str | None = None
    columns: list[str] | None = None
    value: int | float | str | bool | None = None
    dtype: Literal["String", "Int64", "Float64", "Boolean", "Date", "Datetime"] | None = None
    window: int = Field(default=3, ge=2, le=1000)
    periods: int = Field(default=1, ge=1, le=1000)
    alias: str | None = None

    @model_validator(mode="after")
    def validate_step(self):
        if self.op == "select":
            if not self.columns or len(set(self.columns)) != len(self.columns):
                raise ValueError("select requires distinct columns")
        elif not self.column:
            raise ValueError(f"{self.op} requires a column")
        if self.op == "fill_null" and self.value is None:
            raise ValueError("fill_null requires a value")
        if self.op == "cast" and self.dtype is None:
            raise ValueError("cast requires a dtype")
        # rename은 alias를 새 컬럼 이름으로 쓴다. 값·자료형은 바꾸지 않는다.
        if self.op == "rename" and (not self.alias or not self.alias.strip()):
            raise ValueError("rename requires a new column name in alias")
        if self.op == "rename" and self.alias == self.column:
            raise ValueError("rename requires a different column name")
        return self


class Transform(BaseModel):
    """기존 변환 단계 또는 단독 불변 관측치 UUID 발급 작업."""

    steps: list[Step] = Field(default_factory=list, max_length=30)
    order_by: str | None = None
    group_by: list[str] = Field(default_factory=list, max_length=4)
    observation_id_column: str | None = Field(default=None, min_length=1, max_length=256)

    @model_validator(mode="after")
    def validate_grouping(self):
        if len(set(self.group_by)) != len(self.group_by):
            raise ValueError("group_by columns must be distinct")
        if self.order_by and self.order_by in self.group_by:
            raise ValueError("order_by must not also be a group_by column")
        if self.observation_id_column is not None:
            if self.steps or self.order_by or self.group_by:
                raise ValueError("Observation identity materialization must be a standalone transform")
        elif not self.steps:
            raise ValueError("Transform requires steps unless materializing observation IDs")
        return self


class ProblemOut(BaseModel):
    """오류 응답 공통 계약. detail은 안전한 메시지 또는 입력 검증 위치를 담는다."""

    type: str
    title: str
    status: int
    detail: object
    code: str
    category: str
    request_id: str
    instance: str
    retry_policy: str


class HealthOut(BaseModel):
    """API 프로세스가 HTTP 요청에 응답하는지 나타낸다."""

    status: Literal["ok"]


class ReadyServicesOut(BaseModel):
    """API가 요청을 처리하는 데 반드시 필요한 저장소. 하나라도 없으면 API 전체가 준비되지 않았다."""

    database: Literal["ready", "unavailable"]
    storage: Literal["ready", "unavailable"]


class ReadyFeaturesOut(BaseModel):
    """API와 따로 실행되는 기능의 상태. 하나가 멈춰도 API와 다른 기능은 계속 동작한다."""

    job_execution: Literal["ready", "unavailable"] = Field(description="비동기 Job을 실행하는 Worker")
    online_serving: Literal["ready", "unavailable", "not_configured"] = Field(
        description="온라인 추론을 실행하는 서빙 Runtime 연결")


class ReadyOut(BaseModel):
    """준비 상태. unavailable은 API 전체 장애(503), degraded는 일부 기능 장애(200)다.

    실패 시에도 동일한 JSON 구조를 반환한다.
    """

    status: Literal["ready", "degraded", "unavailable"]
    services: ReadyServicesOut
    features: ReadyFeaturesOut


class AuthMeOut(BaseModel):
    """인증 신원의 공개 계약. 토큰 내용은 반환하지 않는다."""

    actor_id: str
    actor_type: Literal["human", "service"]
    roles: list[str]
    capabilities: list[str]
    mode: Literal["development", "token"]


class BrandingSettingsOut(BaseModel):
    """인증 이전에도 노출할 수 있는 제품 표시 브랜드. 기술 식별자와 별개다."""

    brand_name: str = Field(min_length=1, max_length=48)


class BrandingSettingsUpdate(BaseModel):
    """관리자만 변경할 수 있는 표시 브랜드."""

    brand_name: str = Field(min_length=1, max_length=48)

    @model_validator(mode="after")
    def validate_name(self) -> "BrandingSettingsUpdate":
        self.brand_name = self.brand_name.strip()
        if not self.brand_name or any(category(char) in {"Cc", "Cf", "Cs"} for char in self.brand_name):
            raise ValueError("Invalid brand name")
        return self


class InstanceSettingsOut(BaseModel):
    """공통 플랫폼의 표시 전용 설정. 인증·배포 환경과 별개의 계약."""

    display_name: str = Field(min_length=1, max_length=48)


class InstanceSettingsUpdate(BaseModel):
    """관리자만 변경하는 표시명. 내부 플랫폼·리소스 식별자가 아니다."""

    display_name: str = Field(min_length=1, max_length=48)

    @model_validator(mode="after")
    def validate_name(self) -> "InstanceSettingsUpdate":
        self.display_name = self.display_name.strip()
        if not self.display_name or any(ord(char) < 32 for char in self.display_name):
            raise ValueError("Invalid instance display name")
        return self


class AuditEventOut(BaseModel):
    """감사 저장소의 노출 가능한 정제 기록."""

    id: str
    at: str
    actor_id: str
    actor_type: str
    action: str
    resource_type: str
    resource_id: str | None
    decision: str
    outcome: str
    reason: str | None
    request_id: str | None


class DiagnosticAttemptOut(BaseModel):
    id: str
    status: str
    error_code: str | None
    failure_stage: str | None
    failure_category: str | None
    exception_type: str | None


class JobDiagnosticsOut(BaseModel):
    job_id: str
    request_id: str | None
    status: str
    error_code: str | None
    failure_stage: str | None
    failure_category: str | None
    exception_type: str | None
    attempts: list[DiagnosticAttemptOut]


class StoragePolicyOut(BaseModel):
    """서버의 유효 보존 정책과 값의 출처."""

    values: dict[str, int]
    sources: dict[str, str]
    automatic_deletion: bool
    mode: Literal["observation_only"]


class StorageObjectOut(BaseModel):
    location: str
    size_bytes: int
    modified_at: str
    status: Literal["protected", "waiting", "candidate", "unknown"]
    reason: str


class StorageInspectionOut(BaseModel):
    scope: Literal["datasets/", "results/"]
    inspected_at: str
    items: list[StorageObjectOut]
    counts: dict[str, int]
    next_cursor: str | None = None
    policy: StoragePolicyOut
    deletion_enabled: bool


class IcebergReferenceOut(BaseModel):
    dataset_id: str
    table_name: str
    snapshot_id: str
    status: Literal["retained", "available_unprotected", "missing", "unknown"]
    reason: str


class ExplorationSpec(BaseModel):
    column: str = Field(min_length=1, max_length=256)
    metric: Literal["count", "null_count", "mean", "min", "max"]
    group_by: str | None = Field(default=None, max_length=256)


class ExplorationJobRequest(BaseModel):
    dataset_id: str
    exploration: ExplorationSpec


class IsolationForestParameters(BaseModel):
    """첫 모델의 허용 하이퍼파라미터를 입력 계약으로 고정한다."""

    n_estimators: int = Field(default=DEFAULT_IF_CONFIG.n_estimators, strict=True, ge=1, le=IF_MAX_ESTIMATORS)
    max_samples: int | float | Literal["auto"] = DEFAULT_IF_CONFIG.max_samples
    max_features: int | float = DEFAULT_IF_CONFIG.max_features
    bootstrap: bool = Field(default=DEFAULT_IF_CONFIG.bootstrap, strict=True)
    random_state: int = Field(default=DEFAULT_IF_CONFIG.random_state, strict=True, ge=0, le=IF_MAX_RANDOM_STATE)

    @field_validator("max_samples", "max_features", mode="before")
    @classmethod
    def ensure_numeric_parameter(cls, value: object, info) -> object:
        """문자열·bool을 숫자로 묵시 변환하지 않고 요청자에게 수정하게 한다."""
        if info.field_name == "max_samples" and value == "auto":
            return value
        if type(value) not in (int, float):
            raise ValueError("Parameter must be a number or supported keyword")
        return value

    @model_validator(mode="after")
    def model_parameters(self):
        IsolationForestConfig(**self.model_dump())
        return self


class MLPolicyRequest(BaseModel):
    scoring_result_id: str
    mode: Literal["fixed", "quantile"]
    threshold: float | None = Field(default=None, strict=True)
    alert_fraction: float | None = Field(default=None, strict=True)

    @model_validator(mode="after")
    def validate_policy(self):
        import math

        if self.mode == "fixed":
            if self.threshold is None or not math.isfinite(self.threshold):
                raise ValueError("Fixed policy requires a finite threshold")
            if self.alert_fraction is not None:
                raise ValueError("Fixed policy cannot set alert_fraction")
        else:
            if self.threshold is not None:
                raise ValueError("Quantile policy cannot set a fixed threshold")
            if self.alert_fraction is None or not math.isfinite(self.alert_fraction):
                raise ValueError("Quantile policy requires alert_fraction")
            if not 0 < self.alert_fraction < 1:
                raise ValueError("Quantile alert_fraction must be between 0 and 1")
        return self


# 그룹 이름은 앞뒤 공백을 제거한 뒤 길이를 검사한다. 공백만 있는 이름은 받지 않는다.
ModelGroupTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class ModelGroupCreate(BaseModel):
    registry_key: str = Field(pattern=r"^[a-z][a-z0-9-]{0,39}$")
    title: ModelGroupTitle
    description: str = Field(default="", max_length=1000)


class ModelGroupUpdate(BaseModel):
    title: ModelGroupTitle | None = None
    description: str | None = Field(default=None, max_length=1000)
    archived: bool | None = Field(default=None, description="참이면 보관, 거짓이면 복원")


class ModelGroupOut(BaseModel):
    """소유 Actor의 목적별 모델 그룹. 이름·설명·보관은 SOS가 정본이다."""

    registry_key: str
    title: str
    description: str
    archived_at: str | None = None
    created_at: str
    updated_at: str


class ModelGroupListOut(BaseModel):
    items: list[ModelGroupOut]


class ModelArchiveOut(BaseModel):
    model_revision_id: str
    archived_at: str | None


class MLflowExportStatusOut(BaseModel):
    job_id: str
    state: Literal["Disabled", "Pending", "Sending", "Retry", "Succeeded"]
    run_id: str | None = None
    attempts: int = 0
    last_error_code: str | None = None
    retry_after: str | None = None


class MLExplanationRequest(BaseModel):
    """Scoring 행 또는 완료된 Playground Job 하나만 설명 대상으로 지정한다."""

    scoring_result_id: str | None = None
    row_index: int | None = Field(default=None, strict=True, ge=0, le=2**63 - 1)
    playground_job_id: str | None = None
    method: ExplanationMethod = Field(description="실제로 계산할 설명 방법. 의미가 달라 명시적으로 선택한다.")

    @model_validator(mode="after")
    def validate_source(self):
        if self.playground_job_id is not None:
            if self.scoring_result_id is not None or self.row_index is not None:
                raise ValueError("Playground explanation cannot specify a Scoring row")
        elif self.scoring_result_id is None or self.row_index is None:
            raise ValueError("Explanation requires a Scoring row or Playground Job")
        return self


class ExplanationResultOut(BaseModel):
    id: str
    job_id: str
    attempt_id: str
    scoring_result_id: str | None = None
    playground_job_id: str | None = None
    model_revision_id: str
    row_index: int | None = None
    method: str
    output: dict[str, object]
    created_at: str


class MLEvaluationRequest(BaseModel):
    scoring_result_id: str
    policy_revision_id: str | None = None


class DecisionPolicyRevisionOut(BaseModel):
    id: str
    job_id: str
    attempt_id: str
    scoring_result_id: str
    mode: str
    threshold: float
    alert_fraction: float | None
    decision_summary: dict[str, object]
    created_at: str


class EvaluationRevisionOut(BaseModel):
    id: str
    job_id: str
    attempt_id: str
    scoring_result_id: str
    policy_revision_id: str | None
    label_coverage: str
    decision_metrics: dict[str, object]
    ranking_metrics: dict[str, object] | None
    created_at: str


class EvaluationPolicyOut(BaseModel):
    """평가에 쓴 판정 기준의 조건. `scoring_result_id`는 기준을 만든 점수이며 평가한 점수와 다를 수 있다."""

    scoring_result_id: str
    mode: str
    threshold: float
    alert_fraction: float | None


class ModelEvaluationOut(EvaluationRevisionOut):
    """모델의 평가 목록 항목. 무엇을 어떤 기준으로 평가했는지로 구별한다."""

    dataset_name: str = Field(description="평가한 점수를 계산한 Dataset 이름")
    policy: EvaluationPolicyOut | None = Field(description="판정 기준 없이 순위만 평가했으면 null")


class ModelEvaluationPageOut(BaseModel):
    items: list[ModelEvaluationOut]
    next_cursor: str | None = None


class AnomalyPolicyReviewOut(BaseModel):
    """조회한 점수 결과에 기준을 적용했을 때의 실제 검토량."""

    score_count: int
    predicted_anomalies: int
    alert_rate: float


class ClassificationPolicyReviewOut(BaseModel):
    score_count: int
    predicted_positive: int
    alert_rate: float


PolicyReviewOut = AnomalyPolicyReviewOut | ClassificationPolicyReviewOut


class PolicyCalibrationSourceOut(BaseModel):
    """기준을 산정한 분석의 데이터 문맥. 이름은 Dataset 열람 권한에 따른다."""

    dataset_id: str
    dataset_name: str | None
    dataset_version: str
    created_at: str
    row_count: int


class AppliedPolicyOut(BaseModel):
    """한 점수 결과에 적용한 판정 기준.

    `policy.scoring_result_id`는 기준을 만든 점수 결과이며 조회한 결과와 다를 수 있다. 그때
    `policy.decision_summary`는 기준을 만든 점수의 집계이고, 조회한 점수의 검토량은 `review`다.
    `evaluation`은 조회한 점수에서 이 기준을 평가한 최신 판본이며 평가하지 않았으면 null이다.
    """

    policy: DecisionPolicyRevisionOut
    source: PolicyCalibrationSourceOut | None = None
    review: PolicyReviewOut
    evaluation: EvaluationRevisionOut | None


class AppliedPolicyPageOut(BaseModel):
    items: list[AppliedPolicyOut]
    next_cursor: str | None = None


class ReusablePolicyOut(BaseModel):
    """현재 분석에 적용 가능한 기준. 과거 산정량과 현재 적용 결과를 섞지 않는다."""

    policy: DecisionPolicyRevisionOut
    source: PolicyCalibrationSourceOut
    target_review: PolicyReviewOut | None
    evaluation_id: str | None


class ReusablePolicyPageOut(BaseModel):
    items: list[ReusablePolicyOut]
    next_cursor: str | None = None


class MLTemporalSplitSpec(BaseModel):
    """시간순 Train/Calibration/Test 경계. Train 이외 구간은 학습에 사용하지 않는다."""

    timestamp_column: str = Field(min_length=1, max_length=256)
    train_end: datetime
    calibration_end: datetime

    @model_validator(mode="after")
    def validate_boundaries(self):
        if (
            self.train_end.tzinfo is None
            or self.calibration_end.tzinfo is None
            or self.train_end.utcoffset() is None
            or self.calibration_end.utcoffset() is None
            or self.train_end >= self.calibration_end
        ):
            raise ValueError("Temporal boundaries must be ordered and timezone-aware")
        return self


class MLScoringTemporalScope(MLTemporalSplitSpec):
    """학습한 UTC 분할 정의의 Calibration 또는 Test 구간만 점수화한다."""

    partition: Literal["calibration", "test"]


class MLPlaygroundRequest(BaseModel):
    """Dataset 없이 명시한 소량 관측치. Job 입력으로 감사·보존된다."""

    model_revision_id: str
    features: dict[str, StrictFloat | StrictInt | StrictStr | None] = Field(min_length=1, max_length=MAX_PLAYGROUND_FEATURES)


class MLScoringRequest(BaseModel):
    model_revision_id: str
    dataset_id: str
    label_column: str | None = Field(
        default=None, min_length=1, max_length=256,
        description="평가에 쓰는 관측 컬럼. 이상 탐지·분류는 0/1 레이블, 값 예측은 실제값이다",
    )
    temporal_scope: MLScoringTemporalScope | None = None
    observation_id_column: str | None = Field(default=None, min_length=1, max_length=256)
    observation_time_column: str | None = Field(default=None, min_length=1, max_length=256)
    observation_group_column: str | None = Field(default=None, min_length=1, max_length=256)

    @model_validator(mode="after")
    def validate_observation_column(self):
        if self.observation_id_column is not None and (
            self.observation_id_column == self.label_column
            or (
                self.temporal_scope is not None
                and self.observation_id_column == self.temporal_scope.timestamp_column
            )
        ):
            raise ValueError("Observation ID cannot also be the label or time column")
        if self.observation_time_column is not None and (
            self.observation_time_column == self.label_column
            or self.observation_time_column == self.observation_id_column
            or (
                self.temporal_scope is not None
                and self.observation_time_column != self.temporal_scope.timestamp_column
            )
        ):
            raise ValueError("Observation time must be separate from label/ID and match temporal scope")
        if self.observation_group_column is not None and self.observation_group_column in (
            self.label_column, self.observation_id_column, self.observation_time_column,
            self.temporal_scope.timestamp_column if self.temporal_scope is not None else None,
        ):
            raise ValueError("Observation group cannot also be the label, ID or time column")
        return self


class ScoreHistogramOut(TypedDict, total=False):
    __pydantic_config__ = ConfigDict(extra="allow")
    method: str
    score_count: int
    bin_edges: list[float]
    bin_counts: list[int]


class ScoreSummaryOut(TypedDict, total=False):
    __pydantic_config__ = ConfigDict(extra="allow")
    score_count: int
    score_mean: float
    score_min: float
    score_max: float
    score_scale: str
    histogram: ScoreHistogramOut
    training_data_reused: bool
    observation_time_column: str
    observation_time_description: str
    observation_time_kind: Literal["instant", "source_clock", "calendar_date"]
    observation_group_column: str
    observation_group_label: str
    predicted_positive: int | None
    predicted_negative: int | None
    threshold: float | None
    mean_absolute_error: float
    mean_absolute_percentage_error: float | None


class ScoringResultOut(BaseModel):
    id: str
    job_id: str
    attempt_id: str
    model_revision_id: str
    dataset_id: str
    dataset_version: str
    location: str
    sha256: str
    row_count: int
    score_direction: str
    feature_names: list[str]
    score_summary: ScoreSummaryOut
    ranking_metrics: dict[str, object] | None
    label_column: str | None
    created_at: str


class ScoringComparisonPageOut(BaseModel):
    items: list[ScoringResultOut]
    next_cursor: str | None


class ScoringComparisonBoundaryOut(BaseModel):
    score: float
    split_tie: bool


class ScoringComparisonInputOut(BaseModel):
    features: dict[str, float | int | str | None]
    observed_at: str | None
    observation_group: str | None


class ScoringComparisonRowOut(BaseModel):
    observation_id: str
    left_row_index: int
    right_row_index: int
    left_rank: int
    right_rank: int
    left_score: float
    right_score: float
    left_selected: bool
    right_selected: bool
    left_input: ScoringComparisonInputOut
    right_input: ScoringComparisonInputOut
    label: int | None


class ScoringComparisonOut(BaseModel):
    left_result_id: str
    right_result_id: str
    mode: Literal["model_class", "rank_count"]
    top_count: int | None
    left_boundary: ScoringComparisonBoundaryOut | None
    right_boundary: ScoringComparisonBoundaryOut | None
    left_threshold: float | None
    right_threshold: float | None
    matched_count: int
    unmatched_left: int
    unmatched_right: int
    both: int
    left_only: int
    right_only: int
    neither: int
    items: list[ScoringComparisonRowOut]
    next_cursor: str | None


class MLTrainingInputPolicy(BaseModel):
    """명시적인 학습 데이터 입력 선택 정책."""

    mode: Literal["all", "sample"] = "all"
    rows: int | None = Field(default=None, strict=True, ge=2)
    seed: int | None = Field(default=None, strict=True, ge=0, le=2**32 - 1)

    @model_validator(mode="after")
    def validate_selection(self):
        if self.mode == "sample" and (self.rows is None or self.seed is None):
            raise ValueError("Sample training requires rows and seed")
        if self.mode == "all" and (self.rows is not None or self.seed is not None):
            raise ValueError("Full training cannot specify sample rows or seed")
        return self


def _known_topic(value: str) -> str:
    if topic(value) is None:
        raise ValueError("등록된 분석 주제를 지정하세요.")
    return value


# 카탈로그가 유일한 주제 ID 정본이다. 입력 특성 이름은 여기에서 검사하지 않는다.
TopicId = Annotated[str, AfterValidator(_known_topic)]


class ModelTopicUpdate(BaseModel):
    """모델의 분석 목적 변경. null은 주제 미지정이며 실행 판본을 바꾸지 않는다."""

    topic_id: TopicId | None


class MLForkRequest(BaseModel):
    """원본 학습을 바탕으로 재학습하고 모델 그룹을 선택한다."""

    params: IsolationForestParameters | None = None
    topic_id: TopicId | None = Field(default=None, description="생략하면 원래 학습 요청의 주제, null은 미지정")
    registry_key: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9-]{0,39}$")


class MLTrainRequest(BaseModel):
    dataset_id: str
    topic_id: TopicId | None = Field(default=None, description="분석 목적. 생략해도 독립 모델로 학습 가능")
    registry_key: str = Field(default="default", pattern=r"^[a-z][a-z0-9-]{0,39}$")
    experiment_title: str = Field(default="기본 실험", min_length=1, max_length=80)
    features: list[str] = Field(min_length=1)
    feature_metadata: FeatureMetadataMap | None = Field(default=None, description="생산자가 명시한 입력 특성 의미 및 원본 단위")
    params: IsolationForestParameters = Field(default_factory=IsolationForestParameters)
    training_input: MLTrainingInputPolicy = Field(default_factory=MLTrainingInputPolicy)
    missing_policy: Literal["reject", "train_median"] = "reject"
    temporal_split: MLTemporalSplitSpec | None = None

    @model_validator(mode="after")
    def validate_features(self):
        if not self.experiment_title.strip():
            raise ValueError("Experiment title must not be blank")
        if len(set(self.features)) != len(self.features):
            raise ValueError("Features must be distinct")
        if any(not name or len(name) > 256 for name in self.features):
            raise ValueError("Invalid feature name")
        if self.feature_metadata is not None:
            feature_metadata(self.feature_metadata, self.features)
        if self.temporal_split is not None and self.temporal_split.timestamp_column in self.features:
            raise ValueError("Temporal split timestamp must not be a training feature")
        return self


class ModelOutputRecord(TypedDict):
    output_type: str
    score_direction: str
    score_scale: str


class TrainingFeatureRangeOut(TypedDict):
    __pydantic_config__ = ConfigDict(extra="allow")
    min: float
    p10: float
    p50: float
    p90: float
    max: float


class TrainingFeatureProfileOut(TypedDict, total=False):
    __pydantic_config__ = ConfigDict(extra="allow")
    method: str
    input_space: str
    row_count: int
    sample_rows: int
    sampling_seed: int | None
    features: dict[str, TrainingFeatureRangeOut]


class BinaryClassificationOut(TypedDict):
    labels: list[str]
    threshold: float


class RegressionTargetOut(TypedDict):
    label: str
    unit: str


class RegressionGroupOut(TypedDict):
    label: str
    reference: dict[str, float]


class RegressionOut(TypedDict):
    """예측 대상, 정해진 값만 받는 입력의 범위와 값의 이름, 예측 설명이 비교하는 기준 조건."""

    target: RegressionTargetOut
    input_ranges: dict[str, list[float]]
    input_labels: NotRequired[dict[str, list[str]]]
    contribution_groups: list[RegressionGroupOut]


class ModelRuntimeOut(TypedDict, total=False):
    """사용 화면과 실행이 공유하는 입력·출력 기록. 생산별 상세 기록은 별도로 보존한다."""
    __pydantic_config__ = ConfigDict(extra="allow")
    feature_dtypes: list[str]
    feature_reference_medians: list[float]
    feature_training_profile: TrainingFeatureProfileOut
    output: ModelOutputRecord
    preprocessing_mode: str
    classification: BinaryClassificationOut
    regression: RegressionOut
    model_format: str
    artifact_schema: str
    loading: str
    python: str
    numpy: str
    scikit_learn: str
    polars: str
    skops: str


class ModelRevisionBaseOut(BaseModel):
    """소비자와 공급자가 공유하는 모델 사용 계약."""

    registry_version: str | None = Field(
        default=None, description="SOS 모델 그룹의 MLflow 등록 버전(외부 기록). 사용 가능 여부와 무관하다"
    )
    lifecycle_state: Literal["Active", "Deleting", "Deleted"] = "Active"
    archived_at: str | None = Field(default=None, description="판본 보관 시각. 보관된 판본은 새 사용에서 제외된다")
    group_archived_at: str | None = Field(
        default=None, description="모델 그룹 보관 시각. 보관된 그룹의 판본은 새 사용에서 제외된다"
    )
    id: str
    topic_id: str | None = Field(default=None, description="명시적으로 연결한 분석 주제. 입력 호환성 조건이 아니다")
    display_name: str | None = Field(default=None, description="권한 범위에서 선택한 모델 이름. 미지정이면 null")
    usage_description: str | None = Field(default=None, description="권한 범위에서 선택한 모델 활용 설명")
    algorithm: str
    source_kind: Literal["sos_training", "mlflow_registry"] = Field(
        description="생산 방식. sos_training: SOS가 Dataset으로 학습. mlflow_registry: 외부 생산 Pipeline이 "
        "만들어 MLflow에서 연결. 출처 상세(source·Dataset)는 소유자·관리자 응답에만 있다"
    )
    features: list[str]
    training_score_summary: ScoreSummaryOut
    runtime: ModelRuntimeOut
    created_at: str

    @computed_field
    @property
    def feature_metadata(self) -> dict[str, FeatureMetadata]:
        """판본에서 실제로 기록한 입력 의미. 미기록 항목은 단위를 추정하지 않는다."""
        return {name: FeatureMetadata.model_validate(value)
                for name, value in feature_metadata(self.runtime.get("feature_metadata"), self.features).items()}

    @computed_field
    @property
    def output_type(self) -> str:
        """학습 때 기록한 출력 계약. 응답의 공개 범위와 무관하게 같은 의미를 유지한다."""
        return revision_output_contract({"algorithm": self.algorithm, "runtime": self.runtime}).output_type

    @computed_field
    @property
    def playground_input_kind(self) -> Literal["numeric", "url"] | None:
        """실제 입력 계약을 소비 화면의 입력 표현으로 투영한다."""
        return playground_input_kind({"features": self.features, "runtime": self.runtime})

    @computed_field
    @property
    def playground_supported(self) -> bool:
        """이 판본의 실제 단일 입력 계산 지원 여부."""
        return playground_supported({"features": self.features, "runtime": self.runtime})

    @computed_field
    @property
    def explanation_methods(self) -> list[str]:
        """현재 출력·학습 기준값으로 지원되는 설명 방법."""
        return explanation_methods({"features": self.features, "runtime": self.runtime})

    @computed_field
    @property
    def new_work_block_reason(self) -> str | None:
        """판본·그룹 수명주기로 새 사용을 금지하는 사유. Actor 권한은 별도다."""
        return use_blocked({"lifecycle_state": self.lifecycle_state, "archived_at": self.archived_at,
                            "group_archived_at": self.group_archived_at})


class ModelRevisionOut(ModelRevisionBaseOut):
    """소유자·관리자의 전체 불변 실행 근거."""

    creation_evidence_visible: Literal[True] = Field(description="학습 출처·저장 근거·설정·규모의 열람 허용")
    job_id: str = Field(description="판본을 게시한 SOS Job(학습 또는 MLflow 모델 버전 연결)")
    attempt_id: str
    dataset_id: str | None = Field(description="SOS 학습 판본의 학습 Dataset. 연결한 판본은 null")
    dataset_version: str | None
    source: dict[str, object] | None = Field(
        description="연결한 판본의 MLflow 출처(모델·버전·Run)와 생산 측 학습 근거. SOS 학습 판본은 null"
    )
    location: str
    sha256: str
    params: dict[str, object]


class PublicModelRevisionOut(ModelRevisionBaseOut):
    """제공 모델 소비자의 사용 정보. 내부 출처·저장 근거·학습 설정을 포함하지 않는다."""

    creation_evidence_visible: Literal[False] = Field(description="학습 출처·저장 근거·설정·규모의 열람 제한")
    training_score_summary: dict[str, object] = Field(max_length=0, description="공급자 전용 집계이므로 빈 객체")


class ModelOfferingRequest(BaseModel):
    """다른 Actor가 모델을 고를 때 읽는 목적·적용 대상·한계 설명."""

    title: ModelGroupTitle | None = Field(default=None, description="이용자에게 표시할 이름. 생략하면 기존 이름 유지")
    description: str = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def validate_description(self):
        self.description = self.description.strip()
        if not self.description:
            raise ValueError("모델 제공 설명을 입력하세요.")
        return self


class PublishedPolicyOut(BaseModel):
    mode: str = Field(description="fixed(고정 점수 임계값) 또는 quantile(점수 상위 비율)")
    threshold: float
    alert_fraction: float | None = None


class PublishedEvaluationOut(BaseModel):
    """공급자가 명시적으로 공개한 기준 데이터 평가의 요약. 평가 Dataset·관측값은 공개하지 않는다."""

    evaluation_revision_id: str
    note: str = Field(description="공급자가 쓴 기준 데이터·조건 설명")
    published_at: str
    evaluated_at: str
    label_coverage: str
    policy: PublishedPolicyOut | None = None
    decision_metrics: dict[str, object]
    ranking_metrics: dict[str, object] | None = None


# 모델과 함께 공개하는 항목의 설명과 개수. 화면의 입력 제한(PublicationEditor.tsx)도 같은 값이다.
PublishedNote = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
MAX_PUBLISHED_ITEMS = 10


def _distinct(ids: list[str]) -> None:
    if len(set(ids)) != len(ids):
        raise ValueError("published items must be distinct")


class PublishedEvaluationItem(BaseModel):
    evaluation_revision_id: str = Field(min_length=1, max_length=36)
    note: PublishedNote = Field(description="기준 데이터·조건 설명(소비자에게 보임)")


class PublishedEvaluationsRequest(BaseModel):
    evaluations: list[PublishedEvaluationItem] = Field(max_length=MAX_PUBLISHED_ITEMS)

    @model_validator(mode="after")
    def distinct(self):
        _distinct([item.evaluation_revision_id for item in self.evaluations])
        return self


class PublishedRecordItem(BaseModel):
    scoring_result_id: str = Field(min_length=1, max_length=36)
    note: PublishedNote = Field(description="기록의 출처·기간·조건 설명(모델 이용자에게 보임)")


class PublishedRecordsRequest(BaseModel):
    records: list[PublishedRecordItem] = Field(max_length=MAX_PUBLISHED_ITEMS)

    @model_validator(mode="after")
    def distinct(self):
        _distinct([item.scoring_result_id for item in self.records])
        return self


class PublishedResultOut(BaseModel):
    """공개한 분석 결과의 구성. 원본 Dataset·실행 기록·저장 위치는 포함하지 않는다."""

    id: str
    model_revision_id: str = Field(description="분석에 쓴 판본. 같은 모델 그룹의 다른 판본일 수 있다")
    row_count: int
    score_direction: str
    feature_names: list[str]
    score_summary: ScoreSummaryOut
    label_column: str | None
    created_at: str


class PublishedRecordOut(BaseModel):
    """제공자가 모델과 함께 공개한 분석. 시간순·순위·그룹 조회로 관측값과 결과를 읽을 수 있다."""

    note: str
    published_at: str
    public_source_id: str | None = Field(description="원본이 공개 데이터 가져오기로 만든 데이터이면 그 출처 ID")
    result: PublishedResultOut


class OutlookInput(BaseModel):
    at: AwareDatetime = Field(description="입력이 나타내는 시각. 시간대를 포함한다")
    features: dict[str, StrictFloat | StrictInt | StrictStr | None] = Field(description="모델 입력 서명과 같은 Feature")


class OutlookActual(BaseModel):
    at: AwareDatetime = Field(description="실제값의 시각. 시간대를 포함한다")
    value: float = Field(allow_inf_nan=False, description="모델의 예측 대상과 같은 단위의 실제값")


def _increasing(times: list[datetime], name: str) -> None:
    if any(later <= earlier for earlier, later in zip(times, times[1:], strict=False)):
        raise ValueError(f"{name} must be in increasing time order")


class ModelOutlookRequest(BaseModel):
    source: str = Field(min_length=1, max_length=200, description="입력의 출처(모델 이용자에게 보임)")
    inputs: list[OutlookInput] = Field(min_length=1, max_length=500)
    recent: list[OutlookActual] = Field(default_factory=list, max_length=500, description="전망에 잇는 최근 실제값")

    @model_validator(mode="after")
    def ordered(self):
        _increasing([item.at for item in self.inputs], "inputs")
        _increasing([item.at for item in self.recent], "recent")
        return self


class ModelOutlookOut(BaseModel):
    """제공 모델의 최신 전망 입력. 예측은 온라인 추론으로 계산한다."""

    source: str
    published_at: str
    inputs: list[OutlookInput]
    recent: list[OutlookActual]


class ModelOfferingStateOut(BaseModel):
    """현재 Actor가 본 모델 판본의 제공 상태. 학습 데이터 접근 권한은 포함하지 않는다."""

    offered: bool
    title: str | None = None
    description: str | None = None
    offered_by: str | None = None
    offered_at: str | None = None
    withdrawn_at: str | None = None
    owned: bool
    can_apply: bool = Field(description="이 Actor의 판본 사용 허용 상태. 별도 작업 실행 권한은 서버가 검사한다.")
    published_evaluations: list[PublishedEvaluationOut] = Field(
        default_factory=list, description="공급자가 공개한 기준 데이터 평가 요약. 사용자 데이터의 성능이 아니다",
    )
    published_records: list[PublishedRecordOut] = Field(
        default_factory=list, description="제공자가 모델과 함께 공개한 분석. 제공을 중단하면 다른 Actor에게 보이지 않는다",
    )


class ModelOfferingOut(BaseModel):
    model: ModelRevisionOut | PublicModelRevisionOut
    description: str
    offered_by: str
    offered_at: str


class ModelOfferingPageOut(BaseModel):
    items: list[ModelOfferingOut]
    next_cursor: str | None = None


class WorkRequest(BaseModel):
    dataset_id: str
    kind: Literal["profile", "transform"]
    transform: Transform | None = None

    @model_validator(mode="after")
    def validate_request(self):
        if self.kind == "transform" and self.transform is None:
            raise ValueError("transform job requires a transform specification")
        if self.kind != "transform" and self.transform is not None:
            raise ValueError("only transform job accepts transformations")
        return self


class FeaturePreview(BaseModel):
    dataset_id: str
    transform: Transform
    model_revision_id: str | None = None


class IcebergImport(BaseModel):
    dataset_id: str
    table_name: str = Field(pattern=r"^[a-z][a-z0-9_]{0,62}$")


class IcebergConnect(BaseModel):
    table_name: str = Field(pattern=r"^[a-z][a-z0-9_]{0,62}$")
    snapshot_id: str | None = None


class DatasetOut(BaseModel):
    """불변 Dataset 참조의 API 응답 계약."""

    id: str
    name: str
    source_job_id: str | None = Field(default=None, description="이 Dataset을 게시한 SOS Job. 직접 등록한 데이터는 null이다.")
    kind: Literal["file", "iceberg"]
    location: str
    version: str
    created_at: str


class DatasetPageOut(BaseModel):
    """상한 있는 최신순 Dataset 목록 페이지."""

    items: list[DatasetOut]
    next_cursor: str | None = None


class UploadPolicyOut(BaseModel):
    max_size_bytes: int
    supported_extensions: list[str]


class DiscoveryColumnOut(BaseModel):
    name: str
    dtype: str
    metadata: FeatureMetadata | None = None


class DatasetOverviewOut(BaseModel):
    dataset_id: str
    version: str
    row_count: int | None
    row_count_basis: Literal["parquet_metadata", "upload_validation", "not_computed"]
    column_count: int
    size_bytes: int | None
    columns: list[DiscoveryColumnOut]


class ModelInputMismatchOut(BaseModel):
    name: str
    actual: str
    expected: str


class ModelInputReportOut(BaseModel):
    model_revision_id: str
    missing: list[str]
    mismatches: list[ModelInputMismatchOut]
    unit_mismatches: list[ModelInputMismatchOut]
    ready: bool


class DatasetColumnsOut(BaseModel):
    dataset_id: str
    version: str
    total: int
    columns: list[DiscoveryColumnOut]
    model_input: ModelInputReportOut | None = None


class DatasetFilter(BaseModel):
    """필드 존재 여부를 검증한 뒤 안전한 SQL 바인딩으로 평가하는 조건."""

    column: str = Field(min_length=1, max_length=256)
    op: Literal["eq", "ne", "lt", "lte", "gt", "gte", "contains", "is_null", "is_not_null"]
    value: str | int | float | bool | None = None

    @model_validator(mode="after")
    def validate_filter(self):
        if self.op in ("is_null", "is_not_null"):
            if self.value is not None:
                raise ValueError("Null operators do not accept values")
        elif self.value is None:
            raise ValueError("Comparison requires a non-null value")
        return self


class DatasetQuery(BaseModel):
    """임의 SQL이나 파일 경로를 받지 않는 범용 Dataset 조회."""

    columns: list[str] | None = Field(default=None, max_length=1024)
    filters: list[DatasetFilter] = Field(default_factory=list, max_length=8)
    order_by: str | None = Field(default=None, max_length=256)
    descending: bool = False
    limit: int = Field(default=30, ge=1, le=100)

    @model_validator(mode="after")
    def validate_columns(self):
        if self.columns is not None and (
            not self.columns or len(set(self.columns)) != len(self.columns)
        ):
            raise ValueError("columns must be nonempty and unique")
        return self


class ExplorationRequest(ExplorationSpec):
    """대화형 탐색은 전체 행에서 무작위로 고른 표본만 분석한다."""


class ExplorationRowOut(BaseModel):
    category: object | None
    value: int | float | str | None


class ExplorationOut(BaseModel):
    dataset_id: str
    version: str
    scope: Literal["full", "sample"]
    sampling_method: Literal["reservoir", "full_scan"]
    sample_limit: int | None
    sample_seed: int | None
    column: str
    metric: str
    group_by: str | None
    truncated: bool
    rows: list[ExplorationRowOut]


class UnderstandingRoleOut(BaseModel):
    role: str
    basis: str
    confirmed: bool


class UnderstandingColumnOut(BaseModel):
    name: str
    dtype: str
    null_count: int
    null_ratio: float | None
    nan_count: int | None
    distinct_count: int
    distinct_exact: bool
    roles: list[UnderstandingRoleOut]
    is_constant: bool
    min: int | float | str | None = None
    max: int | float | str | None = None
    mean: int | float | str | None = None


class UnderstandingInsightOut(BaseModel):
    kind: str
    title: str
    reason: str
    scope: Literal["sample"]
    requires_confirmation: bool
    request: ExplorationSpec


class UnderstandingProfileOut(BaseModel):
    dataset_id: str
    version: str
    algorithm_version: str
    scope: Literal["sample", "full"]
    sampling_method: str
    sample_limit: int | None
    sample_seed: int | None = None
    row_count: int
    columns: list[UnderstandingColumnOut]
    insights: list[UnderstandingInsightOut]


class UnderstandingRequest(BaseModel):
    scope: Literal["sample", "full"] = "sample"


class UnderstandingOut(BaseModel):
    dataset_id: str
    version: str
    profile: UnderstandingProfileOut | None = None
    job_status: Literal["Queued", "Running", "Succeeded", "Failed", "Cancelled"] | None = None
    job_id: str | None = None


class PreviewOut(BaseModel):
    """제한된 행 미리보기와 컬럼 타입."""

    # 외부 JSON 필드 'schema'는 유지하고 BaseModel.schema와의 이름 충돌만 피한다.
    schema_: dict[str, str] = Field(alias="schema")
    column_metadata: FeatureMetadataMap | None = None
    rows: list[dict[str, object]]
    returned_rows: int


class DatasetPreviewOut(PreviewOut):
    model_input: ModelInputReportOut | None = None


class FeaturePreviewOut(PreviewOut):
    sampled: bool
    model_input: ModelInputReportOut | None = None


class ColumnProfileOut(BaseModel):
    name: str
    dtype: str
    nulls: int
    nan_count: int | None
    unique: int
    min: int | float | str | None = None
    max: int | float | str | None = None
    mean: float | None = None


class ProfileOut(BaseModel):
    sampled: bool
    sampling_method: Literal["reservoir", "full_scan"]
    sample_limit: int | None
    sample_seed: int | None
    row_count: int
    columns: list[ColumnProfileOut]


class AttemptOut(BaseModel):
    id: str
    job_id: str
    number: int
    status: str
    started_at: str
    finished_at: str | None = None
    error: str | None = None
    error_code: str | None = None
    failure_stage: str | None = None


# 모든 Job 종류는 같은 수명주기 API(`/api/jobs`)로 조회·취소한다. 종류별 API는 제출 명세만 소유한다.
# 현재 실행할 수 있는 종류. 목록 필터의 입력 계약이며, 저장된 Job 응답의 종류는 폐기된 기능이 남긴
# 이력도 표현해야 하므로 문자열로 반환한다.
JobKind = Literal[
    "profile", "transform", "iceberg_import", "exploration",
    "feature_register", "feature_retrieve", "feature_retire",
    "ml_train", "ml_import", "ml_score", "ml_playground",
    "ml_policy", "ml_evaluate", "ml_explain", "public_import",
]


StoredJobKind = Annotated[str, Field(description="Job 종류. 폐기된 기능이 남긴 이력의 종류도 그대로 반환한다")]
JobStatus = Literal["Queued", "Running", "Succeeded", "Failed", "Cancelled"]


class JobSpecOut(TypedDict, total=False):
    """작업 이력에서 직접 사용하는 불변 자원 참조. 업무별 제출 명세는 유지한다."""
    __pydantic_config__ = ConfigDict(extra="allow")
    model_revision_id: str | None
    scoring_result_id: str | None
    policy_revision_id: str | None
    playground_job_id: str | None
    dataset_version: str | None
    row_index: int | None
    mode: str
    threshold: float | None
    alert_fraction: float | None


class JobResultOut(TypedDict, total=False):
    __pydantic_config__ = ConfigDict(extra="allow")
    dataset_id: str | None
    model_revision_id: str | None
    scoring_result_id: str | None
    policy_revision_id: str | None
    evaluation_revision_id: str | None
    explanation_result_id: str | None
    anomaly_score: float
    positive_score: float
    predicted_class: int
    predicted_value: float
    row_count: int


class JobOut(BaseModel):
    id: str
    kind: StoredJobKind
    dataset_id: str | None
    spec: JobSpecOut
    status: JobStatus
    cancel_requested: bool
    result: JobResultOut | None
    error: str | None
    error_code: str | None = None
    failure_stage: str | None = None
    retry_policy: str | None = None
    request_id: str | None = None
    created_at: str
    updated_at: str
    attempts: list[AttemptOut]


class PublicPartOut(BaseModel):
    id: str
    title: str
    description: str
    role: Literal["train", "evaluation", "observations", "analysis"] = Field(
        description="Dataset 활용 목적. 레이블 여부와 정상 상태는 원본별 준비 규칙에 따름"
    )


class PublicEventOut(BaseModel):
    """제공처가 원본과 함께 기록한 사건. 관측별 정답 레이블이 아니다."""

    title: str
    description: str
    start: str = Field(description="원본 관측 시각과 같은 시간 축의 시작 시각")
    end: str
    features: list[str] = Field(description="사건 전후의 변화가 드러나는 원본 컬럼. 지정하지 않으면 빈 목록")
    group: str | None = Field(description="사건이 일어난 관측 그룹(호스트 등)의 값. 그룹이 없는 원본이면 null")


class PublicSourceOut(BaseModel):
    """검증한 공개 데이터 원본. 가져오기 전에 이용 조건·인용을 사용자에게 보인다."""

    id: str
    title: str
    summary: str
    topic: str = Field(description="이 원본으로 준비하는 Dataset이 따르는 분석 주제")
    url: str
    sha256: str = Field(description="검증한 원본 판본. 받은 원본이 다르면 가져오지 않는다")
    size_bytes: int
    terms: str
    terms_version: str = Field(description="가져오기 요청이 확인해야 하는 이용 조건·준비 방법 판본")
    citations: list[str]
    parts: list[PublicPartOut]
    events: list[PublicEventOut] = Field(description="제공처가 시간 구간으로 기록한 사건")


class PublicImportRequest(BaseModel):
    part: str = Field(min_length=1, max_length=64, description="가져올 부분 ID")
    accept_terms_version: str = Field(
        min_length=1, max_length=32, description="사용자가 확인한 이용 조건 판본. 현재 판본과 같아야 한다",
    )


class MLModelImportRequest(BaseModel):
    """다시 학습하지 않고 연결할 MLflow 모델 버전. 버전은 번호로 고정한다(별칭·최신 버전 불가)."""

    topic_id: TopicId | None = Field(default=None, description="연결한 모델의 분석 목적. 생략하면 독립 모델")
    feature_metadata: FeatureMetadataMap | None = Field(default=None, description="공급 모델의 미기록 입력 의미를 명시")
    algorithm: ImportedModelAlgorithm = "isolation_forest"
    mlflow_model: str = Field(min_length=1, max_length=256, description="MLflow Registered Model 이름")
    mlflow_version: str = Field(pattern=r"^[1-9][0-9]{0,9}$", description="연결할 모델 버전 번호")
    registry_key: str = Field(
        default="default", pattern=r"^[a-z][a-z0-9-]{0,39}$",
        description="연결한 판본을 관리할 SOS 모델 그룹",
    )

    @model_validator(mode="after")
    def reject_sos_group(self):
        # SOS 모델 그룹의 버전은 이미 SOS 판본이다. 같은 모델을 두 판본으로 만들지 않는다.
        if self.mlflow_model.startswith(tuple(REGISTRY_PREFIXES.values())):
            raise ValueError("SOS 모델 그룹의 버전은 연결 대상이 아닙니다.")
        return self


class JobSummaryOut(BaseModel):
    """목록에 필요한 값과 마지막 실행 시도만 노출한다."""

    id: str
    kind: StoredJobKind
    dataset_id: str | None
    spec: JobSpecOut
    status: JobStatus
    cancel_requested: bool
    result: JobResultOut | None
    error: str | None
    error_code: str | None = None
    failure_stage: str | None = None
    retry_policy: str | None = None
    request_id: str | None = None
    created_at: str
    updated_at: str
    attempt_count: int
    latest_attempt: AttemptOut | None


class FeatureRegistrationSummaryOut(JobSummaryOut):
    """등록 Job의 실행 상태와 현재 SOS 폐기 상태를 구별한다."""

    retired: bool = False
    blocked: bool = Field(description="SOS 폐기 정책에 따라 신규 Feature 조회가 차단된 상태")


class FeatureRegistrationPageOut(BaseModel):
    """Feast Feature Service 등록 Job의 재사용 가능한 키셋 목록."""

    items: list[FeatureRegistrationSummaryOut]
    next_cursor: str | None = None


class JobPageOut(BaseModel):
    """키셋 커서로 이어지는 경량 Job 목록과 다음 조회 위치."""

    items: list[JobSummaryOut]
    next_cursor: str | None = None


class SnapshotOut(BaseModel):
    snapshot_id: str
    timestamp_ms: int
