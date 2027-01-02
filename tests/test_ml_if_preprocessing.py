"""IF 기준 전처리의 Train/Inference 의미와 실패 경계를 검증한다."""

import numpy as np
import pytest

from sos_platform.ml_if_preprocessing import fit_if_median_imputer


def test_training_only_medians_apply_to_unseen_missing_values():
    train = np.array([[1.0, 10.0], [np.nan, 20.0], [5.0, 30.0]])
    original = train.copy()
    fitted = fit_if_median_imputer(train, feature_names=["signal", "rate"])
    assert fitted.feature_names == ("signal", "rate")
    assert fitted.medians == (3.0, 20.0)
    np.testing.assert_array_equal(
        fitted.transform(train, feature_names=["signal", "rate"]),
        [[1.0, 10.0], [3.0, 20.0], [5.0, 30.0]],
    )
    np.testing.assert_array_equal(
        fitted.transform([[np.nan, np.nan], [1000.0, 2000.0]],
                         feature_names=["signal", "rate"]),
        [[3.0, 20.0], [1000.0, 2000.0]],
    )
    np.testing.assert_array_equal(train, original)


def test_feature_order_is_an_explicit_signature():
    fitted = fit_if_median_imputer([[1.0, 2.0], [3.0, 4.0]],
                                   feature_names=["first", "second"])
    with pytest.raises(ValueError, match="signature"):
        fitted.transform([[2.0, 1.0]], feature_names=["second", "first"])
