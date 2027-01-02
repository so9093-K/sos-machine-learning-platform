# SOS Machine Learning Platform

탐구·실험·이해·발전을 지원하는 재사용 가능한 머신러닝 플랫폼입니다.

- **Research Platform:** 데이터 탐색, 모델 연구, 실험 비교 및 재현
- **ML Execution Platform:** 데이터 처리, 학습, 평가, 추론 및 배포
- **ML Service Platform:** 외부 시스템과 AI 에이전트가 API·SDK로 이용하는 ML 기능

[실행과 첫 분석](docs/getting-started.md) · [기술 설계 위키](docs/README.md) · [제품 비전](docs/vision/PLATFORM_IDENTITY.md) · [협업 규칙](AGENTS.md)

![설비 이상 탐지 Playground: 열차 공기압축기의 평소 하루와 공기 누출 기록 비교, 입력 조절, 항목별 예측 설명](docs/references/equipment-anomaly-playground.png)

설비 이상 탐지 Playground. 평소와 공기 누출 기록의 비교, 입력 조절에 따른 점수 변화, 항목별 예측 설명. 데이터: [MetroPT-3](https://doi.org/10.24432/C5VW3R)(CC BY 4.0)

## 시작하기

개발 실행에는 Docker Compose와 GNU Make가 필요합니다. Python 3.12·uv·Node.js 24·npm은 호스트에서 테스트·타입 검증을 실행할 때 사용합니다. 컨테이너 실행은 Token 인증 설정이 필요합니다.

```bash
make up
make status
make down
make validate
```

`make validate`는 권한·데이터·실행 안전성·점수 계산을 확인하는 서버 테스트를 실행합니다.

웹의 Data Explorer에서는 등록한 파일·연결한 Iceberg Dataset의 개요·데이터 조회·탐색을, 별도 Data Preparation에서는 데이터 변환을 이용할 수 있습니다. 분석과 Job 실행은 사용자가 선택합니다. 모델과 Feature는 개발 환경에서 만들고 배포 과정이 SOS에 공급하며, 웹의 모델 활용에서는 제공된 모델을 자신의 데이터에 적용하고 결과를 이해합니다. 온라인 서빙 Endpoint로 배포한 모델은 API로 관측별 이상 점수나 예측 클래스와 대상 클래스 점수를 바로 받을 수 있습니다. 공급 방법은 [시작하기](docs/getting-started.md#모델-공급-개발배포)를 참고하세요.

`make` 또는 `make help`로 공개 명령을 확인할 수 있습니다. 기본 Web UI는
`http://localhost:9601`, API는 `http://localhost:9602`,
Scalar API 문서는 `http://localhost:9602/docs`입니다.

환경과 외부 서비스 연결, 진단·복구 절차는 [시작하기](docs/getting-started.md)에 있습니다.
