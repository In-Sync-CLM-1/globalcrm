import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// True when the org pays by UPI QR instead of Razorpay
// (organization_settings.upi_qr_payments, switched on per org).
export function useUpiPayments(orgId: string | null | undefined) {
  const { data } = useQuery({
    queryKey: ["org-upi-qr-payments", orgId],
    queryFn: async () => {
      const { data } = await supabase
        .from("organization_settings")
        .select("upi_qr_payments")
        .eq("org_id", orgId as string)
        .maybeSingle();
      return !!(data as any)?.upi_qr_payments;
    },
    enabled: !!orgId,
    staleTime: 5 * 60 * 1000,
  });
  return data === true;
}
