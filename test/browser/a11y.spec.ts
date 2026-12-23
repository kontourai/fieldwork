import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";
import { runFieldwork } from "../../src/fieldwork.js";
import { openRun } from "../../src/server.js";
import { tempRoot } from "../helpers.js";

test("rendered review path exposes landmarks, names, focus, and keyboard activation", async ({ page }) => {
  const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot("a11y") });
  const server = await openRun(run.runDirectory);
  try {
    await page.goto(server.url);
    await expect(page.getByRole("heading", { name: "Grounded review" })).toBeVisible();
    await expect(page.getByLabel("Fieldwork status")).toBeVisible();
    await expect(page.getByTestId("review-workbench-shell")).toBeVisible();
    const proposed = page.getByTestId("use-proposed");
    await proposed.focus();
    await expect(proposed).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Fieldwork status")).toContainText("Saved");
    await expect(page.getByTestId("decided-chip")).toHaveText("Accepted");
    const unnamedButtons = await page.locator("button").evaluateAll((buttons) =>
      buttons.filter((button) => !(button.getAttribute("aria-label") || button.getAttribute("aria-labelledby") || button.textContent?.trim())).length
    );
    expect(unnamedButtons).toBe(0);
  } finally { await server.close(); }
});

for (const theme of ["dark", "light"] as const) {
  test(`every label is readable before and after a decision in ${theme}`, async ({ page }) => {
    const run = await runFieldwork({ taskPath: "examples/generic/task.json", sourcePath: "examples/generic/source.txt", root: await tempRoot(`contrast-${theme}`) });
    const server = await openRun(run.runDirectory, { presentation: { apiVersion: "fieldwork.kontourai.io/v1", kind: "FieldworkHostPresentation", eyebrow: "Fieldwork", title: "Grounded review", theme, navigation: [] } });
    const failures = async () => {
      const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast", "label-content-name-mismatch"]).analyze();
      return violations.flatMap(({ id, nodes }) => nodes.map((node) => {
        const contrast = node.any.find((check) => check.id === "color-contrast")?.data;
        return `${id}: ${node.target.flat().join(" ")}${contrast ? ` ${contrast.fgColor} on ${contrast.bgColor} = ${contrast.contrastRatio}:1` : ""}`;
      }));
    };
    try {
      await page.goto(server.url);
      await expect(page.locator("main")).toHaveAttribute("data-theme", theme);
      await expect(page.getByTestId("use-proposed").first()).toBeVisible();
      await expect(page.locator("mark.source-highlight").first()).toBeVisible();
      expect(await failures()).toEqual([]);
      await page.getByTestId("use-proposed").first().click();
      await expect(page.getByTestId("decided-chip").first()).toHaveText("Accepted");
      expect(await failures()).toEqual([]);
    } finally { await server.close(); }
  });
}
