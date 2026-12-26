import { useEffect, useMemo, useState } from "react";
import type * as echarts from "echarts";
import { AnalysisEvidence, coversAllRows, dataSelectionLabel } from "./AnalysisEvidence";
import { CHART_COLORS, DataChart } from "./DataChart";
import { formatDtype } from "./display-format";
import { histogram } from "./feature-utils";
import { WorkbenchSelect } from "./WorkbenchSelect";
import type { Preview, Profile } from "./types";

type ProfileSelection = { visualColumn: string; timeColumn: string };
const EMPTY_SELECTION: ProfileSelection = { visualColumn: "", timeColumn: "" };

/** 프로파일의 컬럼 검색·페이지·차트 축 선택. 탭을 오가거나 다시 불러와도 유지하고 Dataset이 바뀌면 버린다. */
export function useProfileSelection(datasetId: string) {
  const [state, setState] = useState<{ datasetId: string; selection: ProfileSelection } | null>(null);
  useEffect(() => { setState(null); }, [datasetId]);
  return {
    ...(state?.datasetId === datasetId ? state.selection : EMPTY_SELECTION),
    change: (next: Partial<ProfileSelection>) => setState(current => ({
      datasetId,
      selection: { ...(current?.datasetId === datasetId ? current.selection : EMPTY_SELECTION), ...next },
    })),
  };
}

export type ProfileSelectionState = ReturnType<typeof useProfileSelection>;

