"""Dataset 판본에 기록된 컬럼 의미를 보존한다.

Revision ID: sos_dataset_column_metadata
Revises: sos_model_topic
"""
import json

import sqlalchemy as sa
from alembic import op

revision = "sos_dataset_column_metadata"
down_revision = "sos_model_topic"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("datasets", sa.Column("column_metadata", sa.Text(), nullable=True))
    # 이미 게시된 정정판 v2 직접 가져오기만 이전의 기록된 의미를 옮긴다.
    # 이 스냅샷은 이후 원본 준비 코드의 변경에 영향을 받지 않는다.
    units = {
        'B': (
            'Average Packet Size', 'Bwd Header Length', 'Bwd Init Win Bytes',
            'Bwd Packet Length Max', 'Bwd Packet Length Mean', 'Bwd Packet Length Min',
            'Bwd Packet Length Std', 'Bwd Segment Size Avg', 'FWD Init Win Bytes',
            'Fwd Header Length', 'Fwd Packet Length Max', 'Fwd Packet Length Mean',
            'Fwd Packet Length Min', 'Fwd Packet Length Std', 'Fwd Seg Size Min',
            'Fwd Segment Size Avg', 'Packet Length Max', 'Packet Length Mean', 'Packet Length Min',
            'Packet Length Std', 'Subflow Bwd Bytes', 'Subflow Fwd Bytes',
            'Total Length of Bwd Packet', 'Total Length of Fwd Packet',
        ),
        'B/s': (
            'Flow Bytes/s',
        ),
        'µs': (
            'Active Max', 'Active Mean', 'Active Min', 'Active Std', 'Bwd IAT Max', 'Bwd IAT Mean',
            'Bwd IAT Min', 'Bwd IAT Std', 'Bwd IAT Total', 'Flow Duration', 'Flow IAT Max',
            'Flow IAT Mean', 'Flow IAT Min', 'Flow IAT Std', 'Fwd IAT Max', 'Fwd IAT Mean',
            'Fwd IAT Min', 'Fwd IAT Std', 'Fwd IAT Total', 'Idle Max', 'Idle Mean', 'Idle Min',
            'Idle Std', 'Total TCP Flow Time',
        ),
        '개': (
            'ACK Flag Count', 'Bwd PSH Flags', 'Bwd RST Flags', 'CWR Flag Count', 'ECE Flag Count',
            'FIN Flag Count', 'Fwd Act Data Pkts', 'Fwd PSH Flags', 'Fwd RST Flags',
            'PSH Flag Count', 'RST Flag Count', 'SYN Flag Count', 'Subflow Bwd Packets',
            'Subflow Fwd Packets', 'Total Bwd packets', 'Total Fwd Packet',
        ),
        '개/s': (
            'Bwd Packets/s', 'Flow Packets/s', 'Fwd Packets/s',
        ),
    }
    metadata = json.dumps({name: {"unit": unit} for unit, names in units.items() for name in names},
                          ensure_ascii=False, sort_keys=True)
    op.get_bind().execute(sa.text(
        "UPDATE datasets d SET column_metadata=:metadata FROM jobs j "
        "WHERE d.source_job_id=j.id AND j.kind='public_import' AND j.status='Succeeded' "
        "AND j.result::jsonb->>'dataset_id'=d.id "
        "AND j.result::jsonb->'public_source'->>'id'='cic-ids2017-cns2022' "
        "AND j.result::jsonb->'public_source'->>'recipe_version'='2'"
    ).bindparams(sa.bindparam("metadata", value=metadata, type_=sa.Text())))


def downgrade() -> None:
    op.drop_column("datasets", "column_metadata")
