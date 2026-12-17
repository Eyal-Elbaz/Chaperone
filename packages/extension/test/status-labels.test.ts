import { describe, expect, test } from "bun:test";
import { agentBadgeLabel, approvalsTabLabel, tabsEmptyMessage } from "../src/ui/status-labels";

describe("status labels", () => {
  test("approvals tab shows the pending count when there are pending requests", () => {
    expect(approvalsTabLabel(0)).toBe("Approvals");
    expect(approvalsTabLabel(1)).toBe("Approvals (1)");
    expect(approvalsTabLabel(3)).toBe("Approvals (3)");
  });

  test("agent badge reflects the number of attached tabs", () => {
    expect(agentBadgeLabel(0)).toBe("agent attached");
    expect(agentBadgeLabel(1)).toBe("agent attached · 1 tab");
    expect(agentBadgeLabel(2)).toBe("agent attached · 2 tabs");
  });

  test("empty tabs message mentions a disconnected server", () => {
    expect(tabsEmptyMessage(true)).not.toContain("not connected");
    expect(tabsEmptyMessage(false)).toContain("not connected");
  });
});
