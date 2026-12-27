# Changelog

첫 릴리스 전이다. `Unreleased`는 PR별 경과가 아니라 첫 릴리스에 포함될 사용자·외부 시스템 관점의 기능을 영역별로 요약하며, 변경 시 해당 항목을 갱신하거나 제거한다. 세부 경과는 PR과 Git 이력에 남긴다.

## Unreleased

### 데이터

- CSV(UTF-8·쉼표·첫 행 헤더)·Parquet·헤더 유무를 지정한 탭 구분 TSV/TXT를 등록하고 원본 SHA-256과 해석 설정을 보존한다. 형식이 불명확한 파일은 이유와 함께 거절한다.
- 검증한 공개 데이터(고정 URL·SHA-256·이용 조건 판본)를 이용 조건 확인 후 `public_import` Job으로 가져와 출처가 기록된 일반 Dataset으로 만든다(`GET /api/public-datasets`). 첫 원본은 CIC-IDS2017 정정판이며, 모델 입력 외 연결 문맥과 판본에 고정한 관측 ID를 보존한다.
- Iceberg 테이블 적재와 고정 Snapshot 참조, Dataset별 Snapshot Tag 보존, Catalog Table UUID·토큰에 고정한 테이블 쓰기 소유권을 제공한다. 파티션 테이블도 행 수 제한 없이 배치로 적재해 한 Snapshot으로 커밋한다.
- Data Explorer에서 Dataset 선택·컬럼 정보와 표 중심 조회·Understanding Profile(역할·탐색 후보)·컬럼 투영·필터·정렬 조회·DuckDB 탐색을 제공하고, 기본 분석과 전체 집계는 명시적 Job으로 실행한다. 빠른 프로파일과 부분 집계는 전체 행에서 고정 시드로 고른 무작위 표본으로 계산한다. 결과마다 분석 범위·선택 방식·실제 분석 행 수·근사 여부를 구별한다.
- Data Preparation에서 Polars Feature 변환(컬럼 이름 변경·무한값 결측 변환·그룹별 Lag·Rolling 등), 불투명 UUIDv4 관측치 ID 발급, Iceberg 적재를 독립 Job으로 실행한다. 변환 단계와 원본·변환 결과를 함께 탐색하며 Lag·Rolling 미리보기는 입력 행 수와 관계없이 전체 변환과 같은 결과 앞부분을 보이며, 한 요청의 계산 시간 한도를 넘으면 변환 Job으로 안내한다.

### 모델 활용

