<a name="wiki-execution"></a>

# 6. 실행 및 배포 아키텍처

[6.1 작업 실행과 결과 관리](#wiki-workflow) · [6.2 실행 환경과 배포](runtimes.md)

<a name="wiki-workflow"></a>
<a name="워크플로"></a>

## 6.1 작업 실행과 결과 관리

[기술 설계 위키](README.md) · [프로젝트 홈](../README.md)

SOS는 데이터 이해·가공·학습·평가·추론·관측을 필요한 만큼 독립 실행하거나 조합한다. 모두에게 하나의 선형 파이프라인을 요구하지 않는다.

모델 생산 Pipeline(Dagster)의 Run은 SOS Job을 만들지 않는다. 학습·평가·MLflow 등록이 끝난 뒤 생산 Pipeline이 고정 모델 버전의 연결을 요청하면, SOS는 연결 Job(`ml_import`) 하나로 패키지를 검증·게시한다. 생산 Run 성공, MLflow 등록, SOS 연결 성공, SOS 판본의 MLflow 등록 기록은 각각 다른 상태다. 연결 Job은 다른 ML Job과 같은 소유권·멱등성·취소 계약을 따르며, 생산 Pipeline의 Run을 종료하면 대기 중인 연결에도 취소를 요청한다.

<a name="wiki-jobs"></a>
<a name="실행-단위와-job-상태"></a>

### 6.1.1 실행 단위와 Job 상태

**Job은 개별 실행 요청**, **Execution Attempt는 실제 수행 시도**다. 식별자와 자산 판본의 의미는 [Contracts](contracts.md)가 정본이다.

| 상태 | 의미 |
| --- | --- |
| **Accepted** | 요청을 검증하고 작업을 접수·기록함 |
| **Queued** | 실행 자원 또는 스케줄링을 기다림 |
| **Running** | 실제 실행 시도가 시작됨 |
| **Succeeded** | 정해진 성공 조건을 충족하고 결과를 확정함 |
| **Failed** | 더 이상 Job이 성공하지 못하며 실패를 확정함 |
| **Cancelled** | 시작 전 취소 또는 실행 중단을 확인해 종료함 |

모든 Job은 종류와 관계없이 같은 수명주기 API로 목록·상세(Attempt 포함)·취소 요청을 다루고, 기능별 API는 제출 명세와 입력 검증만 맡는다. 외부 커밋이 진행 중인 Iceberg 적재처럼 종류에 따라 다른 취소 규칙은 실행 구현이 정한다.

접수·취소 **요청**은 완료가 아니다. 취소와 완료의 경합에서는 실제 확정된 한 가지 결과를 일관되게 기록한다. 재시도는 새로운 Attempt이고, 사용자가 Fork·Reproduce를 선택하면 원래 Job의 입력과 연결된 **새 Job**을 만든다. 진행률은 측정 근거가 있을 때만 제공하며, 일부 결과나 오류가 확정 상태와 모순돼서는 안 된다.

모델 영구 삭제는 학습 Job 완료·MLflow 등록·과거 결과의 확정과 다른 관리 수명주기다. 삭제 의도(`Deleting`)와 Registry/S3 실제 삭제 확인을 구분하며 실패 시 완료를 주장하지 않는다. 삭제된 모델이 과거 Scoring과 연결돼 있더라도 그 Scoring 결과 자체는 새 삭제 지시 없이 제거하지 않는다. 새 Job은 삭제 중이거나 삭제된 모델을 로딩하지 않는다.

<a name="wiki-delivery"></a>
<a name="독립-결과와-외부-전송"></a>

### 6.1.2 독립 결과와 외부 전송

학습의 완료와 모델 평가의 신뢰성은 다르다. Model Revision·Scoring Result·정책·Evaluation·Explanation은 각자의 판본을 가지며 같은 점수에 다른 정책을 적용하더라도 재학습을 강제하지 않는다. [판정 정책](contracts.md#wiki-policy)에서 재사용 조건을 확인한다.

```mermaid
flowchart LR
    M[모델 판본] --> S[적용 데이터 점수]
    D[적용 Dataset 판본] --> S
    C[보정용 점수] --> P[판정 정책]
    S --> A[판정 결과]
    P --> A
    A --> E[판정 평가]
    L[정답 레이블] --> E
    S --> X[점수 설명]
```

위 그림은 정답이 있는 이상탐지에서 판정 정책을 평가하는 예다. 같은 점수에 적용할 정책만 바꾸면 판정 결과와 그 평가는 달라질 수 있다. 점수 설명은 독립적으로 요청할 수 있다.

#### MLflow 기록 및 외부 전송

- **Job 종료:** 성공·실패·취소한 ML Job은 각기 FINISHED·FAILED·KILLED MLflow Run 상태로 기록한다. 전송 의도는 Worker 종료·실행 전 취소·Worker 중단 뒤 복구 중 어느 경로로 끝나든 Job의 최종 상태와 같은 트랜잭션에 남긴다.
- **출처와 등록:** Dataset 없는 Job(Playground 단일 입력 설명)은 Dataset 참조 없이 출처 Job을 기록하고, 원본 학습의 Experiment에 묶는다. 모델 Registry 판본은 성공한 학습·연결에서만 생성한다.
- **전송 상태:** MLflow Run과 Registry 등록은 ML Job과 별도로 `Pending → Sending → Succeeded / Retry` 상태를 가진다. 외부 등록 실패는 완료한 학습·연결 성공을 뒤집지 않으며, 등록은 SOS 판본의 기록이므로 Scoring·제공·서빙을 막지 않는다.
- **재시도와 복구:** 외부 시스템과 원자적 트랜잭션을 공유하지 않으므로 재시도에서 중복 Run/Model Version을 검사한다. MLflow에 연결하지 못하면 Worker는 잠시 전송을 멈추고 Job 실행을 계속하며, 이후 남은 전송을 다시 시도한다. 연결 구현은 [Runtimes](runtimes.md)를 따른다.

<a name="wiki-publication"></a>
<a name="데이터결과-게시와-복구"></a>

### 6.1.3 데이터·결과 게시와 복구

Dataset 등록은 원본 파일 객체의 무결성과 별도로 확정된다. PostgreSQL과 S3·Iceberg Catalog가 하나의 트랜잭션을 공유한다고 가정하지 않는다. Attempt의 결과는 다른 Attempt가 덮어쓰지 않도록 분리해 게시하고, 객체 업로드·DB 확정 사이에 실패가 나면 불확실한 데이터를 즉시 삭제하거나 성공으로 간주하지 않는다.

- **결과 확정:** Worker는 실행 잠금의 소유권과 **현재 Running Attempt**를 확인한 경우에만 완료·결과 게시를 확정한다.
- **세션 유실:** 소유 PostgreSQL 세션이 커밋 전에 유실되면 **그 DB 트랜잭션의 변경만** 롤백되며, 이전 Attempt의 늦은 DB 결과 확정은 거부한다. 이미 수행된 S3 전송·Iceberg 커밋은 롤백된 것으로 간주하지 않는다.
- **재실행:** 중단된 일반 변환은 복구 후 다른 Attempt로 다시 실행할 수 있지만, 외부 저장소 커밋 여부가 불확실한 작업은 별도로 판단한다. 객체 보존 계약은 [ADR 0002](adr/0002-object-lifecycle.md)를 따른다.

#### Iceberg Append 복구

- **취소:** **Iceberg Append는 외부 Snapshot 커밋**이다. 대기 중 취소는 가능하지만 현재 실행 중인 적재의 취소는 커밋 롤백을 보장하지 못하므로 거부한다.
- **중단:** 중단된 작업은 자동 재적재하지 않고 Attempt 식별자와 Catalog Snapshot 근거를 대조한 뒤 별도로 처리한다.
- **게시 실패:** Snapshot Tag 보호 후 DB 게시가 실패했더라도 Tag를 제거하거나 재시도 성공을 추정하지 않는다. 보존 의도와 실제 Tag 확인은 [ADR 0003](adr/0003-snapshot-identity-audit.md)과 [Diagnostics](diagnostics.md)를 따른다.

Dataset 등록과 Understanding Profile 계산 역시 독립적인 사건이다. 프로파일 작업의 실패·취소가 원본의 유효성을 변경하지 않고, 성공한 분석 결과는 원본 판본에 연결된다.

<a name="wiki-lifecycle"></a>
<a name="연구와-서비스-연결"></a>

### 6.1.4 연구와 서비스 연결

![원본 데이터에서 모델 배포까지 이어질 수 있는 대표적인 ML 자산 관계](references/dataset-to-deployment-lifecycle.png)

그림은 자산 간 가능한 참조 관계이지 필수 작업 순서나 현재 구현 완료를 뜻하지 않는다. 모델 등록은 배포와 다르며, 연구자는 저장된 데이터·모델·환경·평가 근거로 실험을 비교하고 재실행할 수 있어야 한다. 모델 생산은 Dagster의 생산 Pipeline이, 연결한 판본의 적용·서빙은 SOS가 맡는다. 사용자의 행동과 오류 안내는 [Experience](experience.md)를 따른다.
