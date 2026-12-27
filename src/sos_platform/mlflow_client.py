"""MLflow REST·아티팩트 통신. SOS Job·DB·기록 전송 정책에 의존하지 않는다."""

import json
from typing import BinaryIO
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .mlflow_config import MLflowSettings
from .mlflow_errors import MLflowDeliveryError


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


class MLflowClient:
    """운영자가 명시한 한 MLflow 서버로만 제한된 JSON을 보낸다."""

    def __init__(self, settings: MLflowSettings):
        self.settings = settings
        self._opener = build_opener(_NoRedirect())

    def _json(self, endpoint: str, req: Request, *, allow_empty: bool = False) -> dict:
        """공통 응답 범위·오류 계약. 원격 본문과 비밀정보를 오류에 노출하지 않는다."""
        try:
            with self._opener.open(req, timeout=self.settings.timeout_seconds) as response:
                raw = response.read(1_048_577)
            if len(raw) > 1_048_576:
                raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
            parsed = json.loads(raw) if raw else ({} if allow_empty else None)
            if not isinstance(parsed, dict):
                raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
            return parsed
        except HTTPError as exc:
            code = endpoint.replace("/", "_")
            raise MLflowDeliveryError(f"SOS-MLFLOW-HTTP-{exc.code}-{code}") from exc
        except (URLError, TimeoutError, OSError) as exc:
            raise MLflowDeliveryError("SOS-MLFLOW-UNAVAILABLE") from exc
        except (UnicodeDecodeError, ValueError) as exc:
            raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID") from exc

    def get(self, endpoint: str, params: dict) -> dict:
        """운영자가 지정한 MLflow 서버의 JSON 조회."""
        req = Request(
            self.settings.endpoint + "/api/2.0/mlflow/" + endpoint + "?" + urlencode(params),
            headers={"Authorization": f"Bearer {self.settings.token}"} if self.settings.token else {},
            method="GET",
        )
        return self._json(endpoint, req)

    def post(self, endpoint: str, payload: dict, *, method: str = "POST") -> dict:
        """운영자가 지정한 MLflow 서버의 JSON 변경 요청."""
        data = json.dumps(payload, allow_nan=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.settings.token:
            headers["Authorization"] = f"Bearer {self.settings.token}"
        req = Request(
            self.settings.endpoint + "/api/2.0/mlflow/" + endpoint,
            data=data, headers=headers, method=method,
        )
        return self._json(endpoint, req, allow_empty=method == "DELETE")

    def put_artifact(self, artifact_path: str, data: bytes) -> None:
        """MLflow 서버가 프록시하는 아티팩트 저장소에 파일 하나를 올린다(`mlflow-artifacts:` 경로)."""
        headers = {"Content-Type": "application/octet-stream"}
        if self.settings.token:
            headers["Authorization"] = f"Bearer {self.settings.token}"
        req = Request(
            self.settings.endpoint + "/api/2.0/mlflow-artifacts/artifacts/" + quote(artifact_path),
            data=data, headers=headers, method="PUT",
        )
        try:
            with self._opener.open(req, timeout=max(self.settings.timeout_seconds, 60)) as response:
                response.read(1_048_577)
        except HTTPError as exc:
            raise MLflowDeliveryError(f"SOS-MLFLOW-HTTP-{exc.code}-artifacts") from exc
        except (URLError, TimeoutError, OSError) as exc:
            raise MLflowDeliveryError("SOS-MLFLOW-UNAVAILABLE") from exc

    def model_version_artifact(
        self, name: str, version: str, path: str, out: BinaryIO, *, limit: int
    ) -> None:
        """고정한 모델 버전의 아티팩트 파일 하나를 크기 제한 안에서 `out`에 기록한다.

        경로는 모델 버전의 `source` 기준 상대 경로다. 제한을 넘으면 기록을 멈추고 실패한다.
        """
        headers = {"Authorization": f"Bearer {self.settings.token}"} if self.settings.token else {}
        req = Request(
            self.settings.endpoint + "/model-versions/get-artifact?"
            + urlencode({"name": name, "version": version, "path": path}),
            headers=headers, method="GET",
        )
        written = 0
        try:
            with self._opener.open(req, timeout=max(self.settings.timeout_seconds, 60)) as response:
                while chunk := response.read(1_048_576):
                    written += len(chunk)
                    if written > limit:
                        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
                    out.write(chunk)
        except HTTPError as exc:
            raise MLflowDeliveryError(f"SOS-MLFLOW-HTTP-{exc.code}-model-version-artifact") from exc
        except (URLError, TimeoutError, OSError) as exc:
            raise MLflowDeliveryError("SOS-MLFLOW-UNAVAILABLE") from exc

    def patch(self, endpoint: str, payload: dict) -> dict:
        """MLflow REST PATCH 계약의 JSON 요청."""
        return self.post(endpoint, payload, method="PATCH")

    def delete(self, endpoint: str, payload: dict) -> dict:
        """MLflow REST DELETE 계약의 JSON 요청. 빈 응답도 허용한다."""
        return self.post(endpoint, payload, method="DELETE")
