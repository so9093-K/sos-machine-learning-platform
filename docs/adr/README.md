<a name="architecture-decision-records"></a>

# 9. 아키텍처 결정 기록(ADR)

[기술 설계 위키](../README.md)

장기적인 영향이 있는 기술·아키텍처 결정만 기록한다. 사소한 변경은 PR에 기록한다.

- 파일: `0001-decision-name.md` 형식으로 순서대로 작성
- 내용: **배경 · 결정 · 근거 · 영향**
- 상태: `Proposed`, `Accepted`, `Superseded`
- 결정을 변경할 때는 기존 기록의 본문을 수정하지 않고 새로운 ADR로 대체하며, 기존 기록에는 상태 줄에 대체 관계만 표시

[기술 설계 위키](../README.md) · [데이터·저장소·권한](#wiki-data) · [실행·자원·검증](#wiki-runtime) · [모델 생산·관리·활용](#wiki-models) · [온라인 서빙](#wiki-serving)

현재 설계는 각 영역의 정본에서 확인한다. 아래 목록에서 `Superseded`는 전체 대체를 뜻한다. `Accepted`에도 일부 조항이 바뀐 기록이 있으므로 괄호 안의 후속 결정을 함께 읽는다.

<a name="wiki-data"></a>
<a name="데이터저장소권한"></a>

## 9.1 데이터·저장소·권한

- [0001 — Dataset·Job 결과 게시의 저장소 간 일관성](0001-data-publication.md) · Accepted (결과 객체 즉시 보상 삭제 조항은 [0002](0002-object-lifecycle.md)가 대체)
- [0002 — 객체 수명주기·장기 보존과 대조 정책](0002-object-lifecycle.md) · Accepted ([0001](0001-data-publication.md)의 일부 결정 대체)
- [0003 — Snapshot 보존과 인증·권한·감사 경계](0003-snapshot-identity-audit.md) · Accepted ([0002](0002-object-lifecycle.md)와 연관된 별도 결정)
- [0004 — DuckDB Discovery와 Polars Feature 실행 책임](0004-duckdb-discovery.md) · Accepted (빠른 분석의 선두 샘플 조항은 [0028](0028-random-sample-quick-analysis.md)이 대체)
- [0006 — 범용 Dataset 조회와 Lazy Preview·Iceberg 배치 쓰기](0006-generic-data-execution.md) · Accepted
- [0008 — Iceberg 테이블 쓰기 소유권과 Catalog 정체성](0008-iceberg-table-write-ownership.md) · Accepted (관리자 채택 조항은 [0014](0014-remove-iceberg-adoption.md)가 대체)
- [0014 — Iceberg 과도기 쓰기 소유권 채택 종료](0014-remove-iceberg-adoption.md) · Accepted ([0008](0008-iceberg-table-write-ownership.md)의 관리자 채택 조항 대체)
- [0018 — Feast Feature 관리·조회 정본 전환](0018-feast-feature-ownership.md) · Accepted
- [0026 — 검증한 공개 데이터 가져오기](0026-public-data-import.md) · Accepted
- [0028 — 빠른 분석의 전체 행 무작위 표본](0028-random-sample-quick-analysis.md) · Accepted ([0004](0004-duckdb-discovery.md)의 선두 샘플 조항 대체)

<a name="wiki-runtime"></a>
<a name="실행자원검증"></a>

## 9.2 실행·자원·검증

- [0005 — 비동기 Job 제출 식별과 외부 커밋 안전성](0005-job-submission-identity.md) · Accepted
- [0007 — 공통 실행 자원 수용 및 물리 격리 경계](0007-execution-admission.md) · Accepted
- [0009 — 검증 실행의 CI 독립성과 테스트 자산 수명주기](0009-test-engineering-portability.md) · Superseded ([0013](0013-validation-reset.md)이 대체)
- [0010 — 컨테이너 실행 기반과 플랫폼 계약 분리](0010-container-execution-boundary.md) · Superseded ([0011](0011-compose-native-validation.md)이 대체)
- [0011 — 서비스와 검증의 Compose 실행 경계 통합](0011-compose-native-validation.md) · Accepted ([0010](0010-container-execution-boundary.md) 대체 · 테스트 관리 조항은 [0013](0013-validation-reset.md)이 종료)
- [0013 — 레거시 검증 자동화 초기화](0013-validation-reset.md) · Accepted ([0009](0009-test-engineering-portability.md) 대체·[0011](0011-compose-native-validation.md) 검증 관리 조항 종료)

<a name="wiki-models"></a>
<a name="모델-생산관리활용"></a>

## 9.3 모델 생산·관리·활용

- [0012 — ML 실험·이상 점수·외부 추적의 책임 경계](0012-ml-experiment-boundaries.md) · Accepted (관리 정본·외부 Tracking 조항은 [0015](0015-mlflow-management-ownership.md)가 대체)
- [0015 — MLflow 모델·실험 관리 정본 전환](0015-mlflow-management-ownership.md) · Accepted ([0012](0012-ml-experiment-boundaries.md)의 관리 책임 제안 대체 · 등록 전 사용 금지와 모델 그룹 정본은 [0025](0025-sos-owned-model-use-decision.md)가 대체)
- [0016 — Dagster OSS Workflow 단일 정본 전환](0016-dagster-orchestration.md) · Accepted (자체 Pipeline 실행기 대체 · SOS 제출·단계 Job 조합은 [0024](0024-model-production-realignment.md)가 대체)
- [0017 — 모델 자산 그룹·보관·영구 삭제 계약](0017-model-lifecycle.md) · Accepted (ADR [0015](0015-mlflow-management-ownership.md)의 단일 모델 그룹 기준 확장 · 그룹·보관 정본과 등록 미완료 삭제 거부는 [0025](0025-sos-owned-model-use-decision.md)가 대체)
- [0021 — 분석 주제와 등록 Pipeline의 분리](0021-analysis-topic-contract.md) · Accepted (등록 Pipeline 조항은 [0024](0024-model-production-realignment.md), 주제 소속 계약은 [0029](0029-explicit-model-topic.md)가 대체)
- [0024 — 모델 생산과 SOS 모델 연결의 책임 분리](0024-model-production-realignment.md) · Accepted ([0016](0016-dagster-orchestration.md)의 SOS 제출·단계 Job 조합, [0021](0021-analysis-topic-contract.md)의 등록 Pipeline 조항 대체 · 결정 4·6의 증빙 필수 조건은 [0030](0030-model-connection-execution-contract.md)이 대체)
- [0025 — 모델 사용 판정과 모델 그룹의 SOS 정본화](0025-sos-owned-model-use-decision.md) · Accepted ([0015](0015-mlflow-management-ownership.md)의 등록 전 사용 금지·모델 그룹 정본, [0017](0017-model-lifecycle.md)의 그룹·보관 정본과 등록 미완료 삭제 거부 대체)
- [0027 — 제공 모델의 공개 평가 근거](0027-published-evaluation-evidence.md) · Accepted
- [0029 — 분석 목적과 모델 계약의 분리](0029-explicit-model-topic.md) · Accepted (0021 결정 1·3 대체)
- [0030 — 모델 실행 계약과 선택 학습 정보의 분리](0030-model-connection-execution-contract.md) · Accepted (0024 결정 4·6의 학습 근거 및 검증 표본 필수 조건 대체)
- [0031 — 제공 모델의 공개 기록과 전망](0031-published-model-records.md) · Accepted

<a name="wiki-serving"></a>
<a name="온라인-서빙"></a>

## 9.4 온라인 서빙

- [0019 — Ray Serve 기반 온라인 서빙](0019-ray-serve-online-serving.md) · Accepted (Dashboard 비공개 조항은 [0020](0020-serving-operator-visibility.md)이 대체)
- [0020 — 온라인 서빙 운영 가시성과 실제 상태 정합성](0020-serving-operator-visibility.md) · Accepted ([0019](0019-ray-serve-online-serving.md)의 Dashboard 비공개 조항 대체 · API 준비 판정은 [0022](0022-serving-inference-readiness.md)가 대체)
- [0022 — 배포 관측과 실제 추론 준비의 분리](0022-serving-inference-readiness.md) · Accepted
- [0023 — 모델 상세의 명시적 최초 배포 진입](0023-explicit-model-deployment-entry.md) · Accepted ([0019](0019-ray-serve-online-serving.md)의 웹 조작 범위 대체)