- 개발·배포 과정이 공급한 모델을 제공자가 지정한 이름·활용 설명·입력 조건·생성 근거·평가 근거와 함께 탐색하고, 모델 이름과 버전을 Playground·분석 결과·작업 이력에서도 공통으로 표시하며, 활용 설명이 미지정된 판본은 주제 안내 대신 해당 모델의 실제 출력 형식으로 소개한다. 선택한 데이터를 유지한 채 분석 주제를 탐색하거나 값을 직접 입력한다. 홈은 서비스와 분석 활용을 소개하며 데이터 목록, 분석 결과, 작업 이력에서 각 자원을 직접 열고 공통 탐색 트리와 계정 메뉴를 유지한다. 모델 상세는 개요·입출력·평가·모델 정보·연동 및 관리로 나누고, 데이터 미리보기 행 상세 및 점수순 목록의 관심 특성 비교와 기록된 Playground 실험 재사용을 제공한다. 화면 제목·작업명·버전·데이터셋·추론 서비스 등 사용자 용어를 통일하고 기술 식별자는 필요한 상세에 유지한다.
- Scoring은 접수 전에 Dataset의 Feature 이름·자료형을 모델과 대조하고, 불일치를 해결할 곳별(데이터 준비의 이름 변경·실수형 변환, 원본의 Feature·자료형 준비)로 알린다. 데이터 준비로 모델 문맥을 유지한 채 이동해 필요한 변환을 초안에 더하고 미리보기로 다시 확인한 뒤, 결과 Dataset을 같은 모델에 적용한다. 학습 시 고정한 시간 경계의 Calibration/Test 구간 선택, 원본 관측 시각·관측치 ID 보존을 지원하며, ID를 선택한 분석은 결과에서 정확한 원본 관측을 조회한다.
- 하나의 분석 결과 화면에서 실제 점수 분포·점수 구간과 상위 건수·비율의 순위 범위를 연결해 탐색한다. 같은 분석의 관측을 비교 기준으로 고정하여 점수와 입력 차이를 살펴보고, Playground와 동일한 특성별 학습 분포 및 기여도 표현을 사용한다. 새 학습 판본은 실제 적합 입력의 Feature 참고 분포를 전체 또는 비용이 제한된 표본으로 보존하고 분석 행 수를 표시하며, 기존 판본은 보존된 중앙값만 비교한다. 분포의 P50과 입력 복원의 학습 기준 중앙값을 구별한다. 학습 Dataset·Job·Attempt·저장 위치·해시·매개변수와 학습 규모·내부 선택·결측 정책·학습 점수 집계는 모델 소유자·관리자만 조회한다. 모델 점수 기여는 선택적으로 Permutation SHAP으로 확인한다.
- Playground에서 학습 기준·관측값·직접 입력을 선택하고 관심 특성의 읽기 좋은 수치·단위 표시와 정밀한 인라인 편집, 검색 기반 선택, 전체 특성 및 구조화된 입력을 하나의 입력 상태로 다룬다. 계산 전에도 관심 특성과 연동된 학습 범위 레이더·범위 비교로 입력 패턴을 표시하고 지정 비교 기준을 유지한다. 검색과 입력 편집은 명시적 계산 실행과 분리하고 좁은 화면에서도 선택 특성의 이름과 편집값을 확인할 수 있다. 사용자가 선택한 즉시 계산은 준비된 온라인 추론만 이용한다. 모델 출력은 실제 이상 점수의 분포상 위치와 동일 모델 비교를 우선하고, 분석 관측을 가져오면 해당 분석의 실제 점수 분포를 사용하며 열람 가능한 학습 분포와 전환하고 점수 구간·특성 범위의 상세 정보를 단계적으로 제공하며 학습 특성 참고 범위와 계산된 점수 기여도를 특성별로 연결한다. 필요한 입력·점수는 작업에 보존하고 복원할 수 있다.
- 판정 정책은 보정 결과와 별도로 판본 관리해 호환되는 다른 Scoring Result에 적용하고, 같은 모델·점수 계약의 산정 데이터와 조건을 조회하여 기준을 선택하며 현재 분포의 예상 검토량과 실제 적용 결과를 구별하고, 평가는 레이블 유무에 따라 지표를 구별한다. 화면에서 선택한 판정 기준의 조회가 끝나지 않았거나 실패했을 때는 해당 평가 제출을 차단한다. 점수 순위 탐색의 목표를 판정 기준 설정으로 이어 쓰며, 같은 점수에 적용한 기준의 실제 검토량·포착·누락·정밀도·재현율을 비교한다. 레이블 기반 평가에는 실제 판정 구성과 순위 지표를 표시하며, 다른 점수에서 만든 기준과 레이블 없음·미평가를 구별한다. 판정 기준·평가 이력은 선택한 점수 결과와 적용 조건으로 조회하고, 모델 상세의 평가 목록은 평가한 Dataset 이름과 판정 기준으로 구별한다(`GET /api/ml/models/{id}/evaluations`의 `dataset_name`·`policy`). 생산 Pipeline이 정한 임계값은 모델 소유자·관리자가 모델 상세에서 확인하고 판정 기준으로 바로 고른다. 목표로 정한 상위 비율과 실제 검토 비율을 따로 표시한다.
- 모델 소유 계정이 자기 평가 중 일부를 기준 데이터 설명과 함께 공개 평가 근거로 지정하면, 사용자는 모델 상세와 주제 화면에서 검토 대상·실제 이상·놓친 이상·정밀도·재현율·순위 지표의 집계를 본다(`PUT /api/ml/models/{id}/offering/evaluations`). 평가 Dataset·관측값은 공개하지 않는다.
- 모델 탐색과 분석 주제 트리에서 제공 모델을 발견한다. Playground(/playground)는 모델 선택 즉시 합성 기준값 또는 직접 입력에서 시작하며, 분석 관측값·등록 데이터·이전 실험을 같은 작업 공간에서 불러와 관심 특성·학습 분위수 기반 입력 조절과 실제 출력 비교를 지원한다. 원본·현재 입력 비교와 선택 특성의 학습 분포를 제공하고 특성 한글 표시명·단위·그룹·관심 특성 제안은 하나의 표시 메타데이터를 사용하며 모델 문맥에서 모르는 키는 원문으로 표현한다. 점수 분포에서 관측 구간을 탐색하고 판정 기준을 저장하기 전 목표·가능 검토량을 확인한다. 분석 주제(/topics/<주제>)는 공통 분석 목적의 모델을 찾는 선택적 문맥이다. Dataset 전체 분석 및 기존 결과는 별도 분석 및 결과 화면(/scoring)에서 시작하거나 이어서 이용하며, 저장된 결과의 관측값을 Playground로 가져와 같은 모델에서 다시 실험할 수 있다. Dataset Scoring 명령은 새 요청 키를 생성하고 재시도에는 같은 키를 사용하도록 안내한다.
- 분석 주제는 입력·출력과 독립적인 분석 목적이다. 학습·MLflow 연결 요청 또는 모델 상세에서 판본의 주제를 지정한다. 같은 주제의 모델도 서로 다른 입력 특성을 사용할 수 있으며 데이터 적용은 실제 판본의 계약을 따른다. 네트워크 흐름 기본 생산 예시는 수정 CICFlowMeter의 통계 76개를 원래 헤더로 사용한다. (`GET /api/topics`의 `required_features`·`output_type`은 `starter_features`·`starter_output_type`으로 변경.)
- 서빙 중인 모델은 `POST /api/serving/endpoints/{id}/predict`로 관측값을 바로 점수화한다. Playground는 준비된 동일 판본의 온라인 추론을 사용해 결과를 비교하고, 필요한 실험만 기록형 작업으로 저장한다. 온라인 배포 없이도 Worker에서 실행할 수 있다.

