"""URL 문자열을 접속 없이 모델 입력 공간으로 변환한다."""

from urllib.parse import urlsplit, urlunsplit

from .errors import InvalidRequestError

URL_INPUT_MAX_LENGTH = 32768
URL_TEXT_PREPROCESSING = "url_text_v1"
URL_STRUCTURE_PREPROCESSING = "url_structure_v1"
URL_PREPROCESSING_MODES = frozenset((URL_TEXT_PREPROCESSING, URL_STRUCTURE_PREPROCESSING))

# 두 클래스에 동일한 변환을 적용한다. 개인정보가 들어갈 수 있는 쿼리·fragment는 학습에 쓰지 않는다.
def model_url(raw: str) -> str:
    """HTTP(S) URL의 모델 입력 표현. URL을 조회하거나 요청하지 않는다.

    Raises:
        InvalidRequestError: 입력을 모델이 사용하는 URL로 해석할 수 없다. 메시지는 입력값을 포함하지 않는다.
    """
    if not isinstance(raw, str) or not raw.strip():
        raise InvalidRequestError("URL 문자열이 필요합니다.")
    if len(raw) > URL_INPUT_MAX_LENGTH:
        raise InvalidRequestError(f"URL은 {URL_INPUT_MAX_LENGTH:,}자까지 입력할 수 있습니다.")
    try:
        parsed = urlsplit(raw.strip())
        supported = parsed.scheme.lower() in {"http", "https"} and bool(parsed.hostname)
        credentials = parsed.username is not None or parsed.password is not None
        _ = parsed.port
    except (UnicodeError, ValueError) as exc:
        raise InvalidRequestError("URL의 호스트 또는 포트 형식이 올바르지 않습니다.") from exc
    if not supported:
        raise InvalidRequestError("http:// 또는 https://로 시작하고 호스트가 있는 URL이 필요합니다.")
    # 자격증명은 URL 모델 입력에 포함하지 않는다.
    if credentials:
        raise InvalidRequestError("사용자 이름이나 비밀번호가 포함된 URL은 입력할 수 없습니다.")
    return urlunsplit((parsed.scheme.lower(), parsed.netloc.lower(), parsed.path, "", ""))


URL_STRUCTURE_NAMES = (
    "url_length", "hostname_length", "path_length", "hostname_parts",
    "path_segments", "has_port", "digit_count", "host_digit_count",
    "path_digit_count", "non_ascii_count", "hyphen_count", "path_separator_count",
    "uses_https",
)


def url_structure(url: str) -> dict[str, float]:
    """문자열에서 해석 가능한 구조 특성을 같은 순서로 추출한다."""
    value = model_url(url)
    parsed = urlsplit(value)
    host, path = parsed.hostname or "", parsed.path
    values = (
        len(value), len(host), len(path), len(host.split(".")),
        len([part for part in path.split("/") if part]), parsed.port is not None,
        sum(c.isdigit() for c in value), sum(c.isdigit() for c in host),
        sum(c.isdigit() for c in path), sum(ord(c) > 127 for c in value),
        value.count("-"), path.count("/"), parsed.scheme == "https",
    )
    return dict(zip(URL_STRUCTURE_NAMES, map(float, values), strict=True))


def url_matrix(urls):
    """구조 특성 모델의 실제 입력 행렬."""
    import numpy as np
    return np.asarray([list(url_structure(url).values()) for url in urls], dtype=np.float64)