/** 무작위 표본 프로파일의 컬럼 통계와 미리보기 분포·행 비교 차트. */
export function ProfileStatistics({ profile, profileStatus, profileError, preview, columnNames,
  selection, canRun, busy, onRunFullProfile, onRetry }: {
  profile: Profile | null; profileStatus: string; profileError: string;
  preview: Preview | null; columnNames: string[]; selection: ProfileSelectionState;
  canRun: boolean; busy: boolean; onRunFullProfile: () => void; onRetry: () => void;
}) {
  const { change } = selection;
  // 원본의 첫 컬럼이 의미 있는 지표나 시간축이라는 근거는 없어 사용자가 고른 컬럼만 쓴다.
  // 통계는 전체 자료형을 조회하며 수치형 컬럼만 히스토그램과 행 비교를 제공한다.
  const selectedColumn = columnNames.includes(selection.visualColumn) ? selection.visualColumn : "";
  const visualColumn = preview && selectedColumn &&
    /Int|Float|Decimal/.test(preview.schema[selectedColumn]) ? selectedColumn : "";
  const timeColumn = columnNames.includes(selection.timeColumn) ? selection.timeColumn : "";
  const complete = Boolean(profile?.sampled && coversAllRows(profile.row_count, profile.sample_limit));
  const distribution = useMemo(() => histogram(preview?.rows ?? [], visualColumn), [preview, visualColumn]);
  const distributionOption = useMemo<echarts.EChartsCoreOption | null>(() => {
    if (!distribution) return null;
    return {
      backgroundColor: "transparent", textStyle: { color: CHART_COLORS.text },
      tooltip: { trigger: "axis" },
      grid: { left: 50, right: 15, top: 20, bottom: 48 },
      xAxis: { type: "category", data: distribution.labels,
        axisLabel: { color: CHART_COLORS.label, hideOverlap: true, width: 92, overflow: "truncate" } },
      yAxis: { type: "value", axisLabel: { color: CHART_COLORS.label },
        splitLine: { lineStyle: { color: CHART_COLORS.grid } } },
      series: [{ type: "bar", data: distribution.counts, itemStyle: { color: CHART_COLORS.bar } }],
    };
  }, [distribution]);
  const chartOption = useMemo<echarts.EChartsCoreOption | null>(() => {
    if (!preview?.rows.length || !visualColumn || !timeColumn) return null;
    const values = preview.rows.map(r => r[visualColumn])
      .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    // 일정한 값이나 가로축 하나만으로 변화가 존재하는 것처럼 표시하지 않는다.
    if (new Set(values).size < 2 ||
        new Set(preview.rows.map(row => String(row[timeColumn] ?? ""))).size < 2) return null;
    return {
      backgroundColor: "transparent",
      textStyle: { color: CHART_COLORS.text },
      tooltip: { trigger: "axis" },
      grid: { left: 48, right: 20, top: 25, bottom: 42 },
      xAxis: { type: "category", data: preview.rows.map(r => String(r[timeColumn] ?? "")),
        axisLabel: { color: CHART_COLORS.label, hideOverlap: true, width: 92, overflow: "truncate" } },
      yAxis: { type: "value", axisLabel: { color: CHART_COLORS.label }, splitLine: {
        lineStyle: { color: CHART_COLORS.grid } } },
      series: [{ type: "line", showSymbol: false, name: visualColumn, data: preview.rows.map(
        r => typeof r[visualColumn] === "number" ? r[visualColumn] : null
      ), lineStyle: { color: CHART_COLORS.line }, itemStyle: { color: CHART_COLORS.line } }],
    };
  }, [preview, visualColumn, timeColumn]);

  const selectedStats = profile?.columns.find(c => c.name === selectedColumn);
  return <section className="dw-profile-stats" aria-label="컬럼 분포 및 빠른 프로파일">
    <div className="dw-section-head"><div><h3>컬럼 분포</h3><p className="muted">기본 미리보기 · 최대 100행</p></div></div>
    <div className="dw-control-row">
      <label>값 컬럼<WorkbenchSelect label="값 컬럼" value={selectedColumn} onChange={value => change({ visualColumn: value })}
        options={[{value:"",label:"컬럼 선택"},...columnNames.map(name=>({value:name,label:name}))]} /></label>
      <label>행 비교 축<WorkbenchSelect label="가로축 컬럼" disabled={!visualColumn} value={timeColumn} onChange={value => change({ timeColumn: value })}
        options={[{value:"",label:"축 선택 (선택 사항)"},...columnNames.map(c=>({value:c,label:c}))]} /></label>
    </div>
    {profileStatus === "loading" && <p role="status" className="muted">빠른 프로파일 계산 중</p>}
    {profileStatus === "error" && <p role="alert">{profileError} <button className="secondary" onClick={onRetry}>재조회</button></p>}
    <div className="dw-split">
      <div>{distributionOption ? <DataChart option={distributionOption} ariaLabel="미리보기 컬럼 분포" />
        : <div className="dw-chart-placeholder">{selectedColumn ? visualColumn ? "미리보기 내 수치 없음" : "수치형 컬럼에서 분포 조회" : "값 컬럼 선택"}</div>}</div>
      <aside className="dw-inspector">
        <h4>{selectedStats ? selectedStats.name : "컬럼 통계"}</h4>
        {selectedStats && <dl><div><dt>자료형</dt><dd>{formatDtype(selectedStats.dtype)}</dd></div>
          <div><dt>결측값</dt><dd>{selectedStats.nulls.toLocaleString("ko-KR")}</dd></div>
          <div><dt>NaN</dt><dd>{selectedStats.nan_count?.toLocaleString("ko-KR") ?? "—"}</dd></div>
          <div><dt>고유값</dt><dd>{selectedStats.unique.toLocaleString("ko-KR")}</dd></div>
          <div><dt>평균</dt><dd>{typeof selectedStats.mean === "number" ? selectedStats.mean.toLocaleString("ko-KR",{maximumSignificantDigits:8}) : "—"}</dd></div></dl>}
        <small>{profile ? (profile.sampled && !complete ? "무작위 표본" : "전체") + " · " + profile.row_count.toLocaleString("ko-KR") + "행" : "값 컬럼 선택"}</small>
      </aside>
    </div>
    {timeColumn && visualColumn && <section className="dw-chart-detail"><h4>조회된 행 순서의 값</h4>
      {chartOption ? <DataChart option={chartOption} ariaLabel="조회 행 순서의 값 차트" /> : <p className="muted">값 또는 비교 축이 일정한 데이터</p>}
      <p className="muted">기본 미리보기 순서 기준</p>
    </section>}
    {profile && <details className="dw-disclosure"><summary>빠른 프로파일 계산 정보</summary>
      <AnalysisEvidence summary={(profile.sampled && !complete ? "표본" : "전체") + " · " + profile.row_count.toLocaleString("ko-KR") + "행"}
        details={[
          {label:"선택 방식",value:dataSelectionLabel(profile.sampling_method)},
          {label:"표본 상한",value:profile.sample_limit === null ? "—" : profile.sample_limit.toLocaleString("ko-KR")},
          {label:"고유값",value:"계산 범위 내 정확 (NULL 포함)"},
          ...(profile.sample_seed === null ? [] : [{label:"표본 시드",value:String(profile.sample_seed)}]),
        ]}/>
      {canRun && <button className="secondary" disabled={busy} onClick={onRunFullProfile}>전체 통계 작업 실행</button>}
    </details>}
  </section>;
}
