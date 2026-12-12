import { useEffect, useState } from "react";
import { useGamingAccess } from "@/hooks/useGamingAccess";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Search, X, ChevronDown, ChevronUp } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { industryLabel } from "@/hooks/usePipelineIndustryFilter";

interface PipelineStage {
  id: string;
  name: string;
  color: string;
}

interface PipelineUser {
  id: string;
  first_name: string;
  last_name: string;
}

export interface PipelineFiltersState {
  name: string;
  company: string;
  stageId: string;
  product: string;
  emailOutreachStatus: string;
  whatsappOutreachStatus: string;
  assignedTo: string;
  dispositionId: string;
  subDispositionId: string;
  category: string;
  industry: string;
  matchMode: "exact" | "contains";
}

interface PipelineDisposition {
  id: string;
  name: string;
}

interface PipelineSubDisposition {
  id: string;
  name: string;
  disposition_id: string;
}

interface PipelineFiltersProps {
  filters: PipelineFiltersState;
  stages: PipelineStage[];
  users?: PipelineUser[];
  dispositions?: PipelineDisposition[];
  /** Sub-dispositions for the Sub-disposition filter (shown for Gaming CRM organisations only). */
  subDispositions?: PipelineSubDisposition[];
  /** Empty for organisations without contact categories: the filter is then not shown. */
  categories?: string[];
  /** Set for organisations that filter by Industry / Segment instead of Targeted Product and WhatsApp Outreach (Redefine). */
  industries?: string[] | null;
  onFiltersChange: (filters: PipelineFiltersState) => void;
  onSearch: () => void;
  onClear: () => void;
  isSearching?: boolean;
  resultCount?: number;
  totalCount?: number;
}

const emptyFilters: PipelineFiltersState = {
  name: "",
  company: "",
  stageId: "",
  product: "",
  emailOutreachStatus: "",
  whatsappOutreachStatus: "",
  assignedTo: "",
  dispositionId: "",
  subDispositionId: "",
  category: "",
  industry: "",
  matchMode: "contains",
};

const EMAIL_OUTREACH_OPTIONS = [
  { value: "clicked", label: "Clicked" },
  { value: "opened", label: "Opened" },
  { value: "delivered-no-open", label: "Delivered" },
  { value: "sent-pending", label: "Sent" },
  { value: "queued", label: "Queued" },
  { value: "skipped", label: "Skipped" },
  { value: "bounced", label: "Bounced" },
  { value: "failed", label: "Failed" },
];

const WHATSAPP_OUTREACH_OPTIONS = [
  { value: "delivered", label: "Delivered" },
  { value: "sent", label: "Sent" },
  { value: "failed", label: "Failed" },
  { value: "skipped", label: "Skipped" },
  { value: "not-attempted", label: "Not Attempted" },
];

