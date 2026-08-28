/**
 * The golden flow, driven entirely through the browser.
 *
 * Contract -> launch real Hermes -> live events -> hard approval gate ->
 * approve -> outcome proof -> history survives a refresh.
 */
import { test, expect, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ART_DIR = resolve("./data/e2e-artifacts");

async function createMission(page: Page, title: string, opts: { budget?: string; policy?: string; goal?: string } = {}) {
  await page.goto("/");
  await expect(page.getByTestId("bridge-status")).toContainText(/Hermes bridge/, { timeout: 20_000 });

  const form = page.getByTestId("mission-form");
  await form.locator('input[name="title"]').fill(title);
  if (opts.goal) await form.locator('textarea[name="goal"]').fill(opts.goal);
  if (opts.budget) await form.locator('input[name="maxBudgetUsd"]').fill(opts.budget);
  if (opts.policy) await form.locator('select[name="approvalPolicy"]').selectOption(opts.policy);
  await page.getByTestId("create-mission").click();

  await page.waitForURL(/\/missions\/m_/);
  await expect(page.getByTestId("mission-title")).toHaveText(title);
  return page.url().split("/missions/")[1];
}

const artifactPath = (id: string, attempt = 1) => resolve(ART_DIR, `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}_${attempt}.md`);

test.describe("golden flow", () => {
  test("contract → real run → gate → approve → proof → survives refresh", async ({ page }) => {
    const id = await createMission(page, "E2E verified host report");

    // 1. the bridge really is connected
    await expect(page.getByTestId("bridge-status")).toContainText("hermes-conformance");

    // 2. launch the real runtime
    await page.getByTestId("launch-button").click();

    // 3. at least 3 real events stream in
    await expect(page.getByTestId("timeline-event").nth(2)).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-kind="run.started"]')).toBeVisible();
    await expect(page.locator('[data-kind="tool.call"]').first()).toBeVisible();

    // 4. the mission stops at the gate
    const card = page.getByTestId("approval-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-status="awaiting_approval"]').first()).toBeVisible();
    await expect(card).toContainText("Hermes is blocked on this decision");

    // 5. HARD ENFORCEMENT: the side effect has not happened
    await page.waitForTimeout(1_200);
    expect(existsSync(artifactPath(id))).toBe(false);
    await expect(page.getByTestId("outcome-proof")).toHaveCount(0);

    // the exact payload is on screen before deciding
    await expect(card.locator("pre")).toContainText("Mission Report");
    await expect(card).toContainText("file_write");

    // 6. approve → the runtime resumes
    await card.getByTestId("approve-button").click();

    // 7. outcome proof with a real artifact
    const proof = page.getByTestId("outcome-proof");
    await expect(proof).toBeVisible({ timeout: 40_000 });
    await expect(proof).toContainText("Metric achieved");
    await expect(proof.getByTestId("artifact")).toHaveCount(1);
    await expect(proof).toContainText("sha256");
    await expect(proof).toContainText("1 human");
    expect(existsSync(artifactPath(id))).toBe(true);

    // 8. history survives a refresh
    await page.reload();
    await expect(page.locator('[data-status="completed"]').first()).toBeVisible();
    await expect(page.getByTestId("outcome-proof")).toBeVisible();
    await expect(page.getByTestId("timeline-event").first()).toBeVisible();
    const eventCount = await page.getByTestId("timeline-event").count();
    expect(eventCount).toBeGreaterThanOrEqual(3);

    // and on the dashboard
    await page.goto("/");
    await expect(page.locator(`[data-mission-id="${id}"]`)).toContainText("Completed");
  });

  test("reject stops the action and produces no artifact", async ({ page }) => {
    const id = await createMission(page, "E2E rejected mission");
    await page.getByTestId("launch-button").click();

    const card = page.getByTestId("approval-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByTestId("reject-button").click();

    await expect(page.getByTestId("approval-ledger")).toContainText("rejected", { timeout: 30_000 });
    await expect(page.getByTestId("outcome-proof")).toContainText("Metric not met", { timeout: 30_000 });
    await expect(page.getByTestId("outcome-proof")).toContainText("No artifacts were produced");
    expect(existsSync(artifactPath(id))).toBe(false);
  });

  test("the budget ceiling refuses a human approval it cannot afford", async ({ page }) => {
    const id = await createMission(page, "E2E budget guard", { budget: "0.005" });
    await page.getByTestId("launch-button").click();

    const card = page.getByTestId("approval-card").first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByTestId("approve-button").click();

    await expect(card.getByTestId("approval-error")).toContainText(/exceeds mission budget/, { timeout: 20_000 });
    await page.waitForTimeout(800);
    expect(existsSync(artifactPath(id))).toBe(false);
    await expect(page.getByTestId("outcome-proof")).toHaveCount(0);
  });

  test("a failed mission reports why and retries", async ({ page }) => {
    await createMission(page, "E2E failure path", {
      goal: "FORCE_FAIL — prove the failure path is real, visible and retryable.",
    });
    await page.getByTestId("launch-button").click();

    const banner = page.getByTestId("failure-banner");
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toContainText("FORCE_FAIL");

    await page.getByTestId("retry-button").click();
    await expect(page.locator("text=attempt 2")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("failure-banner")).toBeVisible({ timeout: 30_000 });
  });

  test("policy releases a medium-risk action without asking a human", async ({ page }) => {
    const id = await createMission(page, "E2E policy release", { policy: "manual_high_risk" });
    await page.getByTestId("launch-button").click();

    await expect(page.getByTestId("outcome-proof")).toBeVisible({ timeout: 40_000 });
    await expect(page.getByTestId("approval-ledger")).toContainText("released by policy");
    await expect(page.getByTestId("outcome-proof")).toContainText("0 human");
    expect(existsSync(artifactPath(id))).toBe(true);
  });
});
