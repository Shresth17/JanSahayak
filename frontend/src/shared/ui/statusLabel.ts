export type TicketBadgeVariant =
  | "default"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "info";

export function getPortalStatusBadgeVariant(status: string): TicketBadgeVariant {
  switch (status) {
    case "under_review":
      return "warning";
    case "closed":
      return "success";
    case "reopened_escalated":
      return "danger";
    default:
      return "info";
  }
}

export function formatPortalStatusLabel(
  status: string,
  translate: (key: string) => string,
): string {
  switch (status) {
    case "routed":
    case "under_review":
    case "reopened_escalated":
    case "closed":
      return translate(`complaints.statusLabels.${status}`);
    default:
      return status;
  }
}
