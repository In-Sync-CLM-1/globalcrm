import { Link } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Shown when an admin has switched this page off for the person in the View Controller. */
export function NoViewAccess() {
  return (
    <div className="flex flex-col items-center justify-center py-24 px-6 text-center">
      <ShieldAlert className="h-12 w-12 text-muted-foreground mb-4" />
      <h2 className="text-lg font-semibold mb-1">You don't have access to this page</h2>
      <p className="text-sm text-muted-foreground mb-6 max-w-md">
        This page isn't switched on for your account. If you need it, ask your administrator to turn it on in the View Controller.
      </p>
      <Button asChild variant="outline"><Link to="/dashboard">Back to Dashboard</Link></Button>
    </div>
  );
}
