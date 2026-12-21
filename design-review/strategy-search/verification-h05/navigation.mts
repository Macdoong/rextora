import { chromium } from "playwright";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

const origin = "http://127.0.0.1:3104";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
try {
  const login = await context.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  if (!login.ok()) throw new Error("Isolated login failed");
  const page = await context.newPage();
  for (const route of ["/dashboard", "/ai-desk"]) {
    const response = await page.goto(origin + route);
    if (!response?.ok() || new URL(page.url()).pathname !== route) throw new Error("Navigation failed: " + route);
    await page.locator("main").first().waitFor();
    console.log(JSON.stringify({ route, status: response.status(), mainVisible: true }));
  }
} finally {
  await context.close();
  await browser.close();
}
