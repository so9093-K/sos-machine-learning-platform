"""등록 Feature 입력·권한·Job 응답의 중요한 계약만 빠르게 확인한다."""


import pytest


def test_worker_checks_pinned_source_owner():
    from sos_platform.feast_features import verify_pinned_owner

    source = {"owner_actor": "researcher"}
    verify_pinned_owner(source, {"feature_source_owner": "researcher"}, "feature_source_owner")
    with pytest.raises(ValueError):
        verify_pinned_owner(source, {"feature_source_owner": "other"}, "feature_source_owner")
