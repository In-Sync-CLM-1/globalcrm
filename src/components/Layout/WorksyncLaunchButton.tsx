import { useState } from "react";
import { useNotification } from "@/hooks/useNotification";
import { ListChecks } from "lucide-react";
import { launchWorksync } from "@/lib/launchWorksync";

// Work-Sync link for every user of the platform. People with a Work-Sync account
// are signed straight in; anyone else lands on Work-Sync's sign-in page. The
// launch never creates an account.
export function WorksyncLaunchButton({ onNavigate }: { onNavigate?: () => void }) {
  const [launching, setLaunching] = useState(false);
  const notification = useNotification();

  const handleClick = async () => {
    setLaunching(true);
    try {
      await launchWorksync();
      onNavigate?.();
    } catch (err) {
      notification.error("Couldn't sign you in", err instanceof Error ? err.message : "Launch failed");
    } finally {
      setLaunching(false);
    }
  };

  return (
    <>
      <div className="menu-head pt-3 pb-1 px-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">Tools</p>
      </div>
      <button
        onClick={handleClick}
        disabled={launching}
        className="flex w-full items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors disabled:opacity-60"
      >
        <ListChecks size={16} className="shrink-0 text-sidebar-muted" />
        <span>{launching ? "Signing you in…" : "Work-Sync"}</span>
      </button>
    </>
  );
}
