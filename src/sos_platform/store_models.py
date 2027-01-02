"""모델과 독립 Scoring Result의 영속 조회 계약."""

import json
from collections.abc import Mapping

from sqlalchemy import bindparam, text

from .analysis_topics import topics
from .errors import ERRORS, InvalidRequestError
from .ml_policy_contract import require_matching_score_contract
from .model_use import GROUP_ARCHIVED, GROUP_JOIN, USABLE_SQL, locked_model, use_blocked
from .store_administration import now

MODEL_JSON_FIELDS = ("features", "params", "training_score_summary", "runtime")
# 조회에만 필요한 이름·설명. 모델 실행 원본과 제공 범위의 판정은 변경하지 않는다.
MODEL_DISPLAY_FIELDS = (
    "g.title AS group_title, g.description AS group_description, "
    "o.title AS offering_title, o.description AS offering_description"
)


POLICY_SOURCE_FIELDS = (
    "s.dataset_id AS ref_dataset_id, s.dataset_version AS ref_dataset_version, "
    "s.created_at AS ref_created_at, s.row_count AS ref_row_count, d.name AS ref_dataset_name"
)


def _policy_source(row: Mapping) -> dict | None:
    """보정 결과를 읽을 수 있을 때만 산정 문맥을 표시한다."""
    if row.get("ref_dataset_id") is None:
        return None
    return {"dataset_id": row["ref_dataset_id"], "dataset_name": row["ref_dataset_name"],
            "dataset_version": row["ref_dataset_version"], "created_at": row["ref_created_at"],
            "row_count": row["ref_row_count"]}


def _policy_item(row: Mapping) -> dict:
    item = {key: value for key, value in row.items() if not key.startswith("ref_")}
    item["decision_summary"] = json.loads(item["decision_summary"])
    return item


class ModelOfferingUnavailable(Exception):
    """제공할 수 없는 모델 상태. 사유 문장은 사용자 안내에 그대로 쓴다."""


def _evaluation_item(row) -> dict:
    item = dict(row)
    for field in ("decision_metrics", "ranking_metrics"):
        if item[field] is not None:
            item[field] = json.loads(item[field])
    return item


def _latest_policy_evaluations(db, scoring_result_id: str, policy_ids: list[str], owner_actor: str | None) -> dict:
    """현재 평가 대상의 기준별 최신 평가. 산정 Dataset의 다른 평가를 가져오지 않는다."""
    if not policy_ids:
        return {}
    owned = "" if owner_actor is None else " AND owner_actor=:owner"
    rows = db.execute(text(
        "SELECT * FROM (SELECT e.*,ROW_NUMBER() OVER (PARTITION BY policy_revision_id "
        "ORDER BY created_at DESC,id DESC) AS recency FROM evaluation_revisions e "
        "WHERE scoring_result_id=:scoring AND policy_revision_id IN :policies" + owned
        + ") latest WHERE recency=1"
    ).bindparams(bindparam("policies", expanding=True)), {
        "scoring": scoring_result_id, "policies": policy_ids,
        **({} if owner_actor is None else {"owner": owner_actor}),
    }).mappings().all()
    return {row["policy_revision_id"]: _evaluation_item(row) for row in rows}


def _model_evaluation_item(row) -> dict:
    item = _evaluation_item(row)
    policy = {field: item.pop(f"policy_{field}")
              for field in ("scoring_result_id", "mode", "threshold", "alert_fraction")}
    return {**item, "policy": policy if item["policy_revision_id"] else None}


def _model_item(row) -> dict:
    item = dict(row)
    for field in MODEL_JSON_FIELDS:
        item[field] = json.loads(item[field])
    # SOS가 학습한 판본은 출처 기록이 없다. 출처는 학습 Job·Dataset이다.
    item["source"] = json.loads(item["source"]) if item.get("source") else None
    return item


# 공개 평가 근거로 보이는 판정 집계. 관측값·Dataset이 아니라 집계 수치만 공개한다.
PUBLISHED_DECISION_FIELDS = (
    "score_count", "threshold", "alert_rate", "predicted_anomalies", "predicted_positive", "evaluation_kind",
    "true_positives", "false_positives", "false_negatives", "precision", "recall", "f1",
)


