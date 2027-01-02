"""모델 판본에 기록하고 복원하기 전에 대조하는 실행 라이브러리 판본."""

import platform

import numpy as np
import sklearn

from .errors import PlatformError


def library_versions() -> dict[str, str]:
    """복원 호환성을 정하는 현재 실행 환경의 판본. 모델 판본의 `runtime`에 같은 이름으로 기록한다."""
    return {"python": platform.python_version(), "numpy": np.__version__, "scikit_learn": sklearn.__version__}


def _python_minor(version: object) -> tuple[str, str] | None:
    parts = version.split(".") if isinstance(version, str) else []
    return (parts[0], parts[1]) if len(parts) >= 2 and all(p.isdigit() for p in parts[:2]) else None


def assert_library_versions(runtime: dict) -> None:
    """모델을 학습한 라이브러리 판본이 현재 환경에서 복원할 수 있는 판본인지 확인한다.

    복원 호환성은 numpy·scikit-learn 버전이 좌우하므로 두 라이브러리는 정확히 일치해야 한다.
    Python은 같은 minor 버전이면 허용한다. 패치 릴리스는 직렬화 형식과 객체 구조를 바꾸지 않으므로,
    베이스 이미지의 보안 패치만으로 기존 모델을 사용 불가로 만들지 않는다.

    Raises:
        PlatformError: 모델을 학습한 실행 버전이 현재 실행 Runtime과 호환되지 않음.
    """
    current = library_versions()
    if (_python_minor(runtime.get("python")) != _python_minor(current["python"])
            or runtime.get("numpy") != current["numpy"]
            or runtime.get("scikit_learn") != current["scikit_learn"]):
        raise PlatformError("SOS-ML-MODEL-RUNTIME-INCOMPATIBLE")
