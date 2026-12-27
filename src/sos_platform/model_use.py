"""SOS가 수용한 모델 판본의 신규 사용 판정(ADR 0025).

Scoring·단일 입력 계산·온라인 추론·서빙 배포·제공은 모두 이 규칙으로 판정한다. 수명주기·판본 보관·
그룹 보관은 서로 다른 사실로 저장하고, 판정만 한 곳에서 한다. MLflow 등록·기록 상태는 외부 전송
결과이므로 판정에 쓰지 않는다. 판본은 게시 시점에 패키지·Runtime·SHA 검증을 마친 상태다.
"""

from collections.abc import Mapping

from sqlalchemy import Connection, text

from .errors import PlatformError
from .store_administration import now

DEFAULT_GROUP_TITLE = "기본 모델 그룹"

# 판본 행에 그룹 보관 상태를 붙이는 조회 조각. 소유 Actor가 없는 이전 판본도 잃지 않도록 LEFT JOIN한다.
GROUP_JOIN = (
    "LEFT JOIN model_groups g ON g.owner_actor=m.owner_actor AND g.registry_key=m.registry_key"
)
GROUP_ARCHIVED = "g.archived_at AS group_archived_at"
USABLE_SQL = "m.lifecycle_state='Active' AND m.archived_at IS NULL AND g.archived_at IS NULL"


def use_blocked(model: Mapping) -> str | None:
    """새 사용을 막는 사유의 오류 코드. 사용할 수 있으면 None.

    Args:
        model: `lifecycle_state`·`archived_at`·`group_archived_at`을 포함한 판본 행.
    """
    if model.get("lifecycle_state") != "Active":
        return "SOS-ML-MODEL-INVALID"
    if model.get("archived_at") or model.get("group_archived_at"):
        return "SOS-ML-MODEL-ARCHIVED"
    return None


def locked_model(db: Connection, revision_id: str, *, for_update: bool = False) -> dict | None:
    """판본 행과 그 그룹 행을 잠그고 사용 판정에 필요한 상태를 읽는다.

    새 사용·제공·보관·삭제는 모두 판본 행을 먼저, 그룹 행을 다음에 잠근다. 그룹 보관은 그룹 행을
    배타적으로 잠근 뒤 그룹 안의 제공·서빙을 확인하므로, 판본 쪽 접수와 그룹 보관이 직렬화된다.
    """
    row = db.execute(text(
        "SELECT * FROM model_revisions WHERE id=:id " + ("FOR UPDATE" if for_update else "FOR SHARE")
    ), {"id": revision_id}).mappings().first()
    if row is None:
        return None
    group = db.execute(text(
        "SELECT archived_at FROM model_groups WHERE owner_actor=:owner AND registry_key=:key FOR SHARE"
    ), {"owner": row["owner_actor"], "key": row["registry_key"]}).scalar_one_or_none()
    return {**row, "group_archived_at": group}


def group_title(registry_key: str) -> str:
    """명시적으로 만들지 않은 그룹의 표시 이름."""
    return DEFAULT_GROUP_TITLE if registry_key == "default" else registry_key


def model_offered(db: Connection, model_id: str) -> bool:
    """판본이 지금 다른 Actor에게 제공 중인지. 제공 중단·삭제와 같은 판본 행 잠금 아래에서 읽는다."""
    return db.execute(text(
        "SELECT 1 FROM model_offerings WHERE model_revision_id=:id AND withdrawn_at IS NULL"
    ), {"id": model_id}).scalar_one_or_none() is not None

def admit_model_job(db: Connection, kind: str, spec: dict, owner_actor: str | None,
                    require_model_offering: bool) -> None:
    """같은 Job 접수 트랜잭션에서 모델·그룹의 실제 사용 및 생산 조건을 확정한다."""
    if kind in ("ml_score", "ml_playground"):
        model_id = spec.get("model_revision_id")
        # 삭제·보관과 같은 판본·그룹 행 잠금 아래에서 SOS 상태만으로 새 사용을 판정한다.
        blocked = use_blocked(locked_model(db, model_id) or {})
        if blocked:
            raise PlatformError(blocked)
        # 다른 Actor의 새 계산 허용(현재 제공 중)은 API가 아니라 여기서 판정한다. API는 읽기 권한만
        # 확인하므로 같은 키 재요청은 제공 중단 뒤에도 위에서 원래 Job을 받는다.
        if require_model_offering and not model_offered(db, model_id):
            raise PlatformError("SOS-ML-MODEL-NOT-OFFERED")
    if kind == "ml_explain":
        # 설명 대상의 모델 파일이 삭제되는 상황과 계산 접수를 직렬화한다.
        if spec.get("playground_job_id"):
            source_model = db.execute(text(
                "SELECT m.id,m.lifecycle_state FROM model_revisions m "
                "JOIN jobs j ON j.spec::jsonb ->> 'model_revision_id'=m.id "
                "WHERE j.id=:job_id AND j.kind='ml_playground' "
                "AND j.status='Succeeded' FOR SHARE OF m"
            ), {"job_id": spec["playground_job_id"]}).mappings().first()
            model_state = source_model["lifecycle_state"] if source_model else None
            # 단일 입력 결과의 설명은 그 모델의 새 계산이므로 다른 Actor에게는 현재 제공이 필요하다.
            if (model_state == "Active" and require_model_offering
                    and not model_offered(db, source_model["id"])):
                raise PlatformError("SOS-ML-MODEL-NOT-OFFERED")
        else:
            model_state = db.execute(text(
                "SELECT m.lifecycle_state FROM model_revisions m "
                "JOIN scoring_results s ON s.model_revision_id=m.id "
                "WHERE s.id=:scoring_id FOR SHARE OF m"
            ), {"scoring_id": spec.get("scoring_result_id")}).scalar_one_or_none()
        if model_state != "Active":
            raise PlatformError("SOS-ML-MODEL-INVALID")
    if kind in ("ml_train", "ml_import"):
        # 새 판본이 들어갈 모델 그룹을 접수와 같은 트랜잭션에서 확정한다. 보관된 그룹에는
        # 새 판본을 만들지 않는다. 그룹 삭제는 진행 중인 학습·연결이 있으면 거부한다.
        registry_key = spec.get("registry_key") or "default"
        db.execute(text(
            "INSERT INTO model_groups(owner_actor,registry_key,title,description,archived_at,"
            "created_at,updated_at) VALUES(:owner,:key,:title,'',NULL,:at,:at) "
            "ON CONFLICT DO NOTHING"
        ), {"owner": owner_actor, "key": registry_key, "title": group_title(registry_key),
            "at": now()})
        if db.execute(text(
            "SELECT archived_at FROM model_groups WHERE owner_actor=:owner "
            "AND registry_key=:key FOR SHARE"
        ), {"owner": owner_actor, "key": registry_key}).scalar_one():
            raise PlatformError("SOS-ML-MODEL-ARCHIVED")
