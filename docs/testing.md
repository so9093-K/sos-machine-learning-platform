<a name="테스트검증ci"></a>
<a name="개발-및-검증-기준"></a>

# 8. 개발 및 검증 기준

[기술 설계 위키](README.md) · [프로젝트 홈](../README.md)

<a name="wiki-change"></a>
<a name="변경-범위와-책임"></a>

## 8.1 변경 범위와 책임

변경할 동작의 [설계 정본](README.md)을 먼저 확인한다. 예를 들어 모델의 판정 정책을 변경할 때는 기존 점수에 새 정책을 적용할 수 있는 조건과 이전 평가의 해석이 유지되는지 살핀다. 화면 문구만 바뀐다면 해당 사용 흐름을 확인한다.

[협업 규칙](../AGENTS.md)은 코드 작성과 PR 절차를, [ADR](adr/README.md)은 장기 결정의 근거를 다룬다.

<a name="wiki-risk"></a>
<a name="검증-선택"></a>

<a name="82-검증-선택"></a>

## 8.2 검증 선택 기준

검증은 빠른 수정과 피드백을 지원한다. 변경 위험에 맞는 집중 검사를 우선하고, 권한 위반, 데이터 손상, 안전하지 않은 실행을 검출하는 테스트를 유지한다. 문구·CSS 클래스·HTML 순서나 스키마·인덱스 선언을 그대로 반복하는 검사는 유지하지 않는다. 문구·스타일·배치 변경마다 전체 테스트·브라우저·Compose 실행을 반복하지 않는다.

Python은 pytest, 웹은 npm 명령을 직접 사용한다. 별도 Suite 실행기·테스트 등록부·결과 재판정 계층을 두지 않으며 로컬과 CI는 같은 명령을 실행한다.

<a name="wiki-commands"></a>
<a name="실행-명령"></a>

## 8.3 실행 명령

```bash
# 변경한 기능의 테스트 파일을 선택한다.
uv run --locked pytest -q tests/test_api_reference_contract.py
# Python 전체: CI 또는 전체 실행이 필요한 변경에서 사용한다. make validate도 같은 명령이다.
uv run --locked pytest -q tests
# 웹의 URL 문맥·결과 식별·입력 검증
npm --prefix web run test:navigation
# TypeScript·Vite 빌드
npm --prefix web run build
```

<a name="wiki-coverage"></a>
<a name="ci-범위와-추가-검증"></a>

## 8.4 CI 범위와 추가 검증

CI는 Python 테스트와 웹 문맥 검사·빌드를 실행한다. 자동 검증에는 실제 브라우저·API·Worker·저장소·MLflow를 연결한 통합 실행이 포함되지 않는다. CI 성공은 전체 제품 계약의 검증 완료를 뜻하지 않는다.

Feast SDK 동작을 변경한 경우 필요에 따라 `uv run --locked --group dev --group feast pytest -q tests/test_feast_live.py`를 실행한다. 실제 Runtime 연결을 바꾼 경우에만 필요한 서비스를 별도 Compose 프로젝트로 기동하고 결과를 PR에 남긴다. 일회성 서비스 기동 시나리오는 제품 테스트 코드로 보관하지 않는다.

검증을 추가할 때는 발견하려는 구체적 실패와 유지 비용을 판단한다. 새 테스트·증거·관리 계층을 기본 산출물로 요구하지 않는다. 미실행을 성공으로 표현하지 않으며 실행한 범위와 남은 위험을 PR에 명시한다.

<a name="wiki-maintenance"></a>
<a name="설계-문서-관리"></a>

## 8.5 설계 문서 관리

- 같은 규칙은 한 곳에서 정의한다. 사용자 행동은 경험 문서에, 여러 구성요소가 공유하는 의미는 계약에, 실제 복구 절차는 운영 문서에 둔다. 다른 영역에서는 해당 절을 연결한다.
- 장기 결정이 바뀌면 현행 설계와 [ADR의 대체 관계](adr/README.md)를 함께 갱신한다. 일회성 조사와 작업 경과는 PR에 남긴다.
- 종료된 전환 절차와 더 이상 유효하지 않은 설명은 해당 변경에서 제거한다. DB 업그레이드 경로인 Migration 파일은 유지한다. 데이터 초기화와 스키마 기준선 재설정을 명시적으로 결정한 경우에만 이전 Migration과 해당 데이터 전용 코드를 함께 제거한다.
