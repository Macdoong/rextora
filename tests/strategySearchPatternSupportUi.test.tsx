/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { JobCreateForm } from "@/components/rextora/strategySearch/JobCreateForm";
import { createDefaultOperatorFormState } from "@/components/rextora/strategySearch/formDefaults";
import { PATTERN_SEARCH_SUPPORT } from "@/src/lib/rextora/strategySearch/patternSupportMatrix";

function renderDirectPatternMatrix() {
  const form = createDefaultOperatorFormState();
  form.patternConfigLevel = "basic";
  form.autoStrategyCombo = false;

  render(
    <JobCreateForm
      form={form}
      errors={[]}
      submitting={false}
      onChange={() => {}}
      onSubmit={() => {}}
    />,
  );
  fireEvent.click(screen.getByTestId("ss-guided-next"));
  fireEvent.click(screen.getByTestId("ss-guided-next"));

  const disclosure = screen.getByTestId("ss-guided-step3-deep");
  fireEvent.click(disclosure.querySelector("summary")!);
}

describe("Strategy Search customer pattern-support matrix", () => {
  afterEach(() => cleanup());

  it("renders authoritative Search/Backtest support and retains partial Paper/Live limits", () => {
    renderDirectPatternMatrix();

    expect(PATTERN_SEARCH_SUPPORT).toHaveLength(5);
    expect(screen.getByTestId("ss-pattern-partial-limit").textContent)
      .toContain("별도 권한, 위험 게이트, 승인이 필요합니다");
    for (const pattern of PATTERN_SEARCH_SUPPORT) {
      const row = screen.getByTestId(`ss-pattern-${pattern.id}`);
      const cells = row.querySelectorAll("td");

      expect(pattern.search).toBe("supported");
      expect(pattern.backtest).toBe("supported");
      expect(pattern.paper).toBe("partial");
      expect(pattern.live).toBe("partial");
      expect(cells[1]?.textContent).toBe("검증 완료");
      expect(cells[2]?.textContent).toBe("검증 완료");
      expect(cells[3]?.textContent).toBe("부분 지원");
      expect(cells[4]?.textContent).toBe("부분 지원");
      expect(row.textContent).not.toContain("검증 필요");
      expect(row.textContent).toContain(pattern.reasonKo);
    }
  });
});
