<a name="runtime"></a>

# 6.2 실행 환경과 배포

[기술 설계 위키](README.md) · [프로젝트 홈](../README.md)

Runtime은 학습·평가·추론 등 **계산을 실제로 수행하는 환경**이다. 플랫폼의 제어 상태와 실행 환경은 논리적으로 분리하며, 같은 호스트나 컨테이너에서 시작해도 이 경계를 유지한다.

<a name="wiki-requirements"></a>
<a name="실행-요구와-실제-환경"></a>

## 6.2.1 실행 요구와 실제 환경

- **Runtime Specification:** 작업이 요구하는 프레임워크·의존성·기능·자원·실행 권한이다. 특정 스케줄러나 컨테이너 제품을 전제하지 않는다.
- **Resolved Runtime:** 실제 실행에 사용된 코드·의존성·시스템 라이브러리·하드웨어 등 결과에 영향을 주는 환경의 식별 근거다.

- **복원 조건:** 학습한 모델의 전처리·입력 서명·직렬화 형식과 복원 환경의 호환성을 확인해야 한다. 파일이 저장되었다고 로드 가능하거나 안전한 것은 아니다.
- **판본 호환성:** 현재 모델 복원 호환성은 Python minor 버전과 직렬화에 관여하는 numpy·scikit-learn의 정확한 버전으로 판단하며, Python 패치 차이만으로 기존 모델을 사용 불가로 만들지 않는다. 실행 이미지의 Python 기반은 digest로 고정해 다시 빌드해도 학습·복원 환경이 조용히 바뀌지 않게 하고, 호환되지 않는 모델은 입력 오류가 아닌 실행 환경 불일치로 안내한다.
- **재현성과 격리:** 난수 고정만으로 모든 실행 결과가 동일해지는 것도 아니다. 충돌하는 의존성이나 신뢰 수준이 다른 외부 코드를 하나의 무제한 실행 환경에 넣지 않는다.

<a name="wiki-resources"></a>
<a name="자원-수용과-물리-격리"></a>

## 6.2.2 자원 수용과 물리 격리

논리적 예약으로 동시 실행을 조절하고, 실행 중에는 자원 사용량을 감시한다. 예약·DuckDB 설정·RSS 감시만으로 OS 수준의 메모리·CPU·디스크 격리를 보장할 수 없다.

현재 API와 Worker는 PostgreSQL에서 예약을 공유한다. 예산이 부족하면 실행을 시작하지 않는다. 동기 요청에는 용량 오류를 반환하고 Worker Job은 대기 상태를 유지한다.

Worker 서비스 진입점은 단일 소유 세션의 복구·heartbeat·Job 실행·선택적 MLflow 전송을 조합한다. 실행 감독자는 Tracking 연결을 소유하지 않는다. 현재 전송은 같은 프로세스에서 순차 수행하며, 별도 전송 프로세스나 잠금은 두지 않는다.

#### Worker 격리와 중단 처리

- **실행 감시:** Worker는 자식 실행의 시간·메모리·스테이징 사용량을 감시하고 초과 시 실패 상태를 기록한다.
- **격리 필수 모드:** Linux cgroup v2 격리를 필수로 설정한 경우에는 위임·제한·정리 가능 여부를 **Job 인수 전에** 확인하고, 충족하지 못하면 실행을 시작하지 않는다.
- **로컬 환경:** 기본 로컬 실행에서 물리 격리가 자동 제공되는 것으로 간주하지 않는다. 기본 Compose는 로컬 개발 구성이라 커널 수준 메모리 제한을 두지 않는다(`SOS_WORKER_CGROUP_MODE=off`).
- **공유 서버:** 여러 사용자가 공유하는 서버에 배포할 때는 RSS 감시만으로 물리 메모리 안전을 가정하지 않고, Worker에 위임된 cgroup v2(`SOS_WORKER_CGROUP_MODE=required`, `SOS_WORKER_CGROUP_PARENT`)나 컨테이너 메모리 제한을 구성한 뒤 실제 제한이 적용되는지 확인한다.
- **소유권 상실:** 부모 비정상 종료·PostgreSQL 잠금 세션 상실 후 이전 실행이 결과를 잘못 확정할 위험을 자식 종료·소유권 재검증으로 줄인다. 이 보호가 세션 확인과 외부 커밋 사이의 모든 경합을 막는 분산 Fencing Token은 아니며, Iceberg 커밋 여부가 불확실하면 별도로 확인한다.