def check_publishable_evaluation(
    row: Mapping | None, revision_id: str, actor_id: str, privileged: bool,
) -> None:
    """공개할 수 있는 평가: 이 판본의 Scoring으로 만든 평가이고, 요청 계정이 열람할 수 있어야 한다."""
    if row is None or row["model_revision_id"] != revision_id:
        raise InvalidRequestError("이 모델 판본의 점수로 만든 평가만 공개할 수 있습니다.")
    if not privileged and row["owner_actor"] != actor_id:
        raise InvalidRequestError("이 계정이 만든 평가만 공개할 수 있습니다.")


def published_evaluation(row: Mapping) -> dict:
    """소비자에게 보이는 공개 평가 요약. 평가에 쓴 Dataset·Scoring 식별자는 포함하지 않는다."""
    decision = json.loads(row["decision_metrics"])
    return {
        "evaluation_revision_id": row["evaluation_revision_id"],
        "note": row["note"],
        "published_at": row["published_at"],
        "evaluated_at": row["created_at"],
        "label_coverage": row["label_coverage"],
        "policy": None if row["policy_mode"] is None else {
            "mode": row["policy_mode"], "threshold": row["policy_threshold"],
            "alert_fraction": row["policy_alert_fraction"],
        },
        "decision_metrics": {key: decision.get(key) for key in PUBLISHED_DECISION_FIELDS},
        "ranking_metrics": json.loads(row["ranking_metrics"]) if row["ranking_metrics"] else None,
    }


# 공개 기록에 포함하는 분석 요약. 원본 Dataset 식별자가 든 항목과 새 내부 항목은 자동 공개하지 않는다.
PUBLISHED_SUMMARY_FIELDS = (
    "score_count", "score_mean", "score_min", "score_max", "score_scale", "histogram",
    "observation_time_column", "observation_time_description", "observation_time_kind",
    "observation_group_column", "observation_group_label", "predicted_positive", "predicted_negative",
    "threshold", "mean_absolute_error", "mean_absolute_percentage_error",
)


def check_publishable_record(row: Mapping | None, actor_id: str, privileged: bool) -> None:
    """공개할 수 있는 분석: 이 판본이나 같은 모델 그룹의 판본으로 만들었고, 요청 계정이 열람할 수 있어야 한다."""
    if row is None or not row["same_group"]:
        raise InvalidRequestError("이 모델 그룹의 판본으로 만든 분석만 공개할 수 있습니다.")
    if not privileged and row["owner_actor"] != actor_id:
        raise InvalidRequestError("이 계정이 만든 분석만 공개할 수 있습니다.")


def published_record(row: Mapping, actor_id: str, privileged: bool) -> dict:
    """모델 이용자에게 보이는 공개 기록. 원본 Dataset·실행 기록의 식별자는 포함하지 않는다."""
    summary = json.loads(row["score_summary"])
    return {
        "note": row["note"],
        "published_at": row["published_at"],
        "public_source_id": row["public_source_id"],
        "can_open_analysis": privileged or row["owner_actor"] == actor_id,
        "result": {
            **{key: row[key] for key in ("id", "model_revision_id", "row_count", "score_direction",
                                         "label_column", "created_at")},
            "feature_names": json.loads(row["feature_names"]),
            "score_summary": {key: summary[key] for key in PUBLISHED_SUMMARY_FIELDS if key in summary},
        },
    }


