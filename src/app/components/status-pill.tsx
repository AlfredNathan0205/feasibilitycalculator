export type FinalStatus = "approved" | "pending" | "declined" | "amendments_required";

export const FINAL_STATUS_LABELS: Record<FinalStatus, string> = {
  approved: "Approved",
  pending: "Pending approval",
  declined: "Declined",
  amendments_required: "Amendments required",
};

export function StatusPill({ status }: { status: FinalStatus }) {
  return (
    <span className={`status-pill status-${status}`}>{FINAL_STATUS_LABELS[status]}</span>
  );
}
