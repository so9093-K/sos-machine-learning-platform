"""테스트 실행 환경. 제품 Runtime은 이 파일에 의존하지 않는다."""

import os

# 미지정 시 Runtime 기본값은 로컬 Compose의 PostgreSQL이다. 권한 거부 테스트가 실제 감사 기록에
# 행을 남기지 않도록, 셸에 지정된 값이 있어도 연결되지 않는 주소로 바꾼다.
os.environ["SOS_DATABASE_URL"] = "postgresql+psycopg2://isolated:isolated@127.0.0.1:1/isolated"
