"""Feast 등록 이력의 조회와 접수 동시성. Registry 실행은 별도 Feature Runtime이 맡는다."""

from sqlalchemy import Connection, bindparam, text

from .errors import PlatformError


def blocked_registration_ids(db: Connection, job_ids: list[str], *, include_failed: bool = True) -> set[str]:
    """폐기·실패 중 신규 조회를 허용하지 않는 등록을 같은 규칙으로 조회한다."""
    if not job_ids:
        return set()
    statement = text(
        "SELECT r.spec::jsonb->>'registration_job_id' FROM jobs r "
        "WHERE r.kind='feature_retire' AND ("
        "r.status IN ('Queued','Running','Succeeded') "
        "OR (:include_failed AND r.status='Failed' AND EXISTS "
        "(SELECT 1 FROM attempts a WHERE a.job_id=r.id))) "
        "AND r.spec::jsonb->>'registration_job_id' IN :ids"
    ).bindparams(bindparam("ids", expanding=True))
    return set(db.execute(statement, {"ids": job_ids, "include_failed": include_failed}).scalars())


def admit_feature_job(db: Connection, kind: str, spec: dict, dataset_id: str | None,
                      owner_actor: str | None) -> None:
    """등록 행을 잠근 상태에서 신규 조회 또는 폐기의 가능 여부를 확정한다."""
    # Feature 조회·폐기의 접수는 같은 등록 Job 행 잠금으로 직렬화한다.
    # 폐기가 Queued인 순간부터 신규 조회를 차단하므로 Registry 삭제가
    # 이미 접수된 조회를 놓치거나 삭제 중 새 조회가 유입되는 경합을 없앤다.
    if kind in ("feature_retrieve", "feature_retire"):
        registration_id = spec["registration_job_id"]
        registration = db.execute(
            text(
                "SELECT kind,status,dataset_id,owner_actor FROM jobs "
                "WHERE id=:id FOR UPDATE"
            ),
            {"id": registration_id},
        ).mappings().first()
        required_statuses = (
            ("Succeeded",) if kind == "feature_retrieve"
            else ("Succeeded", "Failed", "Cancelled")
        )
        if (
            registration is None
            or registration["kind"] != "feature_register"
            or registration["status"] not in required_statuses
            or registration["dataset_id"] != dataset_id
            or registration["owner_actor"] != owner_actor
        ):
            raise PlatformError("SOS-API-CONFLICT")
        if registration_id in blocked_registration_ids(
            db, [registration_id], include_failed=kind == "feature_retrieve"
        ):
            raise PlatformError("SOS-API-CONFLICT")


class FeatureStoreMixin:
    """Feast 등록·폐기의 SOS 이력 조회."""

    def blocked_feature_registration_ids(self, job_ids: list[str], *, include_failed: bool = True) -> set[str]:
        with self.connection() as db:
            return blocked_registration_ids(db, job_ids, include_failed=include_failed)

    def retired_feature_registration_ids(self, job_ids: list[str]) -> set[str]:
        """SOS에서 명시적으로 확정된 Feast 등록 폐기 Job만 인정한다."""
        if not job_ids:
            return set()
        query = text(
            "SELECT spec::jsonb->>'registration_job_id' FROM jobs "
            "WHERE kind='feature_retire' AND status='Succeeded' "
            "AND spec::jsonb->>'registration_job_id' IN :ids"
        ).bindparams(bindparam("ids", expanding=True))
        with self.connection() as db:
            return set(db.execute(query, {"ids": job_ids}).scalars())

