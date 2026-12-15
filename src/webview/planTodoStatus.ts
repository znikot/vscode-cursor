import type { PlanTodoStatus } from "../plans/planFileFormat.ts";

export type { PlanTodoStatus };

export function cyclePlanTodoStatus(status: PlanTodoStatus): PlanTodoStatus {
  if (status === "pending") {
    return "in_progress";
  }
  if (status === "in_progress") {
    return "completed";
  }
  if (status === "completed") {
    return "cancelled";
  }
  return "pending";
}

export function planTodoStatusIconClass(status: PlanTodoStatus): string {
  switch (status) {
    case "completed":
      return "codicon-pass-filled";
    case "in_progress":
      return "codicon-record";
    case "cancelled":
      return "codicon-circle-slash";
    default:
      return "codicon-circle-large-outline";
  }
}

export function planTodoStatusIconHtml(status: PlanTodoStatus): string {
  return `<span class="plan-mark codicon ${planTodoStatusIconClass(status)}" aria-hidden="true"></span>`;
}