#### 연산별 실행 예산

| 구분 | 적용 기준 |
| --- | --- |
| 정렬 | 전체 순서가 필요한 계산(학습 입력 정렬, 분위수 임계값, 순위 지표, 생산 Pipeline의 시간 경계)은 DuckDB가 Attempt(또는 생산 Run) 소유 Stage로 Spill하며 실행한다(`duckdb_spill.py`). DuckDB에는 실행 RSS 예산의 일부만 주고, 정렬 결과는 파일로 쓰지 않고 순회한다. |
| 임시 공간 | Spill 한도는 Attempt가 이미 쓰는 임시 파일·결과 파일을 뺀 남은 Stage 예산이며, Stage 공간이나 메모리로 수용할 수 없을 때만 해당 계산의 자원 오류로 끝낸다. |
| 결과 회수 | Scoring 결과를 내려받는 판정 정책·평가·설명도 Attempt Stage를 써서 Worker가 크기를 감시하고 종료·복구 때 회수한다. |
| 병렬 읽기 | Polars 스트리밍 실행의 메모리는 데이터 크기가 아니라 병렬 읽기 폭에 비례한다. |
| 파티션 적재 | 파티션 Iceberg 테이블 적재는 배치마다 데이터 파일을 쓰고 한 Snapshot으로 커밋한다. |
| 동기 미리보기 | 동기 Feature 미리보기는 `SOS_FEATURE_PREVIEW_MAX_SECONDS`로 한 요청의 계산 시간을 제한한다. |

공유 예약은 여러 호스트의 실물 메모리 용량을 자동 보증하지 않는다. 다중 호스트 스케줄링·GPU 격리·임의 사용자 코드의 안전 실행은 실제 실행 인프라와 별도 검증이 필요하다.

<a name="wiki-external"></a>
<a name="데이터외부-시스템-경계"></a>

## 6.2.3 데이터·외부 시스템 경계

공개 데이터 가져오기는 Worker가 카탈로그에 고정한 원본 위치로만 나가는 연결을 쓴다([ADR 0026](adr/0026-public-data-import.md)). 받은 원본은 Worker 캐시(`<SOS 홈>/public-sources/<SHA-256>.zip`)의 다시 받을 수 있는 사본이고, 해시가 맞을 때만 다시 쓴다. 외부 연결이 막힌 환경에서는 이 기능만 쓸 수 없다.

Dataset 캐시는 재사용 가능한 로컬 복사본이며 원본 S3 객체·모델·Iceberg Snapshot의 보존 정책과 다르다. 사용 중인 캐시를 임의 축출하지 않으며 데이터 손상 시 원본으로부터 무결성을 확인한다.

#### 실행 환경별 의존성

- **API와 생산 환경:** API·초기화는 기본 의존성을 사용하고 ML 계산용 numpy·joblib·scikit-learn·SHAP·skops는 `ml` dependency group으로 설치한다. 모델 생산 Pipeline(Dagster)은 `dagster`와 `ml` 그룹을 함께 설치해 SOS와 같은 ML 판본으로 학습한다.
- **요청 검증:** 학습 제출·Fork의 매개변수 검증은 SDK를 로딩하지 않는다.
- **개발과 실행:** 개발 검사는 실제 ML 계산을 포함하므로 `dev` 그룹에 `ml`을 포함한다. 호스트 Worker 실행에는 `uv sync --locked --group ml`을 사용하고, 등록 Feature 실행에는 `--group feast`를 함께 선택한다.
- **서빙과 이미지:** `serving` 그룹은 `ml`에 Ray Serve를 더한 서빙 이미지용이다. 컨테이너 이미지는 Dockerfile의 `SOS_UV_GROUPS` 인자로 그룹을 고른다.

#### MLflow 연동

