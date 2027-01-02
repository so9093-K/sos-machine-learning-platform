from types import SimpleNamespace

import numpy as np
import pytest

from sos_platform import ml_playground
from sos_platform.errors import InvalidRequestError
from sos_platform.ml_classifier_runtime import BinaryClassifier
from sos_platform.ml_input import ordered_playground_input
from sos_platform.ml_model_package import (
    package_runtime_fields,
    package_url_classifier,
    read_manifest,
    restore_package,
)
from sos_platform.ml_outputs import response_matches, revision_output_contract
from sos_platform.ml_url_training import inputs, make_estimator
from sos_platform.model_artifacts import SAFE_LOADING, SKOPS


@pytest.mark.parametrize("algorithm", ["logistic_regression", "hist_gradient_boosting"])
def test_classification_package_and_playground_use_same_output(tmp_path, monkeypatch, algorithm):
    """문자열 입력 계약과 안전한 모델 패키지로 실제 이진 분류 결과를 복원한다."""
    urls = ["https://example.org/docs", "https://example.net/news",
            "https://example.org/about", "https://example.net/articles"] * 12
    labels = [0, 1, 0, 1] * 12
    estimator = make_estimator(algorithm).fit(inputs(algorithm, urls), labels)
    files = package_url_classifier(estimator, algorithm, feature="url", labels=["class A", "class B"],
                                   threshold=0.5)
    manifest = read_manifest(files["sos_model.json"])
    path = tmp_path / "estimator.skops"
    path.write_bytes(files[path.name])
    runtime = {**manifest["runtime"], **package_runtime_fields(manifest),
               "model_format": SKOPS, "loading": SAFE_LOADING,
               "output": manifest["output"], "feature_dtypes": manifest["feature_dtypes"]}
    revision = {"id": "m", "owner_actor": "owner", "algorithm": algorithm, "features": ["url"], "runtime": runtime}
    adapter = restore_package(manifest, path)
    monkeypatch.setattr(ml_playground, "load_model_revision", lambda *_: adapter)
    store = SimpleNamespace(home=tmp_path, get_model_revision=lambda _: revision)
    url = urls[0] + "?private=ignored"
    assert ordered_playground_input(revision, {"url": url}) == [urls[0]]
    with pytest.raises(ValueError):
        ordered_playground_input(revision, {"url": 1.0})
    # 입력한 사람이 고칠 수 있는 원인을 알리되 입력값은 메시지에 담지 않는다.
    for value, reason in (("example.org/login", "http://"), ("https://user:secret@example.org/", "비밀번호"),
                          ("https://example.org:port/", "포트"), (" ", "URL 문자열")):
        with pytest.raises(InvalidRequestError, match=reason) as invalid:
            ordered_playground_input(revision, {"url": value})
        assert "example" not in str(invalid.value)
    response = ml_playground.run_playground_scoring(store, {
        "model_revision_id": "m", "model_owner_actor": "owner", "features": {"url": url}})
    expected = float(estimator.predict_proba(inputs(algorithm, [urls[0]]))[0, 1])
    assert np.isclose(response["positive_score"], expected)
    assert response["predicted_class"] == int(expected >= 0.5)
    contract = revision_output_contract(revision)
    assert response_matches(contract, {**contract.record(), "outputs": [{
        "positive_score": response["positive_score"], "predicted_class": response["predicted_class"]}]}, 1)
    assert "anomaly_score" not in response


def test_character_contributions_keep_the_total_and_point_at_the_deciding_part():
    """글자별 기여도의 합은 모델 출력과 일치하고, 두 클래스를 가르는 부분에 모인다."""
    urls = ["https://example.org/docs", "https://example.net/news"] * 12
    estimator = make_estimator("logistic_regression").fit(inputs("logistic_regression", urls), [0, 1] * 12)
    classifier = BinaryClassifier(estimator, "url_text_v1", {"labels": ["class A", "class B"], "threshold": 0.5})
    url = "https://example.net/docs"
    result = classifier.input_contributions([url + "?private=ignored"])
    characters = np.asarray(result["characters"])
    assert len(characters) == len(url)
    assert np.isclose(characters.sum() + result["baseline"], estimator.decision_function([url])[0])
    assert characters[url.index("net")] > 0 > characters[url.index("docs")]
    assert "characters" not in classifier.input_contributions(["https://example.net/" + "a" * 3000])
