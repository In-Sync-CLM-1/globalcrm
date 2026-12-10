import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { BarChart3, ChevronDown } from "lucide-react";
import { MenuLink } from "@/components/Layout/MenuLink";
import { useViewPermissions } from "@/hooks/useViewPermissions";
import { useShownReports } from "./reportList";

const KEY = "ajimos-reports-menu";
const LINK = "flex items-center gap-2 rounded-md text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-primary";

/** Ajimos left menu: Reports, with each report one click away. The arrow folds the list; the choice is remembered. */
export function ReportsMenu({ onNavigate }: { onNavigate: () => void }) {
  const { shown, loading } = useShownReports();
  const { isBlocked } = useViewPermissions();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(KEY) !== "closed"; } catch { return true; } });
  if (loading || !shown.length || isBlocked("/reports")) return null;
  const current = pathname === "/reports" ? params.get("report") : null;
  const toggle = () => {
    setOpen(!open);
    try { localStorage.setItem(KEY, open ? "closed" : "open"); } catch { /* not remembered */ }
  };
  return (
    <div>
      <div className="flex items-center">
        <MenuLink to="/reports" className={`${LINK} flex-1 px-2 py-1.5 text-sidebar-foreground`} onClick={onNavigate}>
          <BarChart3 size={16} className="shrink-0 text-sidebar-muted" />
          <span>Reports</span>
        </MenuLink>
        <button type="button" onClick={toggle} aria-expanded={open} aria-label={open ? "Hide the reports" : "Show the reports"}
          className="rounded-md p-1.5 text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-primary">
          <ChevronDown size={14} className={`transition-transform ${open ? "" : "-rotate-90"}`} />
        </button>
      </div>
      {open && shown.map((r) => (
        <Link key={r.key} to={`/reports?report=${r.key}`} onClick={onNavigate} aria-current={current === r.key ? "page" : undefined}
          className={`${LINK} py-1 pl-8 pr-2 text-[13px] ${current === r.key ? "bg-sidebar-accent text-sidebar-primary" : "text-sidebar-foreground/80"}`}>
          <span className="truncate">{r.title}</span>
        </Link>
      ))}
    </div>
  );
}
