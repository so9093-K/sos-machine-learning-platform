<a name="문서-안내"></a>

# SOS 기술 설계 위키

[프로젝트 홈](../README.md) · [시작하기](getting-started.md) · [장애 대응](diagnostics.md#wiki-runbooks) · [변경 이력](../CHANGELOG.md)

SOS의 제품 목표와 설계 원칙, 데이터와 모델의 생명주기, 실행 및 운영 기준을 다룬다. 사용자 경험은 작업 목적을, 기술 계약은 구성요소가 지켜야 할 조건을, 운영 문서는 실제 장애 대응 절차를 설명한다.

**현재 지원 범위** · [실행 환경](runtimes.md#wiki-scope) · [검증 범위](testing.md#wiki-coverage)

<a name="영역별-정본과-목차"></a>

<a name="어디에서-확인할까"></a>

## 목차

- **[1. 프로젝트 정체성](vision/PLATFORM_IDENTITY.md)**
  - [1.1 비전의 장기 가치](vision/PLATFORM_IDENTITY.md#비전의-장기-가치)
  - [1.2 제품 정체성](vision/PLATFORM_IDENTITY.md#1-제품-정체성)
  - [1.3 제품 정보 구조](vision/PLATFORM_IDENTITY.md#제품-정보-구조)
  - [1.4 연구 경험](vision/PLATFORM_IDENTITY.md#4-연구-경험)
  - [1.5 공통 설계 철학](vision/PLATFORM_IDENTITY.md#공통-설계-철학)
- **[2. 사용자 경험](experience.md)**
  - [2.1 이용자 및 역할](experience.md#wiki-roles)
    - [2.1.1 이용 주체](experience.md#wiki-actors)
    - [2.1.2 모델 공급 및 활용 역할](experience.md#wiki-participants)
    - [2.1.3 공통 접근 원칙](experience.md#wiki-common-access)
  - [2.2 데이터 이해 및 준비](experience.md#wiki-prepare)
    - [2.2.1 데이터 등록](experience.md#wiki-registration)
    - [2.2.2 데이터 탐색](experience.md#wiki-explore)
    - [2.2.3 데이터 준비 및 변환](experience.md#wiki-preparation)
    - [2.2.4 Feature 정의](experience.md#wiki-features)
    - [2.2.5 저장소 및 접근 상태](experience.md#wiki-access)
  - [2.3 모델 탐색 및 활용](experience.md#wiki-apply)
    - [2.3.1 분석 주제](experience.md#wiki-topics)
    - [2.3.2 모델 선택 및 적용](experience.md#wiki-use)
    - [2.3.3 입력 호환성 및 변환](experience.md#wiki-compatibility)
    - [2.3.4 단일 입력 실험](experience.md#wiki-single-input)
  - [2.4 결과 조사 및 해석](experience.md#wiki-investigate)
    - [2.4.1 결과 요약 및 분포](experience.md#wiki-distribution)
    - [2.4.2 관측값 비교](experience.md#wiki-comparison)
    - [2.4.3 모델 설명](experience.md#wiki-explanation)
    - [2.4.4 판정 및 평가 근거](experience.md#wiki-assessment)
  - [2.5 모델 공급 및 운영](experience.md#wiki-supply)
    - [2.5.1 생산 경로와 판본의 출처](experience.md#wiki-origin)
    - [2.5.2 제공과 중단](experience.md#wiki-offering)
    - [2.5.3 온라인 배포와 전환](experience.md#wiki-deploy)
  - [2.6 공통 상호작용 원칙](experience.md#wiki-interaction)
    - [2.6.1 상태 및 실행 제어](experience.md#wiki-control)
    - [2.6.2 오류 및 복구](experience.md#wiki-recovery)
    - [2.6.3 결과 신뢰성과 접근성](experience.md#wiki-accessibility)
- **[3. 플랫폼 아키텍처](architecture.md)**
  - [3.1 논리적 구성](architecture.md#wiki-structure)
  - [3.2 핵심 책임 경계](architecture.md#wiki-boundaries)
  - [3.3 현재 구현과 논리적 책임](architecture.md#wiki-implementation)
- **[4. 데이터 아키텍처와 공통 계약](contracts.md)**
  - [4.1 공통 개념과 식별](contracts.md#wiki-common)
    - [4.1.1 핵심 개념](contracts.md#wiki-concepts)
    - [4.1.2 공통 설계 원칙](contracts.md#wiki-boundaries)
  - [4.2 데이터 판본과 입력](contracts.md#wiki-data)
    - [4.2.1 데이터 해석과 분석 범위](contracts.md#wiki-interpretation)
    - [4.2.2 데이터 및 실행 계약](contracts.md#wiki-dataset)
    - [4.2.3 등록 Feature](contracts.md#wiki-feature)
- **[5. 머신러닝 설계](contracts.md#wiki-models)**
  - [5.1 분석 문제와 책임](contracts.md#wiki-analysis)
    - [5.1.1 ML 기능별 책임과 공통화 경계](contracts.md#wiki-capabilities)
    - [5.1.2 분석 주제](contracts.md#wiki-topic)
  - [5.2 학습과 검증](contracts.md#wiki-training)
    - [5.2.1 학습 범위와 실행 자원](contracts.md#wiki-train-input)
    - [5.2.2 시간 분할과 검증 근거](contracts.md#wiki-split)
  - [5.3 모델 등록과 공급](contracts.md#wiki-supply)
    - [5.3.1 모델 출처와 연결](contracts.md#wiki-model)
    - [5.3.2 모델 근거의 공개 범위](contracts.md#wiki-evidence)
  - [5.4 추론 및 판정](contracts.md#wiki-evaluation)
    - [5.4.1 추론 입력과 점수 산출](contracts.md#wiki-scoring)
    - [5.4.2 판정 정책](contracts.md#wiki-policy)
    - [5.4.3 관측치 식별과 순위 탐색](contracts.md#wiki-observations)
  - [5.5 평가와 해석](contracts.md#wiki-assessment)
    - [5.5.1 레이블과 평가 지표](contracts.md#wiki-metrics)
    - [5.5.2 설명 방법과 해석 범위](contracts.md#wiki-explanation)
  - [5.6 모델 활용 인터페이스](contracts.md#wiki-interfaces)
    - [5.6.1 단일 관측치 Playground](contracts.md#wiki-playground)
    - [5.6.2 온라인 서빙 Endpoint](contracts.md#wiki-endpoint)
- **[6. 실행 및 배포 아키텍처](workflows.md#wiki-execution)**
  - [6.1 작업 실행과 결과 관리](workflows.md#wiki-workflow)
    - [6.1.1 실행 단위와 Job 상태](workflows.md#wiki-jobs)
    - [6.1.2 독립 결과와 외부 전송](workflows.md#wiki-delivery)
    - [6.1.3 데이터·결과 게시와 복구](workflows.md#wiki-publication)
    - [6.1.4 연구와 서비스 연결](workflows.md#wiki-lifecycle)
  - [6.2 실행 환경과 배포](runtimes.md)
    - [6.2.1 실행 요구와 실제 환경](runtimes.md#wiki-requirements)
    - [6.2.2 자원 수용과 물리 격리](runtimes.md#wiki-resources)
    - [6.2.3 데이터·외부 시스템 경계](runtimes.md#wiki-external)
    - [6.2.4 Feast 전문 Runtime](runtimes.md#wiki-feast)
    - [6.2.5 온라인 서빙 Runtime](runtimes.md#wiki-serving)
    - [6.2.6 현재 구현의 범위](runtimes.md#wiki-scope)
- **[7. 보안 및 운영 안정성](diagnostics.md)**
  - [7.1 권한과 보존](contracts.md#wiki-permissions)
    - [7.1.1 권한과 표시 설정](contracts.md#wiki-visibility)
    - [7.1.2 Iceberg 테이블 쓰기 권한](contracts.md#wiki-ownership)
    - [7.1.3 Actor·보존 참조 계약](contracts.md#wiki-retention)
  - [7.2 오류와 관측 기준](diagnostics.md#wiki-rules)
    - [7.2.1 문제별 확인 기준](diagnostics.md#wiki-truth)
    - [7.2.2 오류 응답과 호환성](diagnostics.md#wiki-errors)
    - [7.2.3 Correlation과 로그 보안](diagnostics.md#wiki-logs)
    - [7.2.4 로그 크기·보관 정책](diagnostics.md#wiki-limits)
    - [7.2.5 MLflow Run 시각 및 기록 계약](diagnostics.md#wiki-time)
  - [7.3 장애 진단과 복구](diagnostics.md#wiki-runbooks)
    - [7.3.1 입력·권한 오류](diagnostics.md#wiki-input)
    - [7.3.2 운영자 원인 조회와 커밋 경계](diagnostics.md#wiki-trace)
    - [7.3.3 감사 기록 또는 관측 서비스 장애](diagnostics.md#wiki-audit)
    - [7.3.4 PostgreSQL·S3 저장 실패](diagnostics.md#wiki-storage)
    - [7.3.5 Worker 중단 및 Iceberg 커밋 확인](diagnostics.md#wiki-commit)
    - [7.3.6 공개 데이터 가져오기](diagnostics.md#wiki-public)
    - [7.3.7 모델 생산·연결](diagnostics.md#wiki-production)
    - [7.3.8 MLflow 기록·모델 등록 재시도](diagnostics.md#wiki-tracking)
    - [7.3.9 온라인 서빙 장애·전환 실패](diagnostics.md#wiki-serving)
  - [7.4 코드 변경과 검증](diagnostics.md#wiki-verify)
- **[8. 개발 및 검증 기준](testing.md)**
  - [8.1 변경 범위와 책임](testing.md#wiki-change)
  - [8.2 검증 선택 기준](testing.md#wiki-risk)
  - [8.3 실행 명령](testing.md#wiki-commands)
  - [8.4 CI 범위와 추가 검증](testing.md#wiki-coverage)
  - [8.5 설계 문서 관리](testing.md#wiki-maintenance)
- **[9. 아키텍처 결정 기록(ADR)](adr/README.md)**
  - [9.1 데이터·저장소·권한](adr/README.md#wiki-data)
  - [9.2 실행·자원·검증](adr/README.md#wiki-runtime)
  - [9.3 모델 생산·관리·활용](adr/README.md#wiki-models)
  - [9.4 온라인 서빙](adr/README.md#wiki-serving)
- **[10. 참고 자료](#wiki-references)**

<a name="wiki-references"></a>

<a name="참고-자료"></a>

## 10. 참고 자료

필드·타입은 구현과 자동 생성 OpenAPI, 환경설정은 [Compose 구성](../compose.yaml)과 실제 설정 코드, 실행 명령은 [Makefile](../Makefile)과 [사용 안내](getting-started.md)를 기준으로 한다.

| 기술 | 공식 문서 | 플랫폼 내 역할 |
| --- | --- | --- |
| 모델 생산과 기록 | [Dagster](https://docs.dagster.io/) · [MLflow](https://mlflow.org/docs/latest/) | [생산과 연결의 경계](adr/0024-model-production-realignment.md) |
| 데이터와 Feature | [Iceberg](https://iceberg.apache.org/) · [Feast](https://docs.feast.dev/) | [테이블 쓰기](contracts.md#wiki-ownership) · [등록 Feature](contracts.md#wiki-feature) |
| 온라인 추론 | [Ray Serve](https://docs.ray.io/en/latest/serve/index.html) | [복제본 실행과 전환](runtimes.md#wiki-serving) |

<a name="변경할-때"></a>

[설계 문서 관리](testing.md#wiki-maintenance) · [개발 및 협업 기준](../AGENTS.md)
