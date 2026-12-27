"""Job 수명주기와 독립된 업무별 접수 조건. 호출자가 소유한 트랜잭션을 유지한다."""

from typing import TYPE_CHECKING

from sqlalchemy import Connection

from .model_use import admit_model_job
from .store_datasets import pending_understanding_job
from .store_features import admit_feature_job

if TYPE_CHECKING:
    from .store import Store


def admit_job(store: "Store", db: Connection, *, kind: str, dataset_id: str | None,
              spec: dict, spec_json: str, owner_actor: str | None,
              require_model_offering: bool, reserve_iceberg_table: str | None) -> str | None:
    """업무 조건을 적용하고 재사용할 진행 중 Job이 있으면 그 ID를 반환한다."""
    if kind in ("ml_score", "ml_playground", "ml_explain", "ml_train", "ml_import"):
        admit_model_job(db, kind, spec, owner_actor, require_model_offering)
    elif kind in ("feature_retrieve", "feature_retire"):
        admit_feature_job(db, kind, spec, dataset_id, owner_actor)
    elif kind == "profile" and spec.get("mode") == "understanding" and owner_actor is not None:
        return pending_understanding_job(db, dataset_id, owner_actor, spec_json)
    # 실패한 멱등성 요청의 새 테이블 예약은 같은 트랜잭션에서 롤백된다.
    if reserve_iceberg_table is not None:
        store._reserve_iceberg_table_in_transaction(db, reserve_iceberg_table, owner_actor)
    return None