export function PipelineFilters({
  filters,
  stages,
  users = [],
  dispositions = [],
  subDispositions = [],
  categories = [],
  industries = null,
  onFiltersChange,
  onSearch,
  onClear,
  isSearching = false,
  resultCount,
  totalCount,
}: PipelineFiltersProps) {
  const [isOpen, setIsOpen] = useState(true);
  const gaming = useGamingAccess(); // Gaming CRM Demo hides the outreach and product filters

  // Gaming CRM Demo always searches with "contains"; there is no exact mode to choose.
  useEffect(() => {
    if (gaming.isGaming && filters.matchMode !== "contains") onFiltersChange({ ...filters, matchMode: "contains" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gaming.isGaming, filters.matchMode]);

  const handleChange = (field: keyof PipelineFiltersState, value: string) => {
    onFiltersChange({ ...filters, [field]: value });
  };

  const hasActiveFilters = Object.entries(filters).some(([key, v]) => key !== "matchMode" && v !== "");

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !isSearching) {
      onSearch();
    }
  };

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen} className="border rounded-lg bg-card">
      <CollapsibleTrigger asChild>
        <div className={`flex items-center justify-between cursor-pointer hover:bg-muted/50 transition-colors ${gaming.isGaming ? "px-3 py-2" : "p-3"}`}>
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium text-sm">Field Filters</span>
            {hasActiveFilters && (
              <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full">
                Active
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {resultCount !== undefined && totalCount !== undefined && resultCount !== totalCount && (
              <span className="text-xs text-muted-foreground">
                {resultCount} of {totalCount}
              </span>
            )}
            {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </div>
        </div>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={gaming.isGaming ? "flex flex-wrap items-center gap-2 px-3 pb-3" : "p-3 pt-0 space-y-3"}>
          {!gaming.isGaming && (
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">
              {gaming.isGaming || industries ? "Match mode for Name / Company" : "Match mode for Name / Company / Targeted Product"}
            </span>
            <ToggleGroup
              type="single"
              size="sm"
              value={filters.matchMode}
              onValueChange={(v) => v && handleChange("matchMode", v)}
            >
              <ToggleGroupItem value="exact" className="text-xs px-2.5 h-7">Exact</ToggleGroupItem>
              <ToggleGroupItem value="contains" className="text-xs px-2.5 h-7">Contains</ToggleGroupItem>
            </ToggleGroup>
          </div>
          )}
          <div className={gaming.isGaming ? "flex flex-wrap items-center gap-2 [&>*]:w-44" : "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-2"}>
            <Input
              placeholder="Name"
              value={filters.name}
              onChange={(e) => handleChange("name", e.target.value)}
              onKeyDown={handleKeyDown}
              className="h-8 text-xs"
            />
            <Input
              placeholder="Company"
              value={filters.company}
              onChange={(e) => handleChange("company", e.target.value)}
              onKeyDown={handleKeyDown}
              className="h-8 text-xs"
            />
            <Select
              value={filters.stageId}
              onValueChange={(v) => handleChange("stageId", v === "all" ? "" : v)}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Stage" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Stages</SelectItem>
                {stages.map((stage) => (
                  <SelectItem key={stage.id} value={stage.id}>
                    {stage.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
{industries && (
              <Select
                value={filters.industry}
                onValueChange={(v) => handleChange("industry", v === "all" ? "" : v)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Industry / Segment" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Industries / Segments</SelectItem>
                  <SelectItem value="none">No Industry</SelectItem>
                  {industries.map((i) => (
                    <SelectItem key={i} value={i}>
                      {industryLabel(i)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
{!gaming.isGaming && !industries && (
              <Input
                placeholder="Targeted Product"
                value={filters.product}
                onChange={(e) => handleChange("product", e.target.value)}
                onKeyDown={handleKeyDown}
                className="h-8 text-xs"
              />
            )}
{!gaming.isGaming && !industries && (
              <Select
                value={filters.emailOutreachStatus}
                onValueChange={(v) => handleChange("emailOutreachStatus", v === "all" ? "" : v)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Email Outreach State" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Email States</SelectItem>
                  {EMAIL_OUTREACH_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
{!gaming.isGaming && !industries && (
              <Select
                value={filters.whatsappOutreachStatus}
                onValueChange={(v) => handleChange("whatsappOutreachStatus", v === "all" ? "" : v)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="WhatsApp Outreach State" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All WhatsApp States</SelectItem>
                  {WHATSAPP_OUTREACH_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Select
              value={filters.assignedTo}
              onValueChange={(v) => handleChange("assignedTo", v === "all" ? "" : v)}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Assigned To" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Assignments</SelectItem>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {users.map((u) => {
                  const name = `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim() || "User";
                  return (
                    <SelectItem key={u.id} value={u.id}>
                      {name}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            <Select
              value={filters.dispositionId}
              onValueChange={(v) => onFiltersChange({ ...filters, dispositionId: v === "all" ? "" : v, subDispositionId: "" })}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="Latest Disposition" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Dispositions</SelectItem>
                <SelectItem value="none">No Disposition Yet</SelectItem>
                {dispositions.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {gaming.isGaming && (
              <Select
                value={filters.subDispositionId}
                onValueChange={(v) => handleChange("subDispositionId", v === "all" ? "" : v)}
                disabled={filters.dispositionId === "none"}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Sub-disposition" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Sub-dispositions</SelectItem>
                  {subDispositions
                    .filter((sd) => !filters.dispositionId || sd.disposition_id === filters.dispositionId)
                    .map((sd) => {
                      const parent = dispositions.find((d) => d.id === sd.disposition_id)?.name;
                      return (
                        <SelectItem key={sd.id} value={sd.id}>
                          {filters.dispositionId || !parent ? sd.name : `${parent} › ${sd.name}`}
                        </SelectItem>
                      );
                    })}
                </SelectContent>
              </Select>
            )}
            {categories.length > 0 && (
              <Select
                value={filters.category}
                onValueChange={(v) => handleChange("category", v === "all" ? "" : v)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="Category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Categories</SelectItem>
                  <SelectItem value="none">No Category</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className={`flex gap-2 ${gaming.isGaming ? "ml-auto" : "justify-end"}`}>
            <Button
              size="sm"
              onClick={onSearch}
              disabled={isSearching}
              className="h-8 text-xs"
            >
              <Search className="h-3 w-3 mr-1" />
              Search
            </Button>
            {hasActiveFilters && (
              <Button
                size="sm"
                variant="outline"
                onClick={onClear}
                disabled={isSearching}
                className="h-8 text-xs"
              >
                <X className="h-3 w-3 mr-1" />
                Clear
              </Button>
            )}
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export { emptyFilters };
