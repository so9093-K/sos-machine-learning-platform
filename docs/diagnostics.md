<a name="오류진단상관관계-운영-기준"></a>

# 7. 보안 및 운영 안정성

[기술 설계 위키](README.md) · [프로젝트 홈](../README.md)

[7.1 권한과 보존](contracts.md#wiki-permissions) · [7.2 오류와 관측 기준](#wiki-rules) · [7.3 장애 진단과 복구](#wiki-runbooks)

<a name="wiki-rules"></a>
<a name="오류와-관측-기준"></a>

## 7.2 오류와 관측 기준

[반복 장애별 진단 절차](#wiki-runbooks) · [오류 코드 변경 시 검증](#wiki-verify)

<a name="wiki-truth"></a>
<a name="책임과-source-of-truth"></a>
<a name="문제별-확인-기준"></a>

### 7.2.1 문제별 확인 기준

- **오류 의미·정책:** `src/sos_platform/errors.py`의 Error Catalog가 정본이다. 코드와 의미는 안정적으로 유지하며 사용자용 문구는 수정할 수 있다.
- **실제 실행 결과:** PostgreSQL의 Job·Attempt 상태, 객체 게시 의도·Snapshot 보존 의도가 정본이다.
- **외부 커밋의 실체:** Iceberg Catalog의 Snapshot과 `sos.attempt-id`가 정본이다. DB의 Failed만으로 Append가 발생하지 않았다고 판단하지 않는다.
- **권한·중요 변경 결정:** PostgreSQL `audit_events`가 트랜잭션과 연결되는 정본이다. 이 기록은 외부 변경 불가능한 감사 저장소를 대체하지 않는다.
- **기술적 원인·시각:** 구조화된 JSON 로그는 진단 증거다. 로그나 Trace가 없더라도 Job/Attempt 상태는 유지되어야 한다.

- **모델 생산 이력:** Dagster Run과 이벤트, MLflow Run·모델 버전이 정본이다. SOS에는 연결 Job(`ml_import`)과 그 결과 판본만 남는다.

<a name="wiki-errors"></a>
<a name="오류-응답과-호환성"></a>

### 7.2.2 오류 응답과 호환성

오류 응답의 필드와 타입은 `ProblemOut`에서 확인한다. HTTP 상태와 `X-Request-ID`도 전달한다. 웹은 OpenAPI에서 생성한 TypeScript 타입을 사용한다.

- 서버 자원 설정이 잘못됐거나 Worker 예산이 하위 실행기의 논리 메모리를 포함하지 못하면 **사용자 입력 422가 아닌 서버 내부 500**이다. 오류 응답은 설정 원문·비밀값을 반환하지 않으며, 관리자는 실행 환경과 자원 정책을 확인해야 한다.
- `never`: 사용자 입력·권한 또는 상태를 수정해야 한다. 자동 재시도하지 않는다.
- `after_refresh`: 현재 상태를 재조회하고 재시도가 안전한지 판단한다. 쓰기 재실행을 자동 승인하는 의미가 아니다.
- `after_delay`: 명시적으로 멱등성을 보장하는 요청에만 지연 재시도할 수 있다.
- `manual_verification_required`: 외부 커밋 여부를 조사하기 전 반복 실행하지 않는다. 웹은 오류 코드·요청 ID와 함께 중복 제출 금지 안내를 표시한다.
- 인증 실패의 `WWW-Authenticate` 헤더, 404 리소스 은닉, 표준 `detail` 필드와 API-first OpenAPI 검증을 유지한다.

<a name="wiki-logs"></a>
<a name="correlation과-로그-보안"></a>

### 7.2.3 Correlation과 로그 보안

- 단일 HTTP 요청의 Request ID는 서버가 생성하며, 외부 요청이 보낸 추적 식별자를 무검증으로 믿지 않는다.
- API의 비동기 작업 생성 시 Request ID를 Job에 저장하고 생성·종료·복구 감사에 연결한다. Attempt는 해당 Job의 일부이다.
- `job_id`, `attempt_id`, `error_code`, `failure_stage`는 단계와 원인 검색의 핵심 식별자다. Metrics Label에는 고유 ID를 사용하지 않는다.
- `observability.emit()`은 허용된 이벤트 속성만 구조화 로그로 내보낸다. 토큰·S3 Key·SQL·환경 변수·예외 원문·데이터 Payload·Stack Trace를 기록하지 않는다.
- API/Worker 실행에 로그 수집기나 외부 APM 서비스는 필수가 아니다. 로그 저장소를 상태·감사·커밋 판정의 원본으로 만들지 않는다.

Worker의 `worker.staging.cleanup_failed`는 정리를 모두 시도한 뒤 실패한 파일·스테이징마다 기록한다. `job_id`·`attempt_id`와 고정 `operation` 항목명, `exception_type`으로 대상을 구분하며 정리 실패가 확정된 Job 상태를 변경하지 않는다.

<a name="wiki-limits"></a>
<a name="로그-크기보관-정책"></a>

### 7.2.4 로그 크기·보관 정책

- `make logs`는 `docker compose logs --tail 80`로 최근 서비스 로그만 조회한다.
- Compose의 `json-file` 로그 드라이버는 서비스별 2 MiB × 3개 파일로 회전한다. 이 로그는 시스템 상태·감사·커밋의 정본이 아니며, Token·S3 Key·원본 데이터가 출력되지 않도록 구조화 로그 허용 목록을 적용한다.

<a name="wiki-time"></a>
<a name="mlflow-run-시각-및-기록-계약"></a>

### 7.2.5 MLflow Run 시각 및 기록 계약

새 MLflow Run의 `start_time`과 종료된 Run의 `end_time`은 SOS Job의 실제 Attempt 시작·종료 시각을 UTC 기준 Unix 밀리초로 변환해 기록한다. Attempt가 없는 Job은 기록된 Job 접수·갱신 시각을 사용한다. 형식이나 타임존이 불명확한 시각은 임의로 보정하지 않으며, Outbox 재시도는 이미 만든 Run의 시작 시각을 바꾸지 않는다.

<a name="wiki-runbooks"></a>
<a name="runbooks--반복-가능한-수동-진단"></a>

## 7.3 장애 진단과 복구

<a name="wiki-input"></a>
<a name="입력권한-오류"></a>

### 7.3.1 입력·권한 오류

1. 사용자가 제시한 `error_code`와 `request_id`를 확인한다.
2. `422`는 누락 필드·타입과 요청 자체를 확인한다. 사용자 데이터를 진단 로그에 붙이지 않는다.
3. `401/403`은 Actor 권한과 `audit_events`의 판단을 확인한다. 리소스 소유권을 숨기는 `404`를 존재 여부 확인 수단으로 사용하지 않는다.
4. 입력 수정·권한 요청은 사용자 행동이며 오류만으로 자동 반복 요청하지 않는다.

<a name="wiki-trace"></a>
<a name="운영자-원인-조회와-커밋-경계"></a>

### 7.3.2 운영자 원인 조회와 커밋 경계

- `GET /api/v2/audit?request_id=<UUID>` 또는 `?job_id=<UUID>`는 `audit.read` 역할에서 과거 기록을 조회할 수 있다.
- `GET /api/v2/diagnostics/jobs/{job_id}`는 동일한 감사 권한을 필요로 하며, 작업·실행 시도의 실패 단계, 분류된 원인 및 예외 **클래스명**만 반환한다. 원문 오류·원본 데이터·비밀은 반환하지 않는다.
- `iceberg_prepare` 중단은 Append 미진입이 확인된 실패, `iceberg_commit` 진입 이후는 실제 커밋 결과가 불확실한 실패로 분류한다. Worker가 예고 없이 종료되면 단계 확인 자체가 불가능할 수 있어 모든 실행 중 Iceberg 복구에는 보수적으로 수동 Snapshot 검증을 적용한다.
- `failure_category=unclassified`는 원인 미확정을 의미한다. 임의의 예외 메시지를 자동으로 노출하거나 분류하지 않는다.

<a name="wiki-audit"></a>
<a name="감사-기록-또는-관측-서비스-장애"></a>

### 7.3.3 감사 기록 또는 관측 서비스 장애

1. DB 트랜잭션 내 필수 감사 쓰기 실패는 비즈니스 변경을 롤백해야 한다. 접근 거부는 감사 기록이 실패해도 허용으로 바뀌지 않는다.
2. 로그 출력 장애와 외부 수집기 장애는 데이터 커밋의 성공·실패를 임의로 바꾸지 않는다.
3. 장애 당시의 Request/Job/Attempt ID와 확인 불가 영역을 기록한다. 근거 없이 원인을 단정하지 않는다.

<a name="wiki-storage"></a>
<a name="postgresqls3-저장-실패"></a>

### 7.3.4 PostgreSQL·S3 저장 실패

1. API Request ID 또는 Job ID에서 관련 Attempt 및 실패 단계(`processing`, `publication`)를 찾는다.
2. `make doctor`로 컨테이너의 Health 상태와 `/api/ready` 응답을 확인한다. `services`(DB·S3)가 준비되지 않으면 503으로 API 전체 장애이고, `features`(Job 실행·온라인 서빙)만 멈췄으면 `degraded`로 해당 기능의 장애다.
3. DB 객체 게시 의도 `Pending`·`Failed`와 S3 실제 객체, Dataset 참조를 대조한다.
4. `candidate`는 삭제 허가가 아니다. Storage Health는 관측 도구이며 사용자 객체를 자동 삭제하지 않는다.
5. 원인 확정 전 재실행·공유 객체 삭제를 수행하지 않는다.

<a name="wiki-commit"></a>
<a name="worker-중단iceberg-커밋-여부-불확실"></a>

<a name="735-worker-중단iceberg-커밋-여부-불확실"></a>

### 7.3.5 Worker 중단 및 Iceberg 커밋 확인

1. Job ID·Attempt ID·`request_id`, 실패 단계 및 `job.recover` 감사 기록을 대조한다.
2. Iceberg의 `sos.attempt-id` Snapshot 속성으로 실제 Append 커밋을 검증한다.
3. Snapshot과 보존 Tag 상태를 별도로 확인한다. Dataset 등록 실패 후 Tag가 남아도 제거하지 않는다.
4. 커밋의 성공 또는 실패가 확인되지 않으면 재적재하지 않는다. `manual_verification_required`를 그대로 유지한다.
5. 일반 변환 Job도 Attempt별 결과 경로·미확정 S3 게시 의도를 확인한 후 재시도한다.

<a name="wiki-public"></a>
<a name="공개-데이터-가져오기"></a>

### 7.3.6 공개 데이터 가져오기

1. `SOS-PUBLIC-DATA-UNAVAILABLE`이면 Worker 컨테이너에서 원본 위치로 HTTPS 연결이 되는지 확인한 뒤 같은 부분을 다시 가져온다. 이미 받은 원본은 캐시에서 다시 쓴다.
2. `SOS-PUBLIC-DATA-MISMATCH`이면 받은 원본의 크기·SHA-256이 카탈로그와 다르거나 접수 뒤 이용 조건·준비 방법 판본이 바뀐 것이다. 다른 원본으로 대체하지 않으며, 원본 제공처의 변경을 확인하고 카탈로그를 코드 변경으로 갱신한다.
3. 가져온 Dataset의 출처는 작업 이력의 가져오기 Job 결과(`public_source`)에서 확인한다.

<a name="wiki-production"></a>
<a name="모델-생산연결"></a>

### 7.3.7 모델 생산·연결

#### 생산 환경 확인

`make status`에서 `dagster-postgres`, `dagster-code`, `dagster-webserver`, `dagster-daemon` 상태를 확인한다. Dagster 장애는 기존 SOS 판본·Scoring·서빙에 영향을 주지 않는다.

#### SOS 연결 및 재시도

- **기존 생산 결과:** 생산 Run이 `register_in_mlflow`까지 성공했다면 MLflow 버전은 이미 있으므로 다시 학습하지 않는다. `connect_to_sos` 단계의 성공 결과(`sos_model_revision`)나 SOS 연결 Job을 먼저 확인한다.
- **연결 상태별 처리:** 이미 게시된 `model_revision_id`가 있으면 해당 판본을 그대로 제공·배포한다. 연결 Job이 실행 중이면 그 상태를 조회하고, 접수되지 않았거나 실패·취소가 확정되어 판본이 없는 경우에만 공급 스크립트 또는 연결 API로 다시 연결한다.
- **중복 방지:** 같은 MLflow 버전이라는 이유만으로 Dagster와 CLI의 서로 다른 제출이 같은 SOS 판본을 재사용하지는 않는다. CLI 공급을 선택하는 새 생산 Run은 `connect_to_sos: false`로 실행한다.

#### 연결 오류별 대응

- 연결 Job이 `SOS-ML-IMPORT-SOURCE-UNAVAILABLE`이면 MLflow 상태와 모델 이름·버전(READY)을 확인한다.
- `SOS-ML-IMPORT-INVALID`면 패키지 파일·구조 또는 검증 점수 재현 실패이므로 생산 Pipeline의 패키지를 확인한다.
- `SOS-ML-MODEL-RUNTIME-INCOMPATIBLE`이면 생산 환경의 Python minor·numpy·scikit-learn을 SOS와 맞춘다.

<a name="wiki-tracking"></a>
<a name="mlflow-기록모델-등록-재시도"></a>

### 7.3.8 MLflow 기록·모델 등록 재시도

1. 학습·연결 Job이 `Succeeded`지만 `MLflow 기록·모델 등록 실패`로 대기한다면 다시 제출하지 않는다. 판본은 등록 기록과 무관하게 제공·Scoring·서빙에 쓸 수 있다. 전송 중인 판본은 삭제가 거부되므로 전송이 끝난 뒤 다시 요청한다.
2. `GET /api/ml/tracking/jobs/{job_id}`의 `state`, `attempts`, `last_error_code`를 조회하고, 필요하면 로컬 운영 UI(`http://localhost:9606`)에서 해당 Registered Model·Version을 확인한다.
3. 코드나 연결 문제를 수정한 뒤 기존 전송 Outbox의 `Retry`가 다시 시도하는지 확인한다. 중복 Model Version 등록을 막는 Job ID·SHA 검증은 유지한다.

<a name="wiki-serving"></a>
<a name="온라인-서빙-장애전환-실패"></a>

### 7.3.9 온라인 서빙 장애·전환 실패

#### 상태 및 로그 확인

- **조회 경로:** `GET /api/serving/endpoints/{id}`의 `ready`, `runtime.reachable`, `runtime.active`·`runtime.pending`의 `status`·`status_reason`을 확인한다. 웹에서는 **온라인 서빙** 화면이 같은 값을 보인다.
- **상태 해석:** `status_reason`은 실패 원인의 마지막 문장이거나 자원을 기다리는 이유다. `OUT_OF_SYNC`는 서빙 Runtime에 의도와 다른 Config가 적용된 상태이며 컨트롤러가 다음 조정에서 되돌린다.
- **복제본 로그:** 실패 메시지 전체와 복제본 로그는 Ray Dashboard(`http://localhost:9609`)의 Serve 화면에서 `runtime_application` 이름으로 찾는다. 컨테이너 표준 출력(`make logs`)에는 남지 않는다.

#### 장애 유형별 대응

- **Runtime 연결 장애:** `runtime.reachable`이 거짓이면 `make status`에서 `serving`·`serving-controller` 상태를 확인한다. Ray가 재시작되면 컨트롤러가 다음 조정에서 같은 Config를 다시 적용하며, 그동안 추론은 `SOS-SERVING-UNAVAILABLE` 또는 `SOS-SERVING-NOT-READY`로 응답한다.
- **추론 요청 거부:** `ready`가 참인데 추론이 409(`SOS-ML-MODEL-ARCHIVED`·`SOS-ML-MODEL-INVALID`)이면 활성 판본이나 그 그룹이 보관됐거나 삭제 중이다. 복원하거나 다른 판본으로 전환한다.
- **판본 전환 실패:** 전환 대상이 배포 실패면 기존 활성 판본은 그대로 요청을 처리한다. `status_reason`이 Runtime 불일치면 서빙 이미지의 Python minor·numpy·scikit-learn이 판본의 학습 Runtime과 다른 것이므로 같은 Runtime에서 학습한 판본을 공급한다. 원인을 고치기 전에는 전환을 취소한다.

#### 컨트롤러 이벤트

`make logs`의 `serving-controller` 구조화 로그에서 다음 이벤트를 확인한다.

| 이벤트 | 의미 | 확인 항목 |
| --- | --- | --- |
| `serving.config.applied` | Config 적용 | 적용 시점 |
| `serving.application.failed` | 애플리케이션 실패 | 상태 변경 시 한 번 기록된 `endpoint_id`·`model_revision_id`·`status` |
| `serving.revision.activated` | 판본 활성화 | 전환 시점 |
| `serving.reconcile.unavailable` | 조정 실패 | `failure_type`·`status`로 Ray 연결 장애와 Config 거절 구분 |

**서빙 설정 복구**

서빙 의도와 판본은 SOS DB가 정본이다. Ray에 적용된 Config가 의도와 다르거나 애플리케이션이 사라지면 컨트롤러가 다음 조정에서 의도한 Config를 다시 적용하므로, 변경은 SOS로 요청한다.

<a name="wiki-verify"></a>
<a name="코드-변경과-검증"></a>

## 7.4 코드 변경과 검증

새 오류는 Error Catalog에 의미·메시지·재시도 정책을 등록하고 API·Web·Worker에서 사용한다. 검증이 필요한지는 [테스트·CI 기준](testing.md)에 따라 실제 결함 탐지 효과와 비용으로 판단하며, 특정 테스트 계층이나 목록을 자동 의무화하지 않는다. 긴급 버그 수정에서도 로그만 보고 데이터나 Tag를 삭제하지 않는다.
