"""Actor의 MLflow 검색 결과에서 타인 Job 및 신뢰 불일치를 제거한다."""

from types import SimpleNamespace

from sos_platform.mlflow_experiments import ensure_experiment, experiment_name
from sos_platform.mlflow_read import read_runs


class ResearchClient:
    def __init__(self):
        self.experiment = None
        self.versions = []
        self.runs = []
        self.group_tags = []

    def get(self, endpoint, params):
        if endpoint == "registered-models/get":
            return {"registered_model": {"name": params["name"], "tags": self.group_tags}}
        if endpoint == "model-versions/search":
            return {"model_versions": self.versions}
        if endpoint == "experiments/get":
            if self.experiment and self.experiment["experiment_id"] == params["experiment_id"]:
                return {"experiment": self.experiment}
            return {}

        raise AssertionError(endpoint)

    def post(self, endpoint, data):
        if endpoint == "experiments/search":
            return {"experiments": [self.experiment] if self.experiment else []}
        if endpoint == "experiments/create":
            self.experiment = {
                "name": data["name"], "experiment_id": "23",
            }
            return {"experiment_id": "23"}
        if endpoint == "runs/search":
            return {"runs": self.runs}
        raise AssertionError(endpoint)


def test_run_search_rechecks_sos_job_owner():
    client = ResearchClient()
    ensure_experiment(client, "alice")
    client.runs = [
        {"info": {"run_id": "r1", "status": "FINISHED"}, "data": {
            "tags": [{"key": "sos.job_id", "value": "own"}],
            "params": [{"key": "sos.n_estimators", "value": "100"}],
            "metrics": [{"key": "sos.score_mean", "value": 0.9}],
        }},
        {"info": {"run_id": "r2"}, "data": {
            "tags": [{"key": "sos.job_id", "value": "foreign"}],
        }},
    ]
    jobs = {
        "own": {"id": "own", "owner_actor": "alice", "kind": "ml_train"},
        "foreign": {"id": "foreign", "owner_actor": "bob", "kind": "ml_train"},
    }
    store = SimpleNamespace(get_job=jobs.get)
    result = read_runs(client, store, "alice")
    assert len(result["items"]) == 1
    assert result["items"][0]["id"] == "r1"
    assert result["items"][0]["metrics"]["sos.score_mean"] == 0.9
    assert len(read_runs(client, store, "alice", experiment_id="23")["items"]) == 1


def test_run_search_rejects_other_actor_experiment():
    client = ResearchClient()
    client.experiment = {"name": experiment_name("bob"), "experiment_id": "23"}
    store = SimpleNamespace(get_job=lambda _: None)
    import pytest

    from sos_platform.mlflow_errors import MLflowDeliveryError

    with pytest.raises(MLflowDeliveryError, match="EXPERIMENT-NOT-FOUND"):
        read_runs(client, store, "alice", experiment_id="23")
