"""불변 관측치 ID 부여 Transform의 데이터·보안·게시 의미 회귀 테스트."""

from uuid import UUID

import polars as pl
from test_ml_scoring_temporal import scoring_env  # noqa: F401 — 공유 픽스처

from sos_platform.observation_preparation import materialize_observation_ids


def _frame(size: int = 31) -> pl.LazyFrame:
    # 동일 관측치 내용이어도 원본의 서로 다른 행은 다른 불투명 ID가 필요하다.
    return pl.DataFrame({
        "value": [3.0] * size,
        "user_name": ["private"] * size,
        "host_ip": ["192.0.2.17"] * size,
    }).lazy()


def test_published_file_preserves_rows_and_uuid_across_rereads(tmp_path):
    path = tmp_path / "prepared.parquet"
    evidence = materialize_observation_ids(
        _frame(), path, column="observation_uuid"
    )
    first = pl.read_parquet(path)
    second = pl.read_parquet(path)
    assert first.equals(second)
    assert first.height == 31
    assert first["user_name"].to_list() == ["private"] * 31
    assert first["host_ip"].to_list() == ["192.0.2.17"] * 31
    assert first["value"].to_list() == [3.0] * 31
    values = first["observation_uuid"].to_list()
    assert len(set(values)) == 31
    assert all(UUID(value).version == 4 and str(UUID(value)) == value for value in values)
    assert evidence["input_rows"] == evidence["output_rows"] == 31
    assert evidence["observation_identity"]["stability"] == (
        "within_published_dataset_revision"
    )
    assert evidence["observation_identity"]["issuance"] == "random_uuid4_at_materialization"