### 모델 공급과 운영

- 모델 생산(학습·평가·MLflow 등록)은 Dagster의 생산 Pipeline(`anomaly_production`, Run 설정 `topic`이 입력 Feature를 정함)이 SOS DB 접근 없이 직접 실행하고, SOS는 MLflow 고정 모델 버전을 다시 학습하지 않고 Model Revision으로 연결한다(`POST /api/ml/models/imports`, 진행 조회·취소는 공통 Job API). 연결은 모델 패키지(`sos_model.json`·`estimator.skops`)의 허용 타입 복원과 검증 점수 재현을 확인한 뒤 게시하며, Model Revision은 출처(`source_kind`·`source`)를 가진다. SOS Pipeline 제출 API·화면과 Workflow 제출 기록은 제거했다.
- 공개 CIC-IDS2017 정정판(CNS2022)을 네트워크 흐름 주제의 학습 입력(정상만 있는 월요일)과 레이블 평가 Dataset(화~금, 효과 없이 끝난 공격 시도 제외)으로 준비하는 `scripts/prepare_cic_ids2017.py`를 제공한다. 원본은 저장소·이미지에 포함하지 않고 고정한 SHA-256으로 확인하며, 출처·인용·제외 행 수를 manifest에 남긴다.
- 학습·모델 관리·Feature 정의 변경은 `kind: service` 전용 `automation` 역할과 관리자만 할 수 있다. `scripts/supply_model.py`는 MLflow 고정 버전 연결 또는 실제 Dataset 학습으로 판본 게시·제공·선택적 온라인 서빙을 연결하고 상태 파일로 중단 후 재개한다. 모델 체험과 Dataset 적용을 독립적으로 진입할 수 있다.
- 모델 제공·설명 수정·중단을 명시적으로 관리하며, 제공 중단은 새 적용만 막고 기존 결과를 유지한다. 제공 중인 판본은 중단 후 삭제할 수 있다.
- Isolation Forest 학습은 전체·명시적 표본 입력, UTC 시간 분할, Train 중앙값 결측 정책을 지원하고 불변 Model Revision을 남긴다.
- MLflow가 Experiment·Run과 생산 Pipeline의 원본 Registry 정본이다. SOS는 Outbox로 기록과 SOS 판본 등록을 재시도하되, 판본의 사용 여부(수명주기·보관)와 모델 그룹은 SOS가 정하므로 MLflow 장애가 Scoring·Playground·추론·서빙·제공을 막지 않는다. 판본·그룹 보관과 영향 확인 후 영구 삭제를 지원한다.
- Ray Serve 기반 온라인 서빙 Endpoint를 제공한다. 모델 상세에서 권한 있는 사용자가 최초 배포를 명시적으로 요청하거나 공급 자동화가 배포·판본 전환을 요청하고, 독립 컨트롤러가 새 판본의 준비를 확인한 뒤에만 전환하며 실패 시 기존 판본을 유지한다. 서빙 Runtime 자원을 넘는 배포·전환은 접수 단계에서 이유와 함께 거절하고, 실제 Config가 의도와 다르면 되돌린다. Dashboard의 배포 관측과 실제 추론 준비를 구별하고 관리 경로 장애가 정상 추론을 차단하지 않으며, 추론 응답의 판본·설정 지문·출력 계약이 일치할 때만 전달한다. 운영 화면에서 상태 확인·되돌리기·중단·삭제를 하고, 복제본 상태·로그는 로컬 운영 도구인 Ray Dashboard로 확인한다. `/api/ready`는 API 전체 장애와 Job 실행·온라인 서빙 기능의 장애를 구별한다.
- Feast가 등록 Feature 정의·Feature Service·시점 조회의 정본이다. 등록·조회·폐기는 별개 Job이며 로컬 운영자는 읽기 전용 Feast UI로 Registry를 탐색한다. 시점 조회는 Entity 행 수 한도 없이 Entity를 배치로 나누어 조회한다(`SOS_FEAST_ENTITY_BATCH_ROWS`는 물리 배치 크기).

