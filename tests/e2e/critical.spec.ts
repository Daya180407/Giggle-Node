import { test, expect, type Page } from "@playwright/test";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@gigglenode.com";
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "admin12345";

function trackBrowserErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) errors.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  return errors;
}

async function loginAsAdmin(page: Page) {
  await page.goto("/login?next=/admin");
  await page.fill("#email", ADMIN_EMAIL);
  await page.fill("#password", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await page.waitForURL(/\/admin$/);
}

test("public pages load without browser errors", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = trackBrowserErrors(page);
  for (const path of ["/", "/search", "/finder", "/compare", "/ai/chatgpt", "/polls", "/prompts"]) {
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(response?.status(), `${path} status`).toBeLessThan(500);
    await expect(page.locator("h1").first(), `${path} heading`).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("search filters update results and keep recent searches", async ({ page }) => {
  const errors = trackBrowserErrors(page);
  await page.goto("/search?q=chatgpt");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Results for");

  const categoryValue = await page.locator('select[name="category"] option').nth(1).getAttribute("value");
  expect(categoryValue).toBeTruthy();
  await page.selectOption('select[name="category"]', categoryValue!);
  await page.selectOption('select[name="platform"]', "web");
  await page.selectOption('select[name="price"]', "free");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/category=/);
  await expect(page).toHaveURL(/platform=web/);
  await expect(page).toHaveURL(/price=free/);
  await expect(page.getByRole("link", { name: "Reset" })).toBeVisible();

  await page.goto("/search?q=coding");
  await expect(page.getByText("Recent searches:")).toBeVisible();
  await expect(page.locator('a[href="/search?q=coding"]')).toBeVisible();
  const saved = await page.evaluate(() => window.localStorage.getItem("gn_recent_searches_v1"));
  expect(saved).toContain("coding");
  expect(errors).toEqual([]);
});

test("finder quiz returns matches and extra rating/platform filters work", async ({ page }) => {
  const errors = trackBrowserErrors(page);
  await page.goto("/finder");
  await page.getByRole("button", { name: /Writing/ }).click();
  await page.getByRole("button", { name: /No limit/ }).click();
  await page.getByRole("button", { name: /Intermediate/ }).click();
  await expect(page.getByRole("heading", { name: "Three AI tools worth trying" })).toBeVisible();
  await expect(page.locator("ol li").first()).toBeVisible();

  await page.selectOption("#finder-platform", "android");
  await expect(page.getByRole("option", { name: "PC / Desktop" })).toHaveCount(1);
  await page.selectOption("#finder-rating", "4.5");
  // The seed has no real ratings yet, so a 4.5★ filter must show the empty state.
  await expect(page.getByText("No tools match these extra filters")).toBeVisible();
  await page.getByRole("button", { name: "Clear match filters" }).click();
  await expect(page.locator("ol li").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /See all matching tools in search/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("comparison can be saved, persisted and copied", async ({ page }) => {
  const errors = trackBrowserErrors(page);
  await page.goto("/compare/chatgpt-vs-gemini");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("ChatGPT vs Gemini");
  await page.getByRole("button", { name: "☆ Save comparison" }).click();
  await expect(page.getByRole("button", { name: "★ Saved" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "★ Saved" })).toBeVisible();
  await expect(page.getByText("Saved comparisons")).toBeVisible();
  await expect(page.locator('a[href="/compare/chatgpt-vs-gemini"]').last()).toBeVisible();

  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("button", { name: "✓ Link copied" })).toBeVisible();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toContain("/compare/chatgpt-vs-gemini");
  expect(errors).toEqual([]);
});

test("admin login, notifications template and public list sharing work", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = trackBrowserErrors(page);
  await loginAsAdmin(page);
  await expect(page.getByRole("heading", { name: "Everything at a glance" })).toBeVisible();

  await page.goto("/admin/notifications");
  await expect(page.getByRole("heading", { name: "Notifications & email" })).toBeVisible();
  await page.selectOption("#newsletterTemplate", "new-tools");
  await expect(page.locator("#newsletterSubject")).toHaveValue("New AI tools added on {{site}}");
  await expect(page.locator("#newsletterBody")).toHaveValue(/Fresh tools just landed on/);

  await page.goto("/my-list");
  if (await page.getByRole("button", { name: "Stop sharing" }).count()) {
    await page.getByRole("button", { name: "Stop sharing" }).click();
    await page.waitForURL(/share=off/);
    await page.goto("/my-list");
  }
  await page.getByRole("button", { name: "Create share link" }).click();
  await page.waitForURL(/share=on/);
  const listPath = (await page.locator("code").first().innerText()).trim();
  expect(listPath).toMatch(/^\/list\/list_/);

  await page.goto(listPath);
  await expect(page.getByText("Shared shortlist")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("AI list");

  await page.goto("/my-list");
  await page.getByRole("button", { name: "Stop sharing" }).click();
  await page.waitForURL(/share=off/);
  expect(errors).toEqual([]);
});

test("main admin pages render without browser errors", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = trackBrowserErrors(page);
  await loginAsAdmin(page);
  await expect(page.getByRole("heading", { name: "Everything at a glance" })).toBeVisible();
  for (const path of ["/admin", "/admin/submissions", "/admin/notifications", "/admin/settings", "/admin/media", "/admin/ads"]) {
    const response = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(response?.status(), `${path} status`).toBeLessThan(500);
    await expect(page.locator("h1, h2").first(), `${path} heading`).toBeVisible();
  }
  expect(errors).toEqual([]);
});