- **게시 판본:** [모델 기록의 관리 책임](contracts.md#wiki-model)에 따라 SOS는 게시 위치·SHA-256·Feature·Runtime·권한을 검증한다. 게시된 판본의 실행 여부는 MLflow와 독립적으로 판단한다.
- **복원 조건:** 외부 Registry 등록만으로 임의 직렬화 파일을 신뢰하지 않는다. SOS가 학습한 판본은 신뢰된 SOS 실행 환경만 쓴 joblib으로, MLflow에서 연결한 판본은 허용 타입만 복원하는 skops와 판본 기록의 전처리로 복원한다. 두 형식 모두 판본에 명시된 실제 아티팩트 형식을 사용하며 미기록 형식은 추정하지 않는다.
- **인증과 연결:** 인증정보는 서버 측에만 제공한다. 연결 상태의 의미는 [Workflows](workflows.md)를 따른다.

<a name="wiki-feast"></a>
<a name="feast-전문-runtime"></a>

## 6.2.4 Feast 전문 Runtime

등록 Feature의 Historical Retrieval을 지원하는 Worker 이미지에 Feast 0.67.0을 설치한다.
Feast SQL Registry는 SOS 메타데이터 DB와 분리된 PostgreSQL 서비스에 보관한다.
API는 Feast SDK를 설치하지 않고 Dataset·Actor 권한을 검증해 Job을 제출하며,
Worker는 등록·조회·명시적 폐기 작업에서만 Feast SDK를 호출하고 결과를
SOS 불변 Dataset으로 게시한다. 등록과 폐기는 같은 Registry 이름의 SOS DB
advisory lock을 사용해 외부 변경을 직렬화한다. Feast Registry가 불가용해도 일반 SOS Data·ML Job의 Worker 시작을
대기시키지 않는다.
현재 Offline 실행 모듈은 `feast_offline.py`의 DuckDB/Ibis·S3 호환 연결 방식이다.
Point-in-Time Join은 Entity 행마다 독립적으로 정해지므로 Entity Dataset을 Attempt Stage에
옮겨 `SOS_FEAST_ENTITY_BATCH_ROWS`행씩 조회하고 결과를 하나의 Parquet으로 잇는다. 배치 크기는
물리 설정이며 Entity 행 수로 조회를 거절하거나 입력을 자르지 않는다. DuckDB는 Stage로 Spill한다.
같은 Entity·시각에 Feature Source 행이 둘 이상이면 Feast가 어느 행을 고를지 정하지 않는다.
새 Offline Store 구현은 이 경계에서만 교체하고 SOS의 Job·Dataset·모델 API를 재정의하지 않는다.
현재는 게시 Parquet Feature Source, UTC Event Timestamp, Entity 시점 Dataset만
지원한다. Online Serving과 Iceberg SQL Catalog 직접 Feature Source 조회는 지원하지
않는다. Feast 전문 Worker는 API와 동일한 uv.lock의 별도 `feast` dependency group으로
설치한다. 별도 `pip install` 덧씌우기나 숨은 의존성 해석을 수행하지 않는다.

공식 Feast 0.67.0 UI는 로컬 개발 Compose에서 독립 서비스로 상시 실행한다.
SOS Worker의 `sos_features` PostgreSQL Registry를 공유하고 별도 Registry를
만들지 않는다. UI 전용 `feast_ui` SQL 역할에는 기존·향후 Registry 테이블
SELECT만 허용하며, DDL·Feature 적용·폐기 권한을 주지 않는다. 최초 시작 및
기존 볼륨 재시작 시 짧은 초기화 Job이 Registry 스키마를 준비하고 조회 권한을
적용한다. UI 서버의 Registry REST API는 변경 경로도 노출하므로 SQL 권한과
127.0.0.1 포트 바인딩을 함께 유지한다. SOS Actor 권한이 자동 상속되지 않으므로
일반 사용자·외부 네트워크에 직접 공개하지 않는다. Feast UI는 관리용 정의
탐색이며 Dataset·Job·Model 사용자 동작은 기존 SOS API로 수행한다.

<a name="wiki-serving"></a>
<a name="온라인-서빙-runtime"></a>

## 6.2.5 온라인 서빙 Runtime

온라인 추론은 Ray Serve가 실행한다([ADR 0019](adr/0019-ray-serve-online-serving.md)). `serving` 컨테이너가 Ray head와 Serve 복제본을 실행한다. 추론의 공식 경로는 SOS API이므로 Serve 포트는 호스트에 공개하지 않고, Ray Dashboard는 복제본 상태·로그를 보는 로컬 운영 도구로 localhost에만 공개한다([ADR 0020](adr/0020-serving-operator-visibility.md)).

복제본은 DB 자격 증명 없이 판본 기록이 가리키는 S3 아티팩트만 읽고, Worker와 같은 신뢰 복원 함수로 모델을 복원한다.

같은 `uv.lock`에서 설치했다는 사실이 같은 Runtime을 뜻하지 않는다. 복원 시 판본에 기록된 학습 Runtime(Python minor·numpy·scikit-learn)과 서빙 이미지에 실제 설치된 판본, 아티팩트 SHA-256을 대조하며, 불일치하면 복제본이 시작되지 않고 배포 실패 사유로 보고된다. 서빙 이미지의 이 판본들을 바꿀 때는 새 Runtime에서 학습한 판본으로 먼저 전환한 뒤 이미지를 교체한다.

#### 서빙 제어와 자원

- **제어와 복구:** `serving-controller`는 Job Worker·MLflow·Dagster와 분리된 프로세스로 SOS의 Endpoint 의도를 Ray Serve 선언형 Config에 반영한다. Ray Serve가 응답하지 않으면 잠시 기다렸다가 다시 시도하고, Ray가 재시작되거나 Ray에 적용된 Config가 의도와 다르면 다음 조정에서 의도한 Config를 다시 적용한다.
- **복제본 로그:** 복제본 로그는 컨테이너 표준 출력이 아니라 Ray 세션 로그에 남으며 Ray Dashboard에서 확인한다.
- **노드와 CPU:** 현재 구성은 단일 Ray head 노드이며 판본당 복제본 하나(CPU 0.25)를 둔다. 전체 CPU는 `SOS_SERVING_CPUS`(기본 2)로 정하며, 기본값에서는 전환 중인 판본을 포함해 복제본 8개까지 실행한다.
- **수용량 확인:** SOS API는 이 수용량을 Ray State API의 실제 노드 자원으로 확인해 넘치는 서빙 의도를 접수 단계에서 거절한다.

- **API 준비 상태:** API의 `/api/ready`는 DB·객체 저장소를 API의 필수 의존성으로, Job Worker와 온라인 서빙 Runtime을 따로 실행되는 기능으로 구분해 보고한다. Worker가 멈춰도 API와 온라인 추론은 계속 동작하며 상태는 `degraded`다.
- **온라인 추론 준비 상태:** 온라인 서빙은 서빙 중인 Endpoint가 있으면 실제 추론 Proxy로, 없으면 Ray head의 응답으로 판정한다. 서빙할 애플리케이션이 없으면 Ray는 추론 Proxy를 준비하지 않기 때문이다.

추론 요청에서는 Dashboard를 선행 조회하지 않는다. 실제 복제본의 응답으로 Endpoint 준비 여부를 판단하고, 추론 응답의 판본·시작 설정 지문·출력 계약을 검증한다. 배포 상태 관측과 추론 준비의 경계는 [ADR 0022](adr/0022-serving-inference-readiness.md)를 따른다.

<a name="wiki-scope"></a>
<a name="현재-구현의-범위"></a>

## 6.2.6 현재 구현의 범위

- **실행 단위:** 모델 생산 Pipeline의 Dagster OSS Runtime은 별도 Python 이미지와 Code Location·Daemon·Webserver·메타데이터 DB를 사용하되 SOS와 동일한 uv.lock에서 설치한다. Run은 Code Location 컨테이너에서 실행되며 MLflow와 SOS API 자격(`SOS_SUPPLY_TOKEN`)만 받고 SOS DB·저장소 자격은 받지 않는다.
- **입력과 의존성:** 학습 입력 파일은 읽기 전용 마운트(`/data/inputs`)로 전달한다. PostgreSQL 드라이버는 현재 dagster-postgres의 upstream psycopg2 의존성과 맞추어 유지한다.
- **활동 원본 준비:** CLUE-LDS의 로컬 원본 파일은 [활동 이상 탐지 모델 생산](getting-started.md#활동-이상-탐지-모델-생산)의 절차로 준비한다.

이미 생산한 모델 패키지는 Dagster의 `prepared_model_supply`를 통해 재학습 없이 등록할 수 있다. PCA 재구성 오차 모델은 기존 숫자 입력 전처리와 표준화·PCA Pipeline의 안전한 skops 복원, 모델별 점수 계약을 사용한다.

현재 프로젝트의 Python 3.12·잠금 의존성과 Compose 실행 형태는 **개발·배치 환경의 선택**이지 모든 모델 Runtime의 고정 명세가 아니다. 정확한 환경변수·예산 기본값 및 구현 세부사항은 `src/sos_platform/execution_budget.py`, `resource_admission.py`, `cgroup.py`, `worker.py`와 실행 설정이 정본이다.

설치와 설정 방법은 [Getting Started](getting-started.md)를 따른다. 실행 상태·복구는 [Workflows](workflows.md), 저장 결과의 의미는 [Contracts](contracts.md)를 따른다.
