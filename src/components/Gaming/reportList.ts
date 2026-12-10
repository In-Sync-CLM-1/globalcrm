import { CalendarDays, Database, FileText, Headphones, Layers, ListChecks, PhoneMissed, Trophy, type LucideIcon } from "lucide-react";
import { useDialixaStatus } from "@/hooks/useDialixa";
import { useUserRole } from "@/hooks/useUserRole";

interface ReportDef {
  key: string; group: "Call reports" | "Caller reports" | "Outcome reports"; title: string; about: string; icon: LucideIcon;
  who?: "manager" | "caller"; dates?: boolean; callerFilter?: boolean;
}

const REPORTS: ReportDef[] = [
  { key: "calls", group: "Call reports", title: "Call detail", about: "Every call, with its outcome", icon: FileText, dates: true, callerFilter: true },
  { key: "not-connected", group: "Call reports", title: "Not-connected calls", about: "Calls that did not reach the contact", icon: PhoneMissed, dates: true, callerFilter: true },
  { key: "dialixa", group: "Call reports", title: "Dialuno calls and talk time", about: "Calls as Dialuno recorded them", icon: Headphones, who: "manager", dates: true },
  { key: "day-wise", group: "Caller reports", title: "Day-wise calling", about: "Each caller, day by day", icon: CalendarDays },
  { key: "team", group: "Caller reports", title: "Team ranking", about: "Calls by caller in the dates chosen", icon: Trophy, who: "caller", dates: true },
  { key: "dispositions", group: "Outcome reports", title: "Disposition report", about: "Callers against outcomes, with totals", icon: ListChecks, dates: true, callerFilter: true },
  { key: "uploads", group: "Outcome reports", title: "Database by upload", about: "Each upload's contacts by their latest outcome", icon: Database, who: "manager", dates: true, callerFilter: true },
  { key: "stages", group: "Outcome reports", title: "Leads by stage", about: "Where the contacts stand now", icon: Layers },
];

/** The reports this person may open: managers and callers see different ones. */
export function useShownReports() {
  const { isAdmin, isSuperAdmin, isSalesManager, isViewer, loading } = useUserRole();
  const { data: dialixa } = useDialixaStatus();
  const manager = isAdmin || isSuperAdmin || isSalesManager || isViewer;
  // A Dashboard viewer gets the team reports, but not the Dialuno report (it is organisation-wide).
  const shown = REPORTS.filter((r) => (!r.who || (r.who === "manager") === manager)
    && (r.key !== "dialixa" || (!!dialixa?.reports && !isViewer)));
  return { shown, manager, loading };
}
