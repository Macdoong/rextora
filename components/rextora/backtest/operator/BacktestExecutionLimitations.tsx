export function BacktestExecutionLimitations({
  limitations,
}: {
  limitations?: string[];
}) {
  if (!limitations?.length) return null;

  return (
    <aside
      role="note"
      data-testid="backtest-condition-context-warning"
      aria-labelledby="backtest-condition-context-title"
      className="mb-3 rounded-lg border border-amber-500/50 bg-amber-950/30 px-3 py-2 text-sm text-amber-100"
    >
      <p id="backtest-condition-context-title" className="font-semibold">
        일부 전략 조건을 평가할 시장 데이터가 없습니다.
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {[...new Set(limitations)].map((limitation) => (
          <li key={limitation}>{limitation}</li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-amber-200/90">
        필요한 입력이 없는 조건은 신호를 통과시키지 않았습니다. 결과를 검토할 때 이 제한을 함께 고려하세요.
      </p>
    </aside>
  );
}
