<a name="문서-안내"></a>

# SOS 기술 설계 위키

[프로젝트 홈](../README.md) · [시작하기](getting-started.md) · [장애 대응](diagnostics.md#wiki-runbooks) · [변경 이력](../CHANGELOG.md)

## 어디에서 확인할까?

| 질문 | 먼저 볼 곳 | 이어서 볼 곳 |
| --- | --- | --- |
| 모델을 만들고 제공하는 사람과 사용하는 사람은 어떻게 다른가? | [이용자별 경험](experience.md#wiki-roles) | [모델 공급](experience.md#wiki-supply) |
| 모델에 내 데이터가 맞지 않으면 무엇을 확인하는가? | [모델 활용](experience.md#wiki-use) | [입력 조건](contracts.md#wiki-evaluation) |
| 모델을 다시 학습하지 않고 판정 기준을 바꿀 수 있는가? | [점수와 판정 정책](contracts.md#wiki-evaluation) | [결과 간 관계](workflows.md#wiki-delivery) |
| 모델을 제공하면 학습 자료도 공개되는가? | [공개 범위](contracts.md#wiki-evidence) | [평가 근거 공개 결정](adr/0027-published-evaluation-evidence.md) |
| 모델 등록은 성공했는데 추론 요청이 실패하면? | [온라인 서빙 장애](diagnostics.md#wiki-serving) | [배포와 추론 준비의 차이](adr/0022-serving-inference-readiness.md) |
| Worker가 중단된 뒤 쓰기 작업을 다시 실행해도 되는가? | [외부 커밋 확인](diagnostics.md#wiki-commit) | [게시와 복구](workflows.md#wiki-publication) |

## 영역별 정본과 목차

설계 영역의 링크는 해당 주제를 관리하는 문서로 이어진다. 제품 비전은 장기 목표를, 설계 계약은 구현이 지켜야 할 조건을 설명한다. 현재 지원 범위는 [실행 환경](runtimes.md#wiki-scope)과 [검증 범위](testing.md#wiki-coverage)를 함께 확인한다.

| 설계 영역 | 주요 항목 |
| --- | --- |
| **1. [프로젝트 정체성](vision/PLATFORM_IDENTITY.md)** | [장기 가치](vision/PLATFORM_IDENTITY.md#비전의-장기-가치) · [연구 경험](vision/PLATFORM_IDENTITY.md#4-연구-경험) · [공통 설계 철학](vision/PLATFORM_IDENTITY.md#공통-설계-철학) |
| **2. [사용자 경험](experience.md)** | [데이터 준비](experience.md#wiki-prepare) · [분석 주제](experience.md#wiki-topics) · [결과 조사](experience.md#wiki-investigate) · [제공과 중단](experience.md#wiki-offering) · [상호작용](experience.md#wiki-interaction) |
| **3. [플랫폼 아키텍처](architecture.md)** | [논리적 구성](architecture.md#wiki-structure) · [책임 경계](architecture.md#wiki-boundaries) · [현재 구현](architecture.md#wiki-implementation) |
| **4. [데이터 및 머신러닝 계약](contracts.md)** | [공통 개념](contracts.md#wiki-concepts) · [데이터 판본](contracts.md#wiki-data) · [Feature](contracts.md#wiki-feature) · [모델 출처](contracts.md#wiki-model) · [평가](contracts.md#wiki-evaluation) · [Playground](contracts.md#wiki-playground) · [Endpoint](contracts.md#wiki-endpoint) |
| **5. [실행](workflows.md)과 [배포](runtimes.md)** | [Job과 Attempt](workflows.md#wiki-jobs) · [결과 게시](workflows.md#wiki-publication) · [자원 격리](runtimes.md#wiki-resources) · [서빙 Runtime](runtimes.md#wiki-serving) · [로컬 실행](getting-started.md#wiki-start) |
| **6. [보안](contracts.md#wiki-permissions)과 [운영 안정성](diagnostics.md)** | [접근 권한](contracts.md#wiki-visibility) · [보존](contracts.md#wiki-retention) · [오류 응답](diagnostics.md#wiki-errors) · [로그 보안](diagnostics.md#wiki-logs) · [감사 기록](diagnostics.md#wiki-trace) |
| **7. [개발 및 검증](testing.md)** | [협업 기준](../AGENTS.md) · [검증 선택](testing.md#wiki-risk) · [실행 명령](testing.md#wiki-commands) · [CI 범위](testing.md#wiki-coverage) |
| **8. [아키텍처 결정 기록](adr/README.md)** | [데이터](adr/README.md#wiki-data) · [실행](adr/README.md#wiki-runtime) · [모델](adr/README.md#wiki-models) · [서빙](adr/README.md#wiki-serving) |
| **9. [참고 자료](#wiki-references)** | 구현 기준과 외부 구성요소의 공식 문서 |

## 변경할 때

- 같은 규칙은 한 곳에서 정의한다. 사용자 행동은 경험 문서에, 여러 구성요소가 공유하는 의미는 계약에, 실제 복구 절차는 운영 문서에 둔다. 다른 영역에서는 해당 절을 연결한다.
- 장기 결정이 바뀌면 현행 설계와 [ADR의 대체 관계](adr/README.md)를 함께 갱신한다. 일회성 조사와 작업 경과는 PR에 남긴다.
- 종료된 전환 절차와 더 이상 유효하지 않은 설명은 해당 변경에서 제거한다. DB 업그레이드 경로인 Migration 파일은 유지한다. 데이터 초기화와 스키마 기준선 재설정을 명시적으로 결정한 경우에만 이전 Migration과 해당 데이터 전용 코드를 함께 제거한다.

<a name="wiki-references"></a>

## 참고 자료

필드·타입은 구현과 자동 생성 OpenAPI, 환경설정은 [Compose 구성](../compose.yaml)과 실제 설정 코드, 실행 명령은 [Makefile](../Makefile)과 [사용 안내](getting-started.md)를 기준으로 한다.

| 기술 | 공식 문서 | SOS에서 맡는 역할 |
| --- | --- | --- |
| 모델 생산과 기록 | [Dagster](https://docs.dagster.io/) · [MLflow](https://mlflow.org/docs/latest/) | [생산과 연결의 경계](adr/0024-model-production-realignment.md) |
| 데이터와 Feature | [Iceberg](https://iceberg.apache.org/) · [Feast](https://docs.feast.dev/) | [테이블 쓰기](contracts.md#wiki-ownership) · [등록 Feature](contracts.md#wiki-feature) |
| 온라인 추론 | [Ray Serve](https://docs.ray.io/en/latest/serve/index.html) | [복제본 실행과 전환](runtimes.md#wiki-serving) |
