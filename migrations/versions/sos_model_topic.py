"""모델의 분석 목적을 입력 계약과 분리한다.

Revision ID: sos_model_topic
Revises: sos_offering_title
"""

import json

import sqlalchemy as sa
from alembic import op

revision = "sos_model_topic"
down_revision = "sos_offering_title"
branch_labels = None
depends_on = None

# 이전 릴리스의 정확한 특성 집합을 이관에만 사용한다.
# 현재 주제 카탈로그를 import하지 않아 미래 변경의 영향을 받지 않는다.
_LEGACY = {
    "activity_anomaly": [
        "io_bytes_per_sec",
        "net_bytes_per_sec",
        "cnt_file_create",
        "cnt_file_del",
        "cnt_file_write",
        "cnt_file_rename",
        "cnt_proc_exec",
        "cnt_net_tcp",
        "cnt_net_udp",
        "cnt_large_write",
        "cnt_rename_ext_change",
        "cnt_proc_completed_in_batch",
        "max_write_size",
        "ratio_offhour_activity",
        "delta_file_vol",
        "velocity_net_conn",
        "velocity_proc_exec",
        "delta_avg_filename_entropy",
        "avg_write_chunk_size",
        "cv_write_chunk_size",
        "uniq_browser_pages",
        "uniq_file_touched",
        "uniq_new_ext_on_rename",
        "uniq_proc_image",
        "uniq_dest_port",
        "uniq_dest_ip",
        "ratio_private_ip",
        "uniq_file_ext",
        "uniq_dir_touched",
        "avg_filename_entropy",
        "max_cmd_len",
        "max_url_len",
        "avg_file_path_depth",
        "avg_net_payload_out",
        "ratio_no_ui",
        "ratio_hidden_file_ops",
        "read_write_bytes_ratio",
        "ratio_rename_burst",
        "ratio_large_write",
        "ratio_ext_change_on_rename",
        "ratio_proc_churn",
        "ratio_top1_dest_bytes_out",
        "ratio_outbound_traffic",
        "avg_ops_per_file"
    ],
    "network_flow_anomaly": [
        "Flow Duration",
        "Total Fwd Packet",
        "Total Bwd packets",
        "Total Length of Fwd Packet",
        "Total Length of Bwd Packet",
        "Fwd Packet Length Max",
        "Fwd Packet Length Min",
        "Fwd Packet Length Mean",
        "Fwd Packet Length Std",
        "Bwd Packet Length Max",
        "Bwd Packet Length Min",
        "Bwd Packet Length Mean",
        "Bwd Packet Length Std",
        "Flow Bytes/s",
        "Flow Packets/s",
        "Flow IAT Mean",
        "Flow IAT Std",
        "Flow IAT Max",
        "Flow IAT Min",
        "Fwd IAT Total",
        "Fwd IAT Mean",
        "Fwd IAT Std",
        "Fwd IAT Max",
        "Fwd IAT Min",
        "Bwd IAT Total",
        "Bwd IAT Mean",
        "Bwd IAT Std",
        "Bwd IAT Max",
        "Bwd IAT Min",
        "Fwd PSH Flags",
        "Bwd PSH Flags",
        "Fwd RST Flags",
        "Bwd RST Flags",
        "Fwd Header Length",
        "Bwd Header Length",
        "Fwd Packets/s",
        "Bwd Packets/s",
        "Packet Length Min",
        "Packet Length Max",
        "Packet Length Mean",
        "Packet Length Std",
        "Packet Length Variance",
        "FIN Flag Count",
        "SYN Flag Count",
        "RST Flag Count",
        "PSH Flag Count",
        "ACK Flag Count",
        "CWR Flag Count",
        "ECE Flag Count",
        "Down/Up Ratio",
        "Average Packet Size",
        "Fwd Segment Size Avg",
        "Bwd Segment Size Avg",
        "Fwd Bytes/Bulk Avg",
        "Fwd Packet/Bulk Avg",
        "Fwd Bulk Rate Avg",
        "Bwd Bytes/Bulk Avg",
        "Bwd Packet/Bulk Avg",
        "Bwd Bulk Rate Avg",
        "Subflow Fwd Packets",
        "Subflow Fwd Bytes",
        "Subflow Bwd Packets",
        "Subflow Bwd Bytes",
        "FWD Init Win Bytes",
        "Bwd Init Win Bytes",
        "Fwd Act Data Pkts",
        "Fwd Seg Size Min",
        "Active Mean",
        "Active Std",
        "Active Max",
        "Active Min",
        "Idle Mean",
        "Idle Std",
        "Idle Max",
        "Idle Min",
        "Total TCP Flow Time"
    ]
}


def upgrade() -> None:
    op.add_column("model_revisions", sa.Column("topic_id", sa.String(length=64), nullable=True))
    # 과거 UI에서 이름 집합·출력 종류가 정확히 맞던 판본만 같은 분류로 이관한다.
    # JSONB 집합 비교는 순서를 무시하고, 길이 비교는 중복 특성을 배제한다.
    for topic_id, features in _LEGACY.items():
        data = json.dumps(features, ensure_ascii=False).replace("'", "''")
        op.execute(
            "UPDATE model_revisions "
            f"SET topic_id = '{topic_id}' "
            "WHERE (runtime::jsonb #>> '{output,output_type}') = 'anomaly_score_v1' "
            f"AND jsonb_array_length(features::jsonb) = {len(features)} "
            f"AND features::jsonb @> '{data}'::jsonb "
            f"AND features::jsonb <@ '{data}'::jsonb"
        )


def downgrade() -> None:
    op.drop_column("model_revisions", "topic_id")
