"""기본 Isolation Forest 생산 예시. 실제 학습 설정이나 주제의 소속 조건이 아니다."""

from dataclasses import dataclass

from .cic_host_minutes import HOST_MINUTE_FEATURES
from .metropt3 import METROPT3_ANALOG_FEATURES
from .ml_outputs import ISOLATION_FOREST_OUTPUT


@dataclass(frozen=True)
class ProductionPreset:
    """기본 생산 입력 특성 및 그 생산 경로의 출력 종류."""

    features: tuple[str, ...]
    output_type: str


# 사용자·호스트 단위로 집계한 현재 활동 모델 생산의 기본 입력.
# 특정 공개 원본의 스키마로 간주하지 않는다.
_ACTIVITY_INPUTS = (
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
    "avg_ops_per_file",
)


_DEFAULTS = {
    # 연속 센서와 운전 상태의 관계를 탐색하는 최초 생산 예시. 나머지 상태 신호는 Dataset에 보존한다.
    "equipment_anomaly": ProductionPreset((*METROPT3_ANALOG_FEATURES, "COMP"), ISOLATION_FOREST_OUTPUT.output_type),
    "activity_anomaly": ProductionPreset(_ACTIVITY_INPUTS, ISOLATION_FOREST_OUTPUT.output_type),
    # 공격은 흐름 하나보다 호스트 하나의 1분에 쌓인 연결의 양과 대상에서 드러난다.
    "network_flow_anomaly": ProductionPreset(HOST_MINUTE_FEATURES, ISOLATION_FOREST_OUTPUT.output_type),
}


def default_production(topic_id: str) -> ProductionPreset | None:
    """주제에 제공하는 기본 생산 예시. 없으면 입력 특성을 직접 선택한다."""
    return _DEFAULTS.get(topic_id)
