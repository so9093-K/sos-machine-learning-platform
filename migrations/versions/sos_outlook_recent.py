"""전망에 잇는 최근 실제값.

Revision ID: sos_outlook_recent
Revises: sos_offering_records
"""

import sqlalchemy as sa
from alembic import op

revision = "sos_outlook_recent"
down_revision = "sos_offering_records"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("model_offering_outlooks", sa.Column("recent", sa.Text(), nullable=False, server_default="[]"))


def downgrade() -> None:
    op.drop_column("model_offering_outlooks", "recent")
