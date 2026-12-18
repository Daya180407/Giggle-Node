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
  await page.waitForURL((url) => url.pathname === "/admin");
}

/** Real browser signup: fill the form, open the dev verification link, land on profile. */
async function signupAndVerify(page: Page, prefix: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const name = `E2E ${prefix} ${stamp}`;
  const email = `e2e.${prefix}.${stamp}@example.com`;
  const password = "TestPass123!";
  await page.goto("/signup?next=/profile");
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await page.fill("#signup-name", name);
  await page.fill("#signup-email", email);
  await page.fill("#signup-password", password);
  await page.fill("#signup-confirm", password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Check your email")).toBeVisible();
  await page.getByRole("link", { name: "Open the verification link" }).click();
  await page.waitForURL(/\/profile$/);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  return { name, email, password, stamp };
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

test("signup verifies email and signs the new member in", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = trackBrowserErrors(page);
  const member = await signupAndVerify(page, "signup");
  expect(member.email).toContain("@example.com");
  expect(errors).toEqual([]);
});

test("signed-in member submits a tool and admin sees it for approval", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const errors = trackBrowserErrors(page);
  await signupAndVerify(page, "submit");
  const origin = new URL(page.url()).origin;
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const toolName = `E2E Tool ${stamp}`;

  await page.goto("/submit");
  await expect(page.getByRole("heading", { name: "Suggest an AI tool" })).toBeVisible();
  await page.fill("#sub-name", toolName);
  await page.fill("#sub-website", `e2e-${stamp}.example.com`);
  const categoryValue = await page.locator("#sub-category option").first().getAttribute("value");
  expect(categoryValue).toBeTruthy();
  await page.selectOption("#sub-category", categoryValue!);
  await page.fill(
    "#sub-description",
    "An end-to-end test tool submitted from the browser to verify the moderation queue.",
  );
  await page.getByRole("button", { name: "Submit for admin approval" }).click();
  await expect(page.getByRole("heading", { name: "Submission received" })).toBeVisible();
  await expect(page.getByText(/waiting for admin approval/)).toBeVisible();

  const adminContext = await browser.newContext({ baseURL: origin });
  const adminPage = await adminContext.newPage();
  const adminErrors = trackBrowserErrors(adminPage);
  await loginAsAdmin(adminPage);
  await adminPage.goto("/admin/submissions");
  await expect(adminPage.getByRole("heading", { name: "Submissions & claims" })).toBeVisible();
  await expect(adminPage.getByText(toolName).first()).toBeVisible();
  expect(adminErrors).toEqual([]);
  await adminContext.close();
  expect(errors).toEqual([]);
});

