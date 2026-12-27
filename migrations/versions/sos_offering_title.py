"""모델 제공 대상에게 표시할 이름을 명시적으로 지정한다.

Revision ID: sos_offering_title
Revises: sos_offering_evaluations
"""

import sqlalchemy as sa
from alembic import op

revision = "sos_offering_title"
down_revision = "sos_offering_evaluations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 기존 제공의 비공개 그룹 이름을 노출하지 않는다.
    op.add_column("model_offerings", sa.Column("title", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("model_offerings", "title")
