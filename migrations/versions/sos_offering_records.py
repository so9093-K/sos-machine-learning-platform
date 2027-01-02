"""제공 모델에 붙이는 공개 분석 기록과 전망 입력.

Revision ID: sos_offering_records
Revises: sos_dataset_column_metadata
"""

import sqlalchemy as sa
from alembic import op

revision = "sos_offering_records"
down_revision = "sos_dataset_column_metadata"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "model_offering_records",
        sa.Column("model_revision_id", sa.String(length=36), nullable=False),
        sa.Column("scoring_result_id", sa.String(length=36), nullable=False),
        # 제공자가 쓴 기록 설명. 원본 Dataset은 공개하지 않는다.
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("published_by", sa.Text(), nullable=False),
        sa.Column("published_at", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(["model_revision_id"], ["model_revisions.id"]),
        sa.ForeignKeyConstraint(["scoring_result_id"], ["scoring_results.id"]),
        sa.PrimaryKeyConstraint("model_revision_id", "scoring_result_id"),
    )
    op.create_index("ix_model_offering_records_result", "model_offering_records", ["scoring_result_id"])
    # 판본마다 한 건이며 새 전망이 이전 전망을 교체한다.
    op.create_table(
        "model_offering_outlooks",
        sa.Column("model_revision_id", sa.String(length=36), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("inputs", sa.Text(), nullable=False),
        sa.Column("published_by", sa.Text(), nullable=False),
        sa.Column("published_at", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(["model_revision_id"], ["model_revisions.id"]),
        sa.PrimaryKeyConstraint("model_revision_id"),
    )


def downgrade() -> None:
    op.drop_table("model_offering_outlooks")
    op.drop_table("model_offering_records")