test("verified owner reply appears under a review and on the public page", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const errors = trackBrowserErrors(page);
  await signupAndVerify(page, "owner");
  const origin = new URL(page.url()).origin;
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  await page.goto("/owner/claim");
  await expect(page.getByRole("heading", { name: "Claim your AI listing" })).toBeVisible();
  const claimSelect = page.locator('select[name="aiId"]');
  const optionCount = await claimSelect.locator("option").count();
  let pick: { value: string; text: string } | null = null;
  for (let i = 0; i < optionCount; i += 1) {
    const option = claimSelect.locator("option").nth(i);
    const value = await option.getAttribute("value");
    const text = (await option.textContent())?.trim() ?? "";
    if (value && text.includes(" · ") && !text.includes("domain not on file")) {
      pick = { value, text };
      break;
    }
  }
  if (!pick) throw new Error("Expected at least one unowned AI with an official domain");
  const [aiName, domainPart] = pick.text.split(" · ");
  const domain = domainPart.split(",")[0].trim();
  const aiId = pick.value;
  const slug = aiId.replace(/^ai_/, "");

  const reviewText = `E2E owner review ${stamp}: useful for customer replies.`;
  await page.goto(`/ai/${slug}`);
  const rateSection = page.locator("#rate");
  await expect(rateSection.getByRole("heading", { name: `Rate ${aiName}`, exact: true })).toBeVisible();
  for (const label of ["Easy to use", "Output quality", "Response speed", "Reliability", "Value for money"]) {
    await rateSection.getByRole("button", { name: `${label}: 5 of 5`, exact: true }).click();
  }
  await rateSection.locator('textarea[name="review"]').fill(reviewText);
  await rateSection.getByRole("button", { name: "Submit rating" }).click();
  await expect(rateSection.getByText(/Rating saved|Your rating has been updated/)).toBeVisible();
  await expect(page.getByText(reviewText).first()).toBeVisible();

  const claimEmail = `team@${domain}`;
  await page.goto("/owner/claim");
  await page.selectOption('select[name="aiId"]', aiId);
  await page.fill('input[name="applicantName"]', "E2E Owner");
  await page.fill('input[name="company"]', "E2E Labs");
  await page.fill('input[name="email"]', claimEmail);
  await page.getByRole("button", { name: "Request ownership" }).click();
  await expect(page.getByText(/Request received|already have a pending request/)).toBeVisible();
  await expect(page.locator(".select-all")).toHaveText(/^GN-/);

  const username = `e2eowner${Date.now().toString(36)}`;
  const ownerPassword = "OwnerPass123!";
  const adminContext = await browser.newContext({ baseURL: origin });
  const adminPage = await adminContext.newPage();
  const adminErrors = trackBrowserErrors(adminPage);
  await loginAsAdmin(adminPage);
  await adminPage.goto("/admin/owners");
  await expect(adminPage.getByRole("heading", { name: "AI owners" })).toBeVisible();
  const requestCard = adminPage.locator("article", { hasText: claimEmail }).first();
  await expect(requestCard).toBeVisible();
  await requestCard.locator('input[name="proofFromEmail"]').fill(claimEmail);
  await requestCard.locator('input[name="displayName"]').fill("E2E Verified Owner");
  await requestCard.locator('input[name="username"]').fill(username);
  await requestCard.locator('input[name="password"]').fill(ownerPassword);
  await requestCard.locator('select[name="tier"]').selectOption("live");
  await requestCard.locator('input[name="confirmed"]').check();
  await requestCard.getByRole("button", { name: "Create owner login" }).click();
  await adminPage.waitForURL(/\/admin\/owners\?saved=owner/);
  await expect(adminPage.getByText("Owner login created and the listing is now assigned to it.")).toBeVisible();

  const ownerContext = await browser.newContext({ baseURL: origin });
  const ownerPage = await ownerContext.newPage();
  const ownerErrors = trackBrowserErrors(ownerPage);
  await ownerPage.goto("/owner/login");
  await ownerPage.fill('input[name="username"]', username);
  await ownerPage.fill('input[name="password"]', ownerPassword);
  await ownerPage.getByRole("button", { name: "Sign in" }).click();
  await ownerPage.waitForURL(/\/owner$/);
  await expect(ownerPage.getByRole("heading", { name: "Welcome back, E2E Verified Owner" })).toBeVisible();
  await ownerPage.getByRole("link", { name: "Manage listing" }).first().click();
  await ownerPage.waitForURL(/\/owner\/ai\//);

  const reviewsSection = ownerPage.locator("section", { hasText: "Recent reviews" });
  const reviewRow = reviewsSection
    .getByText(reviewText)
    .locator("xpath=ancestor::div[contains(@class,'py-3')][1]");
  await expect(reviewRow).toBeVisible();
  await reviewRow.getByText("Reply as the owner").click();
  const replyText = `E2E owner reply ${stamp}: thanks for the review.`;
  await reviewRow.locator('textarea[name="body"]').fill(replyText);
  await reviewRow.getByRole("button", { name: "Post reply" }).click();
  await expect(reviewRow.getByText("Your reply is published under the review.")).toBeVisible();
  await expect(reviewRow.getByText(replyText)).toBeVisible();

  await ownerPage.goto(`/ai/${slug}`);
  await expect(ownerPage.getByText(replyText)).toBeVisible();
  await expect(ownerPage.getByText(/Reply from E2E Verified Owner/).first()).toBeVisible();
  await expect(ownerPage.getByText("✓ Verified owner").first()).toBeVisible();

  expect(errors).toEqual([]);
  expect(adminErrors).toEqual([]);
  expect(ownerErrors).toEqual([]);
  await ownerContext.close();
  await adminContext.close();
});

test("public list sharing lets a visitor view saved tools and stops when disabled", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const errors = trackBrowserErrors(page);
  await signupAndVerify(page, "list");
  const origin = new URL(page.url()).origin;

  await page.goto("/ai/chatgpt");
  await page.getByRole("button", { name: /Bookmark/ }).first().click();
  await expect(page.getByRole("button", { name: /Saved/ }).first()).toBeVisible();

  await page.goto("/my-list");
  await expect(page.getByRole("heading", { level: 1, name: "My List" })).toBeVisible();
  await expect(page.getByText("ChatGPT").first()).toBeVisible();
  await page.getByRole("button", { name: "Create share link" }).click();
  await page.waitForURL(/share=on/);
  const listPath = (await page.locator("code").first().innerText()).trim();
  expect(listPath).toMatch(/^\/list\/list_/);

  const visitorContext = await browser.newContext({ baseURL: origin });
  const visitorPage = await visitorContext.newPage();
  const visitorErrors = trackBrowserErrors(visitorPage);
  await visitorPage.goto(listPath);
  await expect(visitorPage.getByText("Shared shortlist")).toBeVisible();
  await expect(visitorPage.getByRole("heading", { level: 1 })).toContainText("AI list");
  await expect(visitorPage.getByText("ChatGPT").first()).toBeVisible();
  await expect(visitorPage.getByText("1 saved tool")).toBeVisible();

  await page.goto("/my-list");
  await page.getByRole("button", { name: "Stop sharing" }).click();
  await page.waitForURL(/share=off/);
  await expect(page.getByText("Public sharing is off.")).toBeVisible();

  await visitorPage.reload();
  await expect(visitorPage.getByRole("heading", { name: "This list is private" })).toBeVisible();
  expect(errors).toEqual([]);
  expect(visitorErrors).toEqual([]);
  await visitorContext.close();
});
