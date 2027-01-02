# 시작하기

[기술 설계 위키](README.md) · [프로젝트 홈](../README.md)

SOS의 로컬 개발 환경을 실행하고 데이터 탐색과 준비된 모델의 활용을 시작하는 안내다. 모델과 Feature는 개발 환경에서 만들고 배포 과정이 SOS에 공급하며, SOS 웹은 그 기능을 이해하고 활용하는 곳이다. 각 목적은 독립적으로 시작할 수 있다.

[환경 실행](#wiki-start) · [첫 데이터](#wiki-dataset) · [모델 활용](#wiki-apply) · [모델 공급](#wiki-supply) · [Feature 등록](#wiki-features) · [종료와 문제 해결](#wiki-shutdown)

<a name="wiki-setup"></a>

## 실행 준비

Docker Compose와 GNU Make가 필요하다. x86_64·ARM64(Apple Silicon 포함)에서 같은 명령을 쓴다. 개발용 Compose는 Token 인증이 필수이므로, 저장소 루트에서 `.env.example`을 복사한 후 관리자 토큰을 생성한다. 아래 명령에는 Python 3가 필요하다.

```bash
test -e .env || cp .env.example .env
python3 - <<'PY'
import hashlib
import json
import secrets

token = secrets.token_urlsafe(48)
fingerprint = hashlib.sha256(token.encode()).hexdigest()
print("Bearer Token (별도 안전 보관):", token)
print("SOS_AUTH_TOKEN_HASHES=" + json.dumps({
    fingerprint: {"actor_id": "local-admin", "kind": "human", "roles": ["administrator"]}
}, separators=(",", ":")))
PY
```

출력된 `SOS_AUTH_TOKEN_HASHES=...` 한 줄을 `.env`에 추가한다. **Bearer Token 원문은 `.env`나 Git에 넣지 말고 별도로 안전하게 보관**한다. 토큰 지문 매핑이 없으면 API는 기동하지 않는다. 다른 계정은 같은 형식으로 지문을 추가하며, 역할은 `viewer`·`researcher`·`operator`·`administrator`와 서비스 계정 전용 `automation`이다.

<a name="wiki-start"></a>

## 실행과 접속

```bash
make up       # 개발 서비스 기동·DB migration·Ready 확인
make status   # 컨테이너 상태 확인
make doctor   # 설정·준비 상태 진단
```

- Web UI: `http://localhost:9601`
- API: `http://localhost:9602`
- API Reference: `http://localhost:9602/docs`

Web UI의 인증 화면에 보관한 Bearer Token을 입력한다. 토큰은 브라우저 메모리에만 보관되므로 다시 접속하면 재인증이 필요하다. 포트와 실행 구성은 [Compose](../compose.yaml)와 [Makefile](../Makefile)을 따른다.

저장소 루트 `.env`의 포트·자원 설정은 Compose가 해당 서비스에 전달한다. Web을 호스트에서 실행할 때도 루트 `.env`를 읽는다. Python API·CLI를 호스트에서 직접 실행하면 `.env`를 자동으로 읽지 않으므로 필요한 연결 설정을 실행 환경에 전달한다. 설정 변경은 해당 컨테이너를 재생성한 뒤 적용된다.

<a name="wiki-dataset"></a>

## 첫 Dataset 탐색

1. 홈의 **데이터 탐색 시작** 또는 메뉴의 **데이터 → 데이터 탐색**을 연다. **데이터 추가·연결 → 파일 가져오기**로 CSV·Parquet·TSV/TXT를 등록한다. CSV는 UTF-8·쉼표 구분·첫 행 헤더 형식이어야 하며, Excel에서는 'CSV UTF-8(쉼표로 분리)'로 저장한다. TSV/TXT는 UTF-8 탭 구분 데이터이며 등록 시 헤더 유무를 지정한다.
2. 등록된 Dataset의 구조와 판본을 확인한다. 필요하면 **기본 분석 실행**을 요청하거나 **데이터 조회**·**탐색**에서 일부 데이터를 살펴본다. 업로드만으로 분석 Job이 실행되지는 않는다.
3. 전체 범위의 집계나 데이터 가공이 필요하면 해당 Job 또는 **데이터 준비**를 별도로 실행한다.

미리보기와 부분 데이터 분석은 전체 Dataset의 분포를 보장하지 않는다. 파일 등록 성공은 모든 행의 품질 검증 완료를 뜻하지 않는다.

<a name="wiki-apply"></a>

## 준비된 모델 활용

1. **모델 탐색**에서 제공 모델을 고르거나 분석 주제 트리에서 해당 목적의 모델을 찾는다. 모델 상세에서 설명·입력 조건·공개 평가를 확인할 수 있다.
2. **Playground**에서 완료한 분석의 관측값, 등록 데이터 조건 조회 결과, 이전 실험 또는 직접 입력을 선택한다. 학습 기준값은 별도로 고를 수 있는 합성 입력이다. 결과가 있는 관측은 원래 점수가 표시되며, 선택만으로 실행하지 않는다.
3. Dataset 전체를 계산하려면 **분석 및 결과**에서 데이터와 모델을 선택한다. 점수 분포·관측값·설명·판정 기준·평가를 결과 문맥에서 확인하고, 기존 결과의 관측값을 Playground로 가져와 다시 실험할 수 있다. 원본 관측 조회가 필요하면 데이터 준비에서 관측 ID가 있는 Dataset을 만들거나 이미 발급된 ID 컬럼을 분석 설정에서 선택한다.

이상 탐지 모델에서 점수는 같은 판본의 관측값을 비교해 검토 순서를 정하는 값이다. 정답 레이블은 모델을 체험하거나 점수 분포를 탐색하기 위한 조건이 아니다.

<a name="wiki-shutdown"></a>

## 종료와 문제 해결

```bash
make logs      # API·Worker·Web 로그 확인
make doctor    # 현재 준비 상태 확인
make restart   # 애플리케이션 컨테이너 재시작
make down      # 컨테이너 종료, 데이터 볼륨 보존
```

**`docker compose down --volumes`는 데이터를 삭제하므로 일반적인 종료 절차에 사용하지 않는다.** 실행 중 Job 상태가 불확실하거나 접수 후 화면 갱신만 실패했다면 중복 제출 전에 기존 Job·Attempt 상태를 확인한다. 오류 코드·요청 ID에 따른 확인과 복구는 [장애 대응 절차](diagnostics.md#wiki-runbooks)를 따른다.

이 Compose 구성은 로컬 개발 환경이다. 외부 공개용 TLS·OIDC, 비신뢰 코드 샌드박스, 강한 물리적 자원 격리는 제공하지 않는다. 자원·격리는 [Runtimes](runtimes.md), 저장소 권한과 Snapshot 보존은 [Contracts](contracts.md#iceberg-테이블-쓰기-권한)를 따른다.

호스트에서 검증을 실행하려면 Python 3.12·uv·Node.js 24를 준비하고 `make validate`와 `npm --prefix web test`를 사용한다. 범위는 [Testing & CI](testing.md)를 따른다.

<a name="wiki-supply"></a>

## 모델 공급 (개발·배포)

모델 개발·학습 설정·실험은 프로젝트 코드와 MLflow 등 개발 환경에서 수행하고, 준비된 모델은 배포 과정에서 SOS에 공급한다. 공급에는 `kind: service` Actor에만 부여할 수 있는 `automation` 역할의 토큰을 사용한다. 이 역할은 학습(`model.train`)·모델 연결·관리와 제공(`model.manage`)·Feature 정의 변경(`feature.manage`) 권한을 가진다.

모델 연결은 다음 두 경로 중 하나를 선택한다. Dagster에서 이미 연결한 MLflow 버전을 공급 스크립트로 다시 연결하면 별도의 연결 Job과 SOS Model Revision이 만들어질 수 있다.

| 연결 경로 | Dagster 설정 | 후속 작업 |
| --- | --- | --- |
| Dagster 자동 연결 | `connect_to_sos: true` (기본값) | 결과의 SOS 판본을 그대로 제공·배포 |
| 공급 스크립트 연결 | `connect_to_sos: false` | MLflow 이름·고정 버전을 CLI에 전달 |

<a name="dagster에서-sos-연결까지-실행"></a>

### Dagster를 통한 SOS 자동 연결

Dagster의 `anomaly_production` Job이 Run 설정에 명시한 `features`(생략 시 `topic`의 기본 예시)로 학습 데이터를 시간순 Train·Calibration·Test로 나누어 학습·평가하고, 모델 패키지(`sos_model.json`·`estimator.skops`)를 MLflow 모델 버전으로 등록한 뒤 SOS에 연결을 요청한다. 학습 파일은 `dagster/inputs`(또는 `SOS_PIPELINE_INPUT_DIR`)에 두고 Run 설정의 `data_path`에 `/data/inputs/<파일>`로 지정한다. 파일에는 UTC 시각 `ts`(문자열이면 오프셋 포함)와 선택한 입력 Feature가 필요하다. `registered_model`을 생략하면 `<주제>-if`(예: `activity-anomaly-if`)로 등록한다. SOS 연결에는 공급 계정 토큰의 해시를 `SOS_AUTH_TOKEN_HASHES`에 `kind: service`, `roles: [automation]`으로 등록하고, 원문은 `SOS_SUPPLY_TOKEN`으로 실행 환경에 주입한 뒤 Compose를 기동한다. 공급 토큰은 Dagster Code Location에만 전달되며 API·Web 컨테이너에는 전달되지 않는다.

```yaml
ops:
  train_and_evaluate:
    config:
      topic: activity_anomaly
      data_path: /data/inputs/activity.parquet
      registered_model: activity-anomaly-if
      connect_to_sos: true
```

입력 크기와 관계없이 같은 경로로 실행한다. 입력 파일은 Run 시작 때 Run 임시 디렉터리(`SOS_PIPELINE_STAGE_DIR`, Compose는 Dagster 볼륨)에 복사·해시해 고정하고 그 사본만 배치로 읽는다. 모델 패키지의 `data_sha256`은 Run이 실제로 읽은 이 사본의 해시다. 시간 경계·임계값은 외부 정렬로, Calibration·Test 평가는 배치 점수 파일로 계산한다. 외부 정렬의 메모리·디스크 예산은 Run 설정 `memory_mib`·`stage_mib`로 조정한다. 모델 적합은 학습 구간 행렬을 메모리에 올리는 알고리즘의 실행 조건이다.

성공한 `connect_to_sos` 단계의 `sos_model_revision` Materialization에서 `model_revision_id`를 확인한다. SOS의 `/models/<model_revision_id>`를 열어 모델 상세에서 제공 설명·모델 제공·선택적 온라인 배포를 진행한다. 이 판본을 제공·배포하려고 `--mlflow-model`로 다시 연결하지 않는다. 연결 성공은 사용자 제공이나 온라인 배포 완료를 의미하지 않는다.

### 기존 모델 패키지 공급

이미 생산한 `sos_model.json`과 `estimator.skops` 두 파일을 `dagster/inputs/<모델 디렉터리>`에 두면 `prepared_model_supply` Job으로 재학습 없이 MLflow 모델 버전을 등록하고 SOS에 연결할 수 있다. 이미 MLflow에 등록한 버전은 다시 등록하지 않고 기존 공급 스크립트로 연결한다. 이미 SOS에 연결한 판본은 모델 상세에서 제공한다.

```yaml
ops:
  read_prepared_model_package:
    config:
      topic: activity_anomaly
      package_dir: /data/inputs/clue-pca
      registered_model: clue-lds-activity-pca
      registry_key: clue-lds-account-day-pca
      connect_to_sos: true
```

이 경로는 패키지의 원본 학습·평가 기록과 아티팩트를 바꾸지 않는다. 등록 자체는 학습이나 평가를 수행하지 않는다. `connect_to_sos: false`이면 등록한 고정 모델 버전을 공급 스크립트에서 연결한다.

### 피싱 URL 분류 모델 생산

PhreshPhish의 고정 판본에서 URL·라벨·수집 날짜·원본 ID만 읽는다. HTML은 다운로드하지 않고 URL에 직접 접속하지 않는다. 자료는 CC BY 4.0이며 공급자의 이용 목적은 피싱 방어 연구다.

```bash
uv run --locked python scripts/prepare_phreshphish.py --output dagster/inputs/phishing
```

URL 문자열 원본 투영을 학습·테스트 파일로 보존하고, 동일한 전처리 및 학습 중복 제외를 적용한 `phreshphish-analysis.parquet`을 별도로 만든다. 이 분석 파일은 SOS Dataset으로 등록해 `url`을 모델 입력, `label`(0/1)을 선택 평가 레이블, `sos_observation_id`를 원본 관측 연결, `date`를 관측 날짜로 선택할 수 있다. `date`는 수집일이며 시간대가 있는 관측 시각이 아니다. 준비 파일의 `hostname`은 URL 호스트 이름으로 관측 그룹을 구성할 수 있다. `hostname_seen_in_prior_data`는 이전 수집 데이터에서 해당 호스트를 관측했는지이며 모델 입력이 아니다. manifest의 컬럼 의미를 Dataset 등록 시 전달한다.

Dagster의 `url_classification_production`은 학습 부분을 날짜로 분할한 뒤 두 CPU 모델을 비교하고 기준 설정 구간의 탐지 성능으로 하나를 선정한다. 테스트는 선정 기준에 사용하지 않는다.

```yaml
ops:
  train_url_classifier:
    config:
      train_path: /data/inputs/phishing/phreshphish-train.parquet
      test_path: /data/inputs/phishing/phreshphish-test.parquet
      calibration_start: "2025-08-01"
      connect_to_sos: true
```

외부 연결 시 실제 생산 알고리즘(`logistic_regression` 또는 `hist_gradient_boosting`)을 `--algorithm`으로 지정한다. URL 모델은 문자열만 분석하며 사이트 접속이나 외부 조회를 하지 않는다. 학습과 추론 모두 쿼리·fragment를 제외한다.


### 전력수요 예측 모델 생산

한국전력거래소의 [시간별 전국 전력수요량](https://www.data.go.kr/data/15065266/fileData.do)과 한국전력공사의 [지역본부별 시간별 전력사용량](https://www.data.go.kr/data/15151157/fileData.do)(모두 이용허락범위 제한 없음)에 [Open-Meteo](https://open-meteo.com/)의 여섯 도시 시간별 날씨(CC BY 4.0, 무료 API는 비상업 용도)와 공휴일을 붙인다. 전력수요 파일은 고정한 SHA-256으로 확인한다.

```bash
uv run --locked --group dagster python scripts/prepare_power_demand.py --output dagster/inputs/power-demand
```

2020~2024년의 학습 파일과 2025년의 분석 파일, 2022~2024년의 지역별 사용량 파일, 컬럼 의미를 담은 `manifest.json`이 생성된다. 시각은 한국 표준시이며 비교용 +00:00 시간 축으로 표기한다. Dagster의 `power_demand_production`은 `evaluation_start` 이전 기록으로 학습하고 이후 기록으로 예측 오차를 계산한다. `refit: true`는 오차를 계산한 뒤 이후 기록까지 넣어 다시 학습하는 설정이며, 앞으로의 날짜를 예측하는 모델에 사용한다.

지역별 사용량은 지역본부가 계량한 값만 합한 것이라 전국 수요보다 적고 그 차이도 해마다 다르다. 모델은 지역별 비중만 학습해 전국 예측을 나누므로 지역의 합은 전국 예측과 같다. 지역본부의 관할이 시·도 경계를 넘는 곳은 묶어 10개 지역으로 구분한다. 학습 기록의 `region_shares`는 마지막 해를 빼고 학습해 그해의 비중과 비교한 오차이며, 2024년에 비중이 크게 바뀐 광주·전남과 충북의 오차가 다른 지역보다 크다.

```yaml
ops:
  train_power_demand:
    config:
      data_paths:
        - /data/inputs/power-demand/power-demand-train.parquet
        - /data/inputs/power-demand/power-demand-analysis.parquet
      regions_path: /data/inputs/power-demand/power-demand-regions.parquet
      evaluation_start: "2025-01-01"
      connect_to_sos: true
```

외부 연결 시 알고리즘은 `ridge_gradient_boosting`이다. 연결·제공한 모델로 분석 파일을 분석할 때 `demand`를 실제값, `ts`를 관측 시각, `sos_observation_id`를 원본 관측 연결로 선택하면 Playground에서 날짜별 24시간 예측을 볼 수 있다. 지난 날씨 기록을 입력한 오차이므로 일기예보를 입력하면 예보 오차가 더해진다.

`power_demand_outlook`은 오늘부터 7일 뒤까지의 일기예보로 모델 입력을 만들고 한국전력거래소의 지난 7일 실제 수요를 이어, `SOS_SUPPLY_TOKEN`의 자동화 계정이 `power_demand` 주제에 제공 중인 모델의 전망을 교체한다. 세 시간마다 실행하는 Schedule `power_demand_outlook_schedule`은 꺼진 상태로 등록되므로, 모델을 제공한 설치의 Dagster 화면에서 켠다. 예보를 받지 못하면 이전 전망에서 아직 지나지 않은 날짜가 남고, 실제 수요만 받지 못하면 전망만 등록한다.

지난 기록과 전망을 함께 표시하려면 평가 연도를 학습하지 않은 버전으로 분석 파일을 분석한 뒤, `refit` 버전을 제공하면서 그 분석을 공개 기록으로 지정한다(`PUT /api/ml/models/{id}/offering/records`).

<a name="네트워크-흐름-이상-탐지-공개-데이터로-학습기준-평가"></a>

### 네트워크 흐름 이상 탐지 모델의 공개 데이터 학습 및 기준 평가

네트워크 흐름 주제(`network_flow_anomaly`)는 [CIC-IDS2017 정정판(CNS2022)](https://intrusion-detection.distrinet-research.be/CNS2022/Dataset_Download.html)을 학습과 기준 평가에 쓸 수 있다. 원본은 연구 목적으로 공개되며 논문 인용을 요구하고 재배포 조건이 명시되지 않았으므로, 저장소·이미지에 넣지 않고 원본에서 받은 zip을 변환한다.

무차별 대입·스캔·서비스 거부는 흐름 하나만 보면 평범하고 같은 시간에 쌓인 양에서 드러나므로, 기본 생산 예시는 내부 호스트 하나의 1분 동안 들어온 연결과 나간 연결을 센 집계를 사용한다.

```bash
# CICIDS2017_improved.zip(약 328MB)을 받은 뒤, 고정한 SHA-256을 확인하고 변환한다.
uv run --locked python scripts/prepare_public_dataset.py --source-id cic-ids2017-host-minutes \
  --source <CICIDS2017_improved.zip> --output dagster/inputs/network-host-minutes
```

SOS 화면에서는 같은 준비를 **데이터 → 데이터 추가·연결 → 공개 데이터 가져오기**로 실행한다(Worker가 원본을 받아 확인한다). 스크립트는 Dagster 입력처럼 SOS 밖에서 파일이 필요할 때 쓴다.

출력은 정상 트래픽만 있는 월요일의 `cic-ids2017-host-minutes-train-monday.parquet`, 화~금의 `cic-ids2017-host-minutes-evaluation-week.parquet`, 출처·인용·행 수·제외 수와 생산 설정을 담은 `manifest.json`이다. 두 파일은 1분 시작 시각 `ts`(UTC)·호스트 `host`·입력 Feature·관측 UUID를 가지며, 화~금 파일에는 `label`과 `attack`이 더 있다. 연결이 하나도 없는 분은 행이 없고, 한 방향의 연결만 없으면 그 방향의 값은 0이다. 효과 없이 끝난 공격 시도(`Attempted`)만 있는 분은 정상·공격 어느 쪽으로도 단정할 수 없어 제외한다.

Dagster의 `anomaly_production`에는 manifest의 `production_example`에서 `data_file`을 제외한 값과 `data_path: /data/inputs/network-host-minutes/cic-ids2017-host-minutes-train-monday.parquet`를 지정한다. `log_scale`은 연결 수·바이트처럼 규모가 크게 다른 입력에 로그 변환을 적용해 학습하는 설정이며, 데이터와 학습 분포는 원래 단위를 유지한다. 월요일 안에서 시간순으로 나눈 Test 구간의 판정 비율은 정상 트래픽에서 경보가 나는 비율이다. 공격 포착은 화~금 데이터를 등록하고 분석에서 정답 레이블 `label`·관측 시각 `ts`·관측 그룹 `host`를 지정해 점수를 계산한 뒤 확인한다. 공개 데이터 가져오기로 등록한 데이터의 분석은 Playground의 [1분 기록 비교](experience.md#wiki-single-input)에도 사용된다.

연결 하나하나의 통계 76개를 입력으로 쓰는 준비도 `--source-id cic-ids2017-cns2022`로 제공한다. 지속 시간이 0인 흐름의 무한 비율은 결측으로 두며 학습 중앙값으로 대체된다. 준비한 데이터는 원본의 연결 문맥과 신규 관측 UUID를 보존하며, UUID는 해당 Dataset 판본에서만 안정적이다.

다른 생산 Pipeline도 `ml_model_package.package_numeric_anomaly_model`로 같은 패키지를 만들어 MLflow 버전의 아티팩트 위치에 두면 연결할 수 있다. 입력 특성의 의미와 단위(`feature_metadata`), 학습 통계 및 학습 기록은 선택 사항이다. 생산 환경의 Python minor·numpy·scikit-learn 버전은 SOS와 같아야 한다.

### 설비 이상 탐지 모델 생산

[MetroPT-3](https://doi.org/10.24432/C5VW3R)는 실제 열차 공기압축기의 연속 센서 관측과 디지털 상태값을 제공한다(CC BY 4.0). 구간별 행 레이블을 가정하지 않는다. 원본 시각에는 시간대가 없으므로 준비 파일은 원문과 비교용 +00:00 시간 축을 함께 보존한다. 이는 원본 시계의 순서를 보존하기 위한 표기 관례이며 실제 UTC 수집 시각이 확인된 것은 아니다.

```bash
uv run --locked python scripts/prepare_public_dataset.py --source-id metropt3 \
  --source <metropt-3-dataset.zip> --output dagster/inputs/equipment
```

전체 관측 파일(`metropt3-observations.parquet`)과 첫 두 달 이후 파일(`metropt3-later-observations.parquet`), 센서 의미·시간 경계를 담은 `manifest.json`이 생성된다. SOS 데이터 탐색의 가져오기에서도 같은 준비 규칙을 사용한다.

Dagster의 기존 `anomaly_production`에서 `topic: equipment_anomaly`, `data_path: /data/inputs/equipment/metropt3-observations.parquet`를 지정한다. 생성된 manifest의 `production_example`에 있는 `features`, `feature_metadata`, `train_end`, `calibration_end`를 Run 설정에 함께 넣는다. `data_file`은 해당 예시의 준비 파일명이며 Run에서는 실제 마운트 경로 `data_path`를 지정한다. 명시적 경계 두 개를 지정하면 행 비율 대신 해당 시간 경계로 학습·기준 설정·후속 분석 구간을 나눈다. 연결·제공한 모델로 후속 센서 관측을 분석할 때 관측 시각과 관측 ID를 선택하며 정답 레이블은 필요하지 않다. 실제 운전 상태를 구분하려면 관측 그룹으로 `COMP`를 선택할 수 있다.

### 활동 이상 탐지 모델 생산

[CLUE-LDS v1](https://zenodo.org/records/7119953)은 실제 클라우드 사용자 활동 기록이다(CC BY 4.0). 제공처에서 `clue.zip`을 확보한 뒤 다음 명령으로 활성 계정별 UTC 활동일을 집계한다. 원본은 저장소에 포함하지 않는다. 공개 원본 MD5와 실제 입력 SHA-256을 확인·기록하며, 압축 해제 없이 준비한다.

```bash
uv run --locked python scripts/prepare_clue_lds.py --source /path/to/clue.zip --output dagster/inputs/clue
```

학습·기준 설정·후속 기간의 기본 경계는 CLI 도움말에서 확인할 수 있다. 원본에서 확인한 활동 유형만 학습 입력으로 구성하고, 계정 식별자 및 활동일은 관측 문맥으로 보존한다. `clue-lds-activity-days.parquet`, `clue-lds-analysis-days.parquet`, `manifest.json`, `dagster-run.json`이 만들어진다. Run 설정을 기존 `anomaly_production`에서 사용하되 `data_path`를 실제 마운트 위치(`/data/inputs/clue/clue-lds-activity-days.parquet`)로 지정한다.

후속 분석 Dataset은 manifest의 `column_metadata`를 파일 등록 API의 같은 이름 JSON 필드로 전달해 컬럼 의미를 함께 기록한다. 분석 입력은 manifest의 `scoring_example`을 참고한다. 관측 ID `sos_observation_id`, 날짜 `activity_date`, 그룹 `uid`를 선택하며 레이블은 없다. 모델 점수는 전체 활성 계정-일의 학습 분포에서의 이례성을 나타낸다.

### 동일 데이터의 PCA 재구성 오차 모델 비교

`anomaly_production`의 기존 시간 경계와 특성 설정을 유지하고 `algorithm: pca_reconstruction`, `pca_variance_fraction: 0.9`로 선택할 수 있다. 학습 구간에서만 결측 중앙값, StandardScaler 및 PCA를 적합한다. 이상 점수는 표준화된 입력과 재구성의 평균제곱오차다. 모든 특성을 유지하는 분산 비율은 재구성 이상 탐지에 적절하지 않아 더 낮은 비율을 선택하도록 안내한다. 기본 알고리즘은 Isolation Forest이며 PCA는 외부 생산 및 연결 경로로 제공한다.

같은 원본 후속 관측 Parquet을 **한 번 등록한 Dataset 판본**에 두 모델을 적용한다. 관측 ID를 보존하고 같은 날짜·그룹·분석 조건을 선택한다. 이전 데이터를 다시 준비하면 UUID가 새로 발급되므로 이전 결과와 비교할 때 기존 준비 파일을 재사용한다. 서로 다른 점수 척도를 직접 빼지 않고 같은 상위 검토 건수에서 공통·상이 관측을 비교한다.

### 공급 스크립트

MLflow 버전을 CLI로 연결할 예정이면 위 Dagster Run 설정을 `connect_to_sos: false`로 바꾸어 MLflow 등록까지만 실행한다. 공급 스크립트는 다른 경로에서 이미 연결한 판본을 찾아 재사용하지 않는다. `--state-file` 재사용은 같은 CLI 제출의 재개만 보장한다.

```bash
# 아직 SOS에 연결하지 않은 MLflow 고정 버전을 연결·제공
SOS_SUPPLY_TOKEN=<automation 토큰> .venv/bin/python scripts/supply_model.py \
  --state-file .sos/supply/activity-v3.json \
  --mlflow-model activity-anomaly-if --mlflow-version 3 --topic activity_anomaly --title "활동 이상 탐지 모델" --description-file <제공 설명.txt> \
  [--endpoint activity-anomaly]

# Dataset으로 SOS에서 학습
SOS_SUPPLY_TOKEN=<automation 토큰> .venv/bin/python scripts/supply_model.py \
  --state-file .sos/supply/activity.json \
  --topic activity_anomaly --dataset-file <학습 데이터.parquet> --title "활동 이상 탐지 모델" --description-file <제공 설명.txt> [--sample-rows 200000] \
  [--endpoint activity-anomaly]
```

스크립트는 MLflow 고정 버전을 다시 학습하지 않고 연결하거나, 학습 데이터를 등록해 `--feature`(반복 지정) 또는 `--topic`의 기본 예시 특성으로 SOS Worker 학습을 실행한다. 학습과 연결에서 `--topic`은 분석 목적을 지정하며, 실제 입력 계약을 제한하지 않는다. 기본 생산 입력이 없으면 `--feature`를 지정한다. 입력 의미·원본 단위를 제공하려면 `--feature-metadata`에 입력 키별 `label`·`unit`·`description` JSON 파일을 지정한다. 이후 게시된 판본을 이름(`--title`)과 설명으로 제공한다. 이름을 생략하면 기존 제공 이름을 유지한다. `--state-file`은 하나의 공급 실행을 식별하며, 같은 파일로 재실행하면 기존 등록·학습에서 이어 간다. 새로운 입력·학습에는 새 상태 파일을 쓴다. 파일 등록 응답이 유실되면 자동 재업로드하지 않으므로, `GET /api/datasets`에서 등록 상태를 확인하고 같은 `--state-file`과 확인한 `--dataset-id`로 재개한다.

학습 원본은 접근 권한이 통제된 연구 환경에서 관리하며 공개 저장소나 기본 다운로드 데이터에 포함하지 않는다. 모델 공급 전에는 Feature별 결측의 의미와 사용할 입력, 정상 기준·학습 기간, 레이블 정의와 평가 조건을 연구에서 정한다. 필수 Feature가 모두 존재하거나 중앙값 대체가 가능하다는 사실은 연구적 유효성이나 탐지 성능을 입증하지 않는다.

Dataset 학습 경로는 선택한 Dataset 전체(또는 명시적 표본)와 Train 중앙값 결측 대체로 새 모델을 학습하며 별도 Calibration/Test 평가를 실행하지 않는다. 시간 분할·평가가 필요하면 생산 Pipeline으로 학습·평가한 버전을 연결한다.

제공 설명에는 모델의 목적·적용할 데이터·결과 해석 시 주의할 한계를 적는다. 분석 목적은 모델 상세의 모델 정보에서 변경할 수 있다(`PUT /api/ml/models/{id}/topic`). 제공·재제공은 `PUT`, 중단은 `DELETE /api/ml/models/{id}/offering`이며 중단은 새 적용만 막고 이미 만든 결과는 유지한다. 웹에서는 관리자 또는 모델을 소유한 자동화 계정이 **모델 상세**에서 제공·설명 수정·중단을 실행한다. 학습 데이터를 조용히 줄이지 않으므로 큰 데이터는 `--sample-rows`로 행 수를 명시한다.

제공한 판본의 기준 평가는 **모델 상세 → 공개 평가 근거 → 공개할 평가 고르기**(또는 `PUT /api/ml/models/{id}/offering/evaluations`)에서 공개한다. 평가마다 기준 데이터 설명(예: 공개 데이터 이름·기간·레이블 정의)을 적으며, 사용자에게는 집계 요약만 보인다. 정상 기준 임계값과 검토량을 늘린 판정 정책처럼 서로 다른 기준을 함께 공개하면 사용자가 검토량과 포착의 관계를 판단할 수 있다.

Playground에서 모델 이용자에게 보일 실제 기록은 **모델 상세 → 연동 및 관리 → Playground 공개 기록 설정**(또는 `PUT /api/ml/models/{id}/offering/records`)에서 고른다. 공개 기록을 정하지 않은 모델의 Playground에는 소유자에게도 기록 비교가 나오지 않는다. 분석마다 출처와 기간을 적으며, 이용자는 그 분석의 관측값과 결과를 읽을 수 있고 원본 Dataset은 열 수 없다.

`--endpoint`를 지정하면 공급한 판본을 그 이름의 온라인 서빙 Endpoint에 배포한다. 대상은 공급 계정이 소유한 같은 이름의 Endpoint이며, 처음 선택하거나 만든 Endpoint ID를 상태 파일에 고정한다. 관리자 토큰으로 실행해도 다른 계정의 Endpoint는 바꾸지 않는다. 이 계정의 Endpoint가 있으면 새 판본으로 전환을 요청하며, 서빙 Runtime이 새 판본의 준비를 확인할 때까지 기존 판본이 요청을 처리한다. 스크립트는 새 판본이 활성 판본이 되면 끝나고, 배포에 실패하면 사유를 출력하고 실패한다. 이후 상태 확인·되돌리기·중단은 웹의 **운영 → 온라인 서빙** 또는 `/api/serving/endpoints` API로 한다. 추론 요청은 다음과 같다.

```bash
curl -X POST "$SOS_API/api/serving/endpoints/<Endpoint ID>/predict" -H "Authorization: Bearer $SOS_TOKEN" \
  -H "Content-Type: application/json" -d '{"inputs": [{"<Feature 이름>": <값>, ...}]}'
```

Endpoint를 삭제하려면 먼저 중단한다. Endpoint가 활성·전환 대상·직전 판본으로 참조하는 모델은 삭제할 수 없으므로, 모델을 삭제하기 전에 다른 판본으로 전환하거나 Endpoint를 중단·삭제한다.

제공 중인 모델은 먼저 제공을 중단해야 삭제할 수 있다. 모델을 소유한 자동화 계정이 `GET /api/ml/models/{id}/deletion-impact`로 영향을 확인한 뒤 `DELETE /api/ml/models/{id}`로 삭제한다. MLflow Version과 S3 모델 파일은 제거되고 과거 Job·Scoring·평가 근거는 보존된다.

<a name="wiki-features"></a>

## Feature 등록 (개발·배포)

Feast Feature Service의 등록·시점 조회·폐기는 `automation` 계정이 SOS API로 실행하며 웹 화면은 제공하지 않는다. 등록(`POST /api/features/services/jobs`)과 조회(`POST /api/features/retrieval/jobs`)는 별개 Job이고, 조회 결과 Dataset을 모델 학습 입력으로 사용한다. 폐기는 `POST /api/features/services/{registration_job_id}/retirement/jobs`로 요청한다. 요청 필드는 API Reference, 의미는 [Contracts](contracts.md#등록-feature)를 따른다.

<a name="wiki-tools"></a>

## 로컬 운영 도구

아래 도구는 SOS Actor 권한을 적용하지 않는 로컬 운영자 도구이므로 **localhost 외부로 공개하거나 일반 사용자에게 전달하지 않는다.**

- **온라인 서빙 (SOS 웹):** 모델 관리 권한 계정의 **작업·운영 → 온라인 서빙**에서 Endpoint별 활성·전환 대상·직전 판본과 실제 실행 상태·배포 실패 사유를 확인하고 되돌리기·전환 취소·중단·재개·삭제를 실행한다. 같은 PC에서 접속한 운영 계정에는 판본마다 Ray Dashboard의 해당 애플리케이션 화면으로 가는 **복제본·로그** 링크가 보인다.
- **Ray Dashboard** (`http://localhost:9609`): 온라인 서빙 복제본 상태, 배포 실패 메시지 전체, 복제본 로그와 자원 사용량을 확인한다. 애플리케이션 이름은 `<Endpoint ID>--<모델 판본 ID>`다. 보는 용도로 쓰며, 배포·전환은 SOS로 요청한다. Ray에 직접 적용한 Serve Config는 컨트롤러가 다음 조정에서 SOS 의도로 되돌린다.
- **Dagster** (`http://localhost:9607`): 모델 생산 Job `anomaly_production`을 실행하고 Run·단계·이벤트를 확인한다. Run마다 새 MLflow Run·모델 버전을 만든다.
- **MLflow** (`http://localhost:9606`): 생산 Pipeline의 Run은 주제별 Experiment `<주제>-production`(예: `activity-anomaly-production`)에 남는다. SOS 모델 그룹(`sos-if-*`) 버전의 `sos.job_id`·`sos.sha256` 태그는 SOS의 무결성 대조 값이므로 수정하거나 삭제하지 않는다. 연결한 버전은 `sos.source_model`·`sos.source_version`으로 원본을 가리킨다. 외부 서버는 `SOS_MLFLOW_TRACKING_URI`·`SOS_MLFLOW_TOKEN`으로 연결한다.
- **Feast UI** (`http://localhost:9608`): `sos_features` SQL Registry를 읽기 전용 DB 계정으로 탐색한다. 등록된 Feature가 없으면 빈 Catalog가 정상이다.

SOS에서 모델을 쓸 수 있는지는 SOS 연결·학습 Job의 성공과 판본 상태로 판단한다. Dagster Run 성공이나 MLflow Run `Finished`만으로 판단하지 않으며, SOS 판본의 MLflow 등록은 사용 조건이 아닌 기록이다. 복구는 [Diagnostics](diagnostics.md)를 따른다.

API Reference의 Scalar JavaScript는 Docker 이미지에 포함된다. 호스트에서 Python API를 직접 실행하면 Node.js 24로 `bash scripts/build_scalar_assets.sh`를 먼저 실행한다.