class ModelStoreMixin:
    """모델 및 점수 결과 게시 자체는 Job 종료 트랜잭션이 수행한다."""

    def get_model_revision(self, revision_id: str) -> dict | None:
        """실행 파일을 로딩하지 않고 모델 메타데이터만 조회한다."""
        with self.connection() as db:
            row = db.execute(text(
                f"SELECT m.*, {GROUP_ARCHIVED}, {MODEL_DISPLAY_FIELDS} FROM model_revisions m "
                f"{GROUP_JOIN} LEFT JOIN model_offerings o ON o.model_revision_id=m.id WHERE m.id=:id"
            ), {"id": revision_id}).mappings().first()
        return None if row is None else _model_item(row)

    def update_model_topic(
        self, revision_id: str, *, topic_id: str | None, actor_id: str, actor_type: str,
        owner_actor: str | None,
    ) -> None:
        """소유권을 같은 트랜잭션에서 확인하고 조회용 분석 목적만 바꾼다."""
        with self.connection() as db:
            row = db.execute(text(
                "SELECT owner_actor,lifecycle_state,topic_id FROM model_revisions WHERE id=:id FOR UPDATE"
            ), {"id": revision_id}).mappings().first()
            if row is None or (owner_actor is not None and row["owner_actor"] != owner_actor):
                raise LookupError(revision_id)
            if row["lifecycle_state"] != "Active":
                raise ValueError("삭제 중이거나 삭제된 모델의 주제는 변경할 수 없습니다.")
            if row["topic_id"] == topic_id:
                return
            db.execute(text("UPDATE model_revisions SET topic_id=:topic WHERE id=:id"),
                       {"topic": topic_id, "id": revision_id})
            self._audit(
                db, actor_id=actor_id, actor_type=actor_type, action="model.topic",
                resource_type="model", resource_id=revision_id,
            )

    def get_model_offering(self, revision_id: str) -> dict | None:
        """제공 중이거나 제공이 중단된 판본의 기록. 제공한 적이 없으면 None이다."""
        with self.connection() as db:
            row = db.execute(
                text("SELECT * FROM model_offerings WHERE model_revision_id=:id"),
                {"id": revision_id},
            ).mappings().first()
        return None if row is None else dict(row)

    def list_model_offerings(self, *, limit: int, before: dict | None = None,
                             topic_id: str | None = None, search: str | None = None,
                             actor_id: str | None = None, privileged: bool = False) -> list[dict]:
        """제공 중인 판본의 조회 조건을 페이지 제한 전에 적용한다."""
        filters = ["o.withdrawn_at IS NULL", USABLE_SQL]
        params: dict = {"limit": limit}
        bindings = []
        if topic_id is not None:
            filters.append("m.topic_id=:topic_id")
            params["topic_id"] = topic_id
        if search and (term := search.strip().lower()):
            params.update(search=term, actor_id=actor_id, privileged=privileged)
            visible_group = "CASE WHEN m.registry_key <> 'default' AND (:privileged OR m.owner_actor=:actor_id) THEN g.title END"
            columns = (f"COALESCE(o.title,{visible_group},'')", "o.description", "m.id",
                       "replace(m.algorithm,'_',' ')", "m.algorithm", "m.topic_id", "m.registry_version",
                       "concat('v',m.registry_version)")
            matches = [f"strpos(lower(coalesce({column},'')), :search)>0" for column in columns]
            matching_topics = [item["id"] for item in topics() if term in item["name"].lower()]
            if matching_topics:
                matches.append("m.topic_id IN :search_topics")
                params["search_topics"] = matching_topics
                bindings.append(bindparam("search_topics", expanding=True))
            filters.append("(" + " OR ".join(matches) + ")")
        if before:
            filters.append("(o.offered_at, o.model_revision_id) < (:created_at, :id)")
            params.update(created_at=before["created_at"], id=before["id"])
        with self.connection() as db:
            rows = db.execute(text(
                f"SELECT o.offered_by, o.offered_at, m.*, {MODEL_DISPLAY_FIELDS}, "
                f"{GROUP_ARCHIVED} FROM model_offerings o JOIN model_revisions m "
                f"ON m.id=o.model_revision_id {GROUP_JOIN} "
                "WHERE " + " AND ".join(filters) + " "
                "ORDER BY o.offered_at DESC, o.model_revision_id DESC LIMIT :limit"
            ).bindparams(*bindings), params).mappings().all()
        items = []
        for row in rows:
            model = _model_item({key: value for key, value in row.items()
                                 if key not in ("offered_by", "offered_at")})
            # 페이지 커서는 제공 시각과 판본 ID를 사용한다.
            items.append({
                "id": model["id"], "created_at": row["offered_at"], "model": model,
                "description": row["offering_description"],
                "offered_by": row["offered_by"], "offered_at": row["offered_at"],
            })
        return items

    def offer_model(
        self, revision_id: str, *, description: str, actor_id: str, actor_type: str,
        owner_actor: str | None, title: str | None = None,
    ) -> dict:
        """모델 행을 잠근 상태에서 소유·사용 가능 상태를 다시 확인하고 제공 기록을 갱신한다.

        owner_actor가 주어지면 그 Actor가 소유한 판본만 제공한다. 관리자는 None을 전달한다.
        """
        with self.connection() as db:
            model = locked_model(db, revision_id, for_update=True)
            if model is None or (owner_actor is not None and model["owner_actor"] != owner_actor):
                raise LookupError(revision_id)
            blocked = use_blocked(model)
            if blocked:
                raise ModelOfferingUnavailable(ERRORS[blocked].message)
            at = now()
            db.execute(text(
                "INSERT INTO model_offerings"
                "(model_revision_id,description,title,offered_by,offered_at,withdrawn_by,withdrawn_at) "
                "VALUES(:id,:description,:title,:actor,:at,NULL,NULL) "
                "ON CONFLICT (model_revision_id) DO UPDATE SET description=:description,"
                "title=COALESCE(:title,model_offerings.title),"
                "offered_by=:actor,offered_at=:at,withdrawn_by=NULL,withdrawn_at=NULL"
            ), {"id": revision_id, "description": description, "title": title, "actor": actor_id, "at": at})
            self._audit(
                db, actor_id=actor_id, actor_type=actor_type, action="model.offer",
                resource_type="model", resource_id=revision_id,
            )
        return self.get_model_offering(revision_id)

    def set_offering_evaluations(
        self, revision_id: str, items: list[dict], *, actor_id: str, actor_type: str,
        owner_actor: str | None, privileged: bool,
    ) -> list[dict]:
        """공개할 평가 목록을 통째로 바꾼다. 평가마다 같은 판본·열람 권한을 확인한다.

        owner_actor가 주어지면 그 Actor가 소유한 판본만 바꾼다. 관리자는 None을 전달한다.
        """
        with self.connection() as db:
            self._lock_owned_revision(db, revision_id, owner_actor)
            for item in items:
                row = db.execute(text(
                    "SELECT e.owner_actor, s.model_revision_id FROM evaluation_revisions e "
                    "JOIN scoring_results s ON s.id=e.scoring_result_id WHERE e.id=:id"
                ), {"id": item["evaluation_revision_id"]}).mappings().first()
                check_publishable_evaluation(row, revision_id, actor_id, privileged)
            db.execute(text("DELETE FROM model_offering_evaluations WHERE model_revision_id=:id"),
                       {"id": revision_id})
            at = now()
            for position, item in enumerate(items):
                db.execute(text(
                    "INSERT INTO model_offering_evaluations(model_revision_id,evaluation_revision_id,"
                    "note,position,published_by,published_at) VALUES(:id,:evaluation,:note,:position,"
                    ":actor,:at)"
                ), {"id": revision_id, "evaluation": item["evaluation_revision_id"],
                    "note": item["note"], "position": position, "actor": actor_id, "at": at})
            self._audit(
                db, actor_id=actor_id, actor_type=actor_type, action="model.offer_evaluations",
                resource_type="model", resource_id=revision_id, reason=f"evaluations={len(items)}",
            )
        return self.list_offering_evaluations(revision_id)

    def list_offering_evaluations(self, revision_id: str) -> list[dict]:
        """공급자가 공개한 평가 요약을 공개한 순서대로 반환한다."""
        with self.connection() as db:
            rows = db.execute(text(
                "SELECT o.evaluation_revision_id, o.note, o.published_at, e.created_at, "
                "e.label_coverage, e.decision_metrics, e.ranking_metrics, p.mode AS policy_mode, "
                "p.threshold AS policy_threshold, p.alert_fraction AS policy_alert_fraction "
                "FROM model_offering_evaluations o "
                "JOIN evaluation_revisions e ON e.id=o.evaluation_revision_id "
                "LEFT JOIN decision_policy_revisions p ON p.id=e.policy_revision_id "
                "WHERE o.model_revision_id=:id ORDER BY o.position"
            ), {"id": revision_id}).mappings().all()
        return [published_evaluation(row) for row in rows]

    @staticmethod
    def _lock_owned_revision(db, revision_id: str, owner_actor: str | None) -> None:
        """제공 정보를 바꾸는 동안 모델 행을 잠근다. owner_actor가 None이면 관리자다."""
        model = db.execute(
            text("SELECT owner_actor FROM model_revisions WHERE id=:id FOR UPDATE"), {"id": revision_id},
        ).mappings().first()
        if model is None or (owner_actor is not None and model["owner_actor"] != owner_actor):
            raise LookupError(revision_id)

    def set_offering_records(
        self, revision_id: str, items: list[dict], *, actor_id: str, actor_type: str,
        owner_actor: str | None, privileged: bool,
    ) -> None:
        """모델과 함께 공개할 분석 목록을 통째로 바꾼다. owner_actor가 주어지면 그 Actor가 소유한 판본만 바꾼다."""
        with self.connection() as db:
            self._lock_owned_revision(db, revision_id, owner_actor)
            for item in items:
                row = db.execute(text(
                    "SELECT s.owner_actor, (m.owner_actor IS NOT DISTINCT FROM t.owner_actor "
                    "AND m.registry_key=t.registry_key) AS same_group FROM scoring_results s "
                    "JOIN model_revisions m ON m.id=s.model_revision_id "
                    "JOIN model_revisions t ON t.id=:model WHERE s.id=:id"
                ), {"id": item["scoring_result_id"], "model": revision_id}).mappings().first()
                check_publishable_record(row, actor_id, privileged)
            db.execute(text("DELETE FROM model_offering_records WHERE model_revision_id=:id"), {"id": revision_id})
            at = now()
            for position, item in enumerate(items):
                db.execute(text(
                    "INSERT INTO model_offering_records(model_revision_id,scoring_result_id,note,position,"
                    "published_by,published_at) VALUES(:id,:result,:note,:position,:actor,:at)"
                ), {"id": revision_id, "result": item["scoring_result_id"], "note": item["note"],
                    "position": position, "actor": actor_id, "at": at})
            self._audit(
                db, actor_id=actor_id, actor_type=actor_type, action="model.offer_records",
                resource_type="model", resource_id=revision_id,
                reason="results=" + ",".join(item["scoring_result_id"] for item in items),
            )

    def list_offering_records(self, revision_id: str, *, actor_id: str, privileged: bool) -> list[dict]:
        """제공자가 공개한 분석을 정한 순서대로 반환한다."""
        with self.connection() as db:
            rows = db.execute(text(
                "SELECT r.note, r.published_at, s.owner_actor, s.id, s.model_revision_id, s.row_count, s.score_direction, "
                "s.label_column, s.created_at, s.feature_names, s.score_summary, "
                "j.result::jsonb->'public_source'->>'id' AS public_source_id "
                "FROM model_offering_records r JOIN scoring_results s ON s.id=r.scoring_result_id "
                "JOIN datasets d ON d.id=s.dataset_id LEFT JOIN jobs j ON j.id=d.source_job_id "
                "WHERE r.model_revision_id=:id ORDER BY r.position"
            ), {"id": revision_id}).mappings().all()
        return [published_record(row, actor_id, privileged) for row in rows]

    def is_published_result(self, result_id: str) -> bool:
        """지금 제공 중인 모델과 함께 공개한 분석인지 여부. 제공을 중단하면 공개도 멈춘다."""
        with self.connection() as db:
            return bool(db.execute(text(
                "SELECT EXISTS(SELECT 1 FROM model_offering_records r JOIN model_offerings o "
                "ON o.model_revision_id=r.model_revision_id "
                "WHERE r.scoring_result_id=:id AND o.withdrawn_at IS NULL)"
            ), {"id": result_id}).scalar_one())

    def set_offering_outlook(
        self, revision_id: str, *, source: str, inputs: list[dict], actor_id: str, actor_type: str,
        owner_actor: str | None,
    ) -> None:
        """제공 모델의 전망 입력을 새 값으로 교체한다. 이전 전망은 남기지 않는다."""
        with self.connection() as db:
            self._lock_owned_revision(db, revision_id, owner_actor)
            offered = db.execute(text(
                "SELECT 1 FROM model_offerings WHERE model_revision_id=:id AND withdrawn_at IS NULL"
            ), {"id": revision_id}).scalar_one_or_none()
            if offered is None:
                raise ModelOfferingUnavailable("제공 중인 모델에만 전망을 등록할 수 있습니다.")
            db.execute(text(
                "INSERT INTO model_offering_outlooks(model_revision_id,source,inputs,published_by,published_at) "
                "VALUES(:id,:source,:inputs,:actor,:at) ON CONFLICT (model_revision_id) DO UPDATE SET "
                "source=:source,inputs=:inputs,published_by=:actor,published_at=:at"
            ), {"id": revision_id, "source": source, "inputs": json.dumps(inputs, ensure_ascii=False),
                "actor": actor_id, "at": now()})
            self._audit(
                db, actor_id=actor_id, actor_type=actor_type, action="model.offer_outlook",
                resource_type="model", resource_id=revision_id, reason=f"inputs={len(inputs)}",
            )

    def get_offering_outlook(self, revision_id: str) -> dict | None:
        with self.connection() as db:
            row = db.execute(text(
                "SELECT source, inputs, published_at FROM model_offering_outlooks WHERE model_revision_id=:id"
            ), {"id": revision_id}).mappings().first()
        return None if row is None else {**row, "inputs": json.loads(row["inputs"])}

    def withdraw_model_offering(
        self, revision_id: str, *, actor_id: str, actor_type: str, owner_actor: str | None,
    ) -> dict | None:
        """새 계산에서만 제외한다. 이미 만든 사용자 결과와 제공 기록은 유지한다."""
        with self.connection() as db:
            self._lock_owned_revision(db, revision_id, owner_actor)
            updated = db.execute(text(
                "UPDATE model_offerings SET withdrawn_by=:actor,withdrawn_at=:at "
                "WHERE model_revision_id=:id AND withdrawn_at IS NULL"
            ), {"id": revision_id, "actor": actor_id, "at": now()})
            if updated.rowcount:
                self._audit(
                    db, actor_id=actor_id, actor_type=actor_type,
                    action="model.offer_withdrawn", resource_type="model", resource_id=revision_id,
                )
        return self.get_model_offering(revision_id)

    def scoring_observation_parts(self, result_id: str) -> list[dict]:
        """Scoring 결과의 관측값 색인 조각(order·position). 색인이 아직 없으면 빈 목록이다."""
        with self.connection() as db:
            return [dict(row) for row in db.execute(text(
                "SELECT * FROM scoring_observation_parts WHERE scoring_result_id=:id "
                "ORDER BY kind, part"
            ), {"id": result_id}).mappings()]

    def get_scoring_result(self, result_id: str) -> dict | None:
        """Scoring Artifact 바이트와 독립된 판본·평가 근거를 반환한다."""
        with self.connection() as db:
            row = (
                db.execute(text("SELECT * FROM scoring_results WHERE id=:id"), {"id": result_id})
                .mappings()
                .first()
            )
        if row is None:
            return None
        item = dict(row)
        for field in ("feature_names", "score_summary", "ranking_metrics"):
            if item[field] is not None:
                item[field] = json.loads(item[field])
        return item

    def list_scoring_comparisons(
        self, target: dict, *, owner_actor: str | None, limit: int, before: dict | None = None,
    ) -> list[dict]:
        """같은 불변 데이터 판본과 분석 범위의 모델 결과만 페이지 조회한다."""
        scope = target["score_summary"].get("temporal_scope")
        scope = {key: value for key, value in scope.items() if key != "model_revision_id"} if scope else None
        classification = target["score_direction"] == "higher_is_more_positive"
        params = {"dataset": target["dataset_id"], "version": target["dataset_version"],
                  "direction": target["score_direction"], "rows": target["row_count"],
                  "label": target["label_column"], "owner": owner_actor, "limit": limit,
                  "id": target["id"], "model": target["model_revision_id"],
                  "scope": json.dumps(scope) if scope is not None else None}
        owner = "" if owner_actor is None else " AND s.owner_actor=:owner"
        older = " AND (s.created_at,s.id)<(:before_created_at,:before_id)" if before else ""
        if before:
            params.update(before_created_at=before["created_at"], before_id=before["id"])
        same_classes = (
            "AND CAST(m.runtime AS jsonb)->'classification'->'labels' = "
            "CAST(target.runtime AS jsonb)->'classification'->'labels' "
            if classification else ""
        )
        with self.connection() as db:
            candidates = db.execute(text(
                "SELECT s.* FROM scoring_results s "
                "JOIN model_revisions m ON m.id=s.model_revision_id "
                "JOIN model_revisions target ON target.id=:model "
                "WHERE s.dataset_id=:dataset AND s.dataset_version=:version AND s.score_direction=:direction "
                "AND s.row_count=:rows AND s.label_column IS NOT DISTINCT FROM :label AND s.id<>:id "
                + same_classes +
                "AND ((CAST(s.score_summary AS jsonb)->'temporal_scope') - 'model_revision_id') "
                "IS NOT DISTINCT FROM CAST(:scope AS jsonb)"
                + owner + older + " ORDER BY s.created_at DESC,s.id DESC LIMIT :limit"
            ), params).mappings().all()
        items = []
        for row in candidates:
            item = dict(row)
            for field in ("feature_names", "score_summary", "ranking_metrics"):
                if item[field] is not None:
                    item[field] = json.loads(item[field])
            items.append(item)
        return items

    def get_decision_policy_revision(self, revision_id: str) -> dict | None:
        """정책 경계를 모델·원본 점수 결과와 독립적으로 조회한다."""
        with self.connection() as db:
            row = (
                db.execute(
                    text("SELECT * FROM decision_policy_revisions WHERE id=:id"),
                    {"id": revision_id},
                )
                .mappings()
                .first()
            )
        if row is None:
            return None
        item = dict(row)
        item["decision_summary"] = json.loads(item["decision_summary"])
        return item

    def list_model_evaluations(
        self, revision_id: str, *, owner_actor: str | None, limit: int,
        before: dict | None = None,
    ) -> list[dict]:
        """평가의 실제 Scoring 참조로 모델을 대조하고 열람 가능한 판본만 반환한다.

        항목마다 평가한 Dataset 이름과 판정 기준의 조건을 함께 반환한다. 기준 없는 평가의 `policy`는 None이다.
        """
        filters = ["s.model_revision_id=:model"]
        params = {"model": revision_id, "limit": limit}
        if owner_actor is not None:
            filters.append("e.owner_actor=:owner")
            params["owner"] = owner_actor
        if before:
            filters.append("(e.created_at,e.id) < (:created_at,:id)")
            params.update(before)
        with self.connection() as db:
            rows = db.execute(text(
                "SELECT e.*,d.name AS dataset_name,p.scoring_result_id AS policy_scoring_result_id,"
                "p.mode AS policy_mode,p.threshold AS policy_threshold,"
                "p.alert_fraction AS policy_alert_fraction FROM evaluation_revisions e "
                "JOIN scoring_results s ON s.id=e.scoring_result_id "
                "JOIN datasets d ON d.id=s.dataset_id "
                "LEFT JOIN decision_policy_revisions p ON p.id=e.policy_revision_id "
                "WHERE " + " AND ".join(filters) + " "
                "ORDER BY e.created_at DESC,e.id DESC LIMIT :limit"
            ), params).mappings().all()
        return [_model_evaluation_item(row) for row in rows]

    def list_applied_policies(
        self, scoring_result_id: str, *, owner_actor: str | None, limit: int,
        before: dict | None = None,
    ) -> list[dict]:
        """한 점수 결과에 적용된 판정 기준과 그 점수에서의 검토량·최신 평가를 반환한다.

        이 점수에서 만든 기준과, 다른 점수에서 만들어 이 점수의 평가에 쓴 기준이 대상이다. 재사용한 기준의
        `decision_summary`는 다른 점수의 집계이므로 검토량은 이 점수의 평가에서만 읽는다.

        Args:
            scoring_result_id: 조회 권한을 확인한 점수 결과.
            owner_actor: 기준과 평가의 소유자 범위. None이면 전체.
            limit: 최대 기준 수. 점수 결과와 소유자로 범위를 제한한 뒤에 적용한다.
            before: 이전 페이지 마지막 기준의 `created_at`·`id`.

        Returns:
            list[dict]: 기준 생성 시각의 내림차순. `evaluation`은 이 점수를 평가하지 않았으면 None이다.
        """
        owned = "" if owner_actor is None else " AND owner_actor=:owner"
        params = {"scoring": scoring_result_id, "limit": limit}
        if owner_actor is not None:
            params["owner"] = owner_actor
        older = ""
        if before:
            older = " AND (created_at,id) < (:created_at,:id)"
            params.update(before)
        with self.connection() as db:
            source_owned = "" if owner_actor is None else " AND s.owner_actor=:owner"
            dataset_owned = "" if owner_actor is None else " AND d.owner_actor=:owner"
            policies = db.execute(text(
                f"SELECT p.*, {POLICY_SOURCE_FIELDS} FROM ("
                "SELECT * FROM decision_policy_revisions WHERE id IN ("
                "SELECT id FROM decision_policy_revisions WHERE scoring_result_id=:scoring "
                "UNION SELECT policy_revision_id FROM evaluation_revisions "
                "WHERE scoring_result_id=:scoring AND policy_revision_id IS NOT NULL" + owned + ")"
                + owned + older + " ORDER BY created_at DESC,id DESC LIMIT :limit) p "
                "LEFT JOIN scoring_results s ON s.id=p.scoring_result_id" + source_owned
                + " LEFT JOIN datasets d ON d.id=s.dataset_id" + dataset_owned
                + " ORDER BY p.created_at DESC,p.id DESC"
            ), params).mappings().all()
            latest = _latest_policy_evaluations(db, scoring_result_id, [row["id"] for row in policies], owner_actor)
        items = []
        for row in policies:
            policy = _policy_item(row)
            evaluation = latest.get(policy["id"])
            items.append({
                "id": policy["id"], "created_at": policy["created_at"],
                "policy": policy, "evaluation": evaluation, "source": _policy_source(row),
                "review": evaluation["decision_metrics"] if evaluation else policy["decision_summary"],
            })
        return items

    def list_reusable_policies(
        self, target: dict, *, owner_actor: str | None, limit: int, before: dict | None = None,
        scope: str = "all", search: str = "", policy_id: str | None = None,
    ) -> list[dict]:
        """조회 가능한 보정 결과와 기준 중 현재 점수 계약에 맞는 항목을 반환한다.

        모델 ID는 후보의 조회 범위를 줄이는 조건이다. 실제 적합성은 평가 접수·실행의 동일 함수로
        판정하고, 적합한 항목을 채운 뒤 페이지를 자른다. Dataset 이름은 원본 열람 권한이 있을 때만 제공한다.
        """
        filters = ["s.model_revision_id=:model"]
        params = {"model": target["model_revision_id"]}
        dataset_join = "LEFT JOIN datasets d ON d.id=s.dataset_id"
        if owner_actor is not None:
            filters.extend(["p.owner_actor=:owner", "s.owner_actor=:owner"])
            dataset_join += " AND d.owner_actor=:owner"
            params["owner"] = owner_actor
        if scope != "all":
            filters.append("s.id = :target" if scope == "current" else "s.id <> :target")
            params["target"] = target["id"]
        if policy_id:
            filters.append("p.id=:policy")
            params["policy"] = policy_id
        if search.strip():
            filters.append("LOWER(d.name) LIKE :search ESCAPE '!'")
            escaped = search.strip().lower().replace("!", "!!").replace("%", "!%").replace("_", "!_")
            params["search"] = "%" + escaped + "%"
        rows = []
        cursor = before
        batch = max(limit, 50)
        with self.connection() as db:
            while len(rows) < limit:
                page_filters = filters + (["(p.created_at,p.id) < (:created_at,:id)"] if cursor else [])
                candidates = db.execute(text(
                    "SELECT p.*, s.model_revision_id AS ref_model, s.score_direction AS ref_direction, "
                    "s.feature_names AS ref_features, s.score_summary AS ref_summary, "
                    f"{POLICY_SOURCE_FIELDS} "
                    "FROM decision_policy_revisions p JOIN scoring_results s ON s.id=p.scoring_result_id "
                    + dataset_join + " WHERE " + " AND ".join(page_filters)
                    + " ORDER BY p.created_at DESC,p.id DESC LIMIT :batch"
                ), {**params, **(cursor or {}), "batch": batch}).mappings().all()
                for row in candidates:
                    reference = {"model_revision_id": row["ref_model"], "score_direction": row["ref_direction"],
                                 "feature_names": json.loads(row["ref_features"]),
                                 "score_summary": json.loads(row["ref_summary"])}
                    try:
                        require_matching_score_contract(reference, target)
                    except ValueError:
                        continue
                    policy = _policy_item(row)
                    rows.append({
                        "id": policy["id"], "created_at": policy["created_at"], "policy": policy,
                        "source": _policy_source(row),
                    })
                    if len(rows) == limit:
                        break
                if len(candidates) < batch or len(rows) == limit:
                    break
                cursor = {"id": candidates[-1]["id"], "created_at": candidates[-1]["created_at"]}
            latest = _latest_policy_evaluations(db, target["id"], [item["id"] for item in rows], owner_actor)
        for item in rows:
            evaluation = latest.get(item["id"])
            same = item["policy"]["scoring_result_id"] == target["id"]
            item["target_review"] = (evaluation["decision_metrics"] if evaluation
                                     else item["policy"]["decision_summary"] if same else None)
            item["evaluation_id"] = evaluation["id"] if evaluation else None
        return rows

    def get_evaluation_revision(self, revision_id: str) -> dict | None:
        """평가 조건·레이블 커버리지·지표의 불변 근거."""
        with self.connection() as db:
            row = (
                db.execute(
                    text("SELECT * FROM evaluation_revisions WHERE id=:id"),
                    {"id": revision_id},
                )
                .mappings()
                .first()
            )
        if row is None:
            return None
        return _evaluation_item(row)

    def get_explanation_result(self, result_id: str) -> dict | None:
        """개별 점수 설명의 근거·민감도 결과를 조회한다."""
        with self.connection() as db:
            row = (
                db.execute(
                    text("SELECT * FROM explanation_results WHERE id=:id"),
                    {"id": result_id},
                )
                .mappings()
                .first()
            )
        if row is None:
            return None
        item = dict(row)
        item["output"] = json.loads(item["output"])
        return item
