/** Pure label helpers for the side panel's status indicators. */

export function approvalsTabLabel(pendingCount: number): string {
  return pendingCount > 0 ? `Approvals (${pendingCount})` : "Approvals";
}

export function agentBadgeLabel(tabCount: number): string {
  if (tabCount <= 0) return "agent attached";
  return `agent attached · ${tabCount} tab${tabCount === 1 ? "" : "s"}`;
}

export function tabsEmptyMessage(connected: boolean): string {
  return connected
    ? "No tabs attached. Attach one from the popup."
    : "No tabs attached. The MCP server is not connected - start it from your agent client.";
}
