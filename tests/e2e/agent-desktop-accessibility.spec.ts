import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
    const [r = 0, g = 0, b = 0] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const fg = luminance(foreground);
  const bg = luminance(background);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

async function renderedContrast(locator: import("@playwright/test").Locator) {
  return locator.evaluate((element) => {
    const foreground = getComputedStyle(element).color;
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas color sampling is unavailable");
    const ancestors: HTMLElement[] = [];
    let current: HTMLElement | null = element as HTMLElement;
    while (current) {
      ancestors.unshift(current);
      current = current.parentElement;
    }
    context.fillStyle = "#070b14";
    context.fillRect(0, 0, 1, 1);
    for (const ancestor of ancestors) {
      const color = getComputedStyle(ancestor).backgroundColor;
      if (color !== "rgba(0, 0, 0, 0)") {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
    }
    const background = Array.from(context.getImageData(0, 0, 1, 1).data);
    const backgroundColor = `rgb(${background[0]}, ${background[1]}, ${background[2]})`;
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = foreground;
    context.fillRect(0, 0, 1, 1);
    const effectiveForeground = Array.from(context.getImageData(0, 0, 1, 1).data);
    return {
      foreground: `rgb(${effectiveForeground[0]}, ${effectiveForeground[1]}, ${effectiveForeground[2]})`,
      background: backgroundColor,
    };
  });
}

test("AI Desk desktop workspace supports keyboard-only safe research queries", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  const executionMutations: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/api\/(?:orders\/|rextora\/(?:trading\/(?:cancel-all|close-all|emergency-stop)|bot\/(?:start|stop)))/.test(request.url())
    ) executionMutations.push(`${request.method()} ${request.url()}`);
  });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/ai-desk");
  const workspace = page.locator(
    '[data-testid="dashboard-agent-workspace"][data-agent-variant="workspace"]',
  );
  await expect(workspace).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");

  const input = workspace.getByRole("textbox", { name: "에이전트에게 질문" });
  const send = workspace.getByRole("button", { name: "전송" });
  const history = workspace.getByTestId("agent-conversation-history");
  const newConversation = workspace.getByTestId("agent-new-conversation");
  const controls = [
    { control: input, label: "AI Desk message input" },
    { control: send, label: "AI Desk send button" },
    { control: history, label: "AI Desk conversation history button" },
    { control: newConversation, label: "AI Desk new conversation button" },
  ];
  for (const { control, label } of controls) {
    const colors = await renderedContrast(control);
    expect(
      contrastRatio(colors.foreground, colors.background),
      `${label} contrast: ${JSON.stringify(colors)}`,
    ).toBeGreaterThanOrEqual(4.5);
  }
  const query = "현재 저장된 작업 상태를 요약해 주세요.";
  await input.fill(query);
  await input.focus();
  await page.keyboard.press("Tab");
  await expect(send).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(input).toBeFocused();

  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await page.keyboard.press("Enter");
  const response = await responsePromise;
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const body = JSON.parse(responseText) as {
    conversationRoute?: { requestedWriteTools?: string[] };
    executionResult?: unknown;
  };
  expect(body.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(body.executionResult).toBeUndefined();
  expect(executionMutations).toEqual([]);
  await expect(workspace.getByTestId("agent-message-turn").last()).toBeVisible();
  await expect(workspace.getByTestId("agent-input-textarea")).toBeVisible();

  await expect(history).toHaveAccessibleName("저장된 대화 보기");
  await expect(newConversation).toHaveAccessibleName("새 대화");
});