### 플랫폼

- Token 인증과 역할(`viewer`·`researcher`·`operator`·`administrator`·`automation`), Dataset·Job·모델 소유권, PostgreSQL 감사 이벤트를 적용한다.
- Job·Attempt는 종류와 관계없이 공통 수명주기 API(`GET /api/jobs?kind=…`·`GET /api/jobs/{job_id}`·`POST /api/jobs/{job_id}/cancel`)로 조회·취소하고, 기능별 API는 제출만 맡는다. 멱등성 키, 취소, Worker 복구, 자원 수용 판단과 선택적 cgroup v2 메모리 격리, Attempt별 결과 게시 무결성을 따른다.
- Scoring 결과의 점수순 관측값 탐색은 결과마다 한 번 만든 불변 색인 조각을 읽어, 결과 크기와 관계없이 페이지마다 같은 비용으로 조회한다.
- 데이터 크기에 따라 처리 경로나 계산 의미를 나누지 않는다. Scoring 순위 지표, 판정 정책·평가, 학습 점수 근거, 생산 Pipeline의 학습·평가는 점수·입력을 메모리에 모으지 않고 배치 순회와 디스크 Spill 외부 정렬로 정확히 계산한다.
- API 오류는 코드·재시도 정책·요청 ID를 포함한 구조화 응답으로 제공하며 웹 타입은 생성 OpenAPI를 사용한다.
- **API 호환성 변경 — 모델 조회:** `GET /api/ml/models/{revision_id}`와 `GET /api/ml/offered-models`의 `items[].model`은 소유자·관리자가 아닌 소비자에게 `dataset_id`, `dataset_version`, `job_id`, `attempt_id`, `location`, `sha256`, `params`를 반환하지 않는다. 필드는 `null`이 아니라 응답에서 제거되며, `training_score_summary`는 빈 객체이고 Runtime도 공개 정보로 제한된다. 공개·전체 응답은 `creation_evidence_visible`로 구분하며, 필드 부재는 모델 오류나 기록 부재를 뜻하지 않는다. 소유자·관리자의 전체 응답은 유지한다.
- **API 호환성 변경 — 모델 그룹·보관:** MLflow 기반 `/api/ml/registry/groups*`와 `/api/ml/registry/models`를 제거했다. 모델 그룹은 `/api/ml/model-groups`, 판본 보관·복원은 `PUT`·`DELETE /api/ml/models/{id}/archive`로 관리하며 모델 응답의 `archived_at`·`group_archived_at`이 보관 상태다. `registry_version`은 MLflow 등록 기록이며 사용 조건이 아니다.
- **API 호환성 변경 — Job 조회·취소:** 기능별 Job 목록·상세·취소 경로(`/api/ml/{train,scoring,playground,policies,evaluations,explanations}/jobs`의 조회·`/{job_id}`·`/cancel`, `/api/ml/models/imports/{job_id}`, `/api/explorations/jobs`의 조회·상세·취소)를 제거했다. 공통 Job API를 사용하며 제출 경로와 Job 응답 필드는 같다.
- 저장소 보존 상태 진단과 감사 조회를 운영 권한에 제공하며 객체를 자동 삭제하지 않는다.
- `make up`으로 API·Worker·Web·Dagster·MLflow·Feast UI를 Docker Compose로 실행하고, Scalar API Reference를 외부 CDN 없이 제공한다. 루트 `.env`의 실행·탐색·캐시·업로드·객체 점검 설정을 필요한 API·Worker에 전달하며 호스트 Web도 같은 파일에서 포트를 읽는다. 설치별 제품 브랜드명과 인스턴스 표시명을 관리자 권한으로 설정한다.
