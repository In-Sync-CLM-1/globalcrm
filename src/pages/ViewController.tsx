import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Copy, Eye, EyeOff, Loader2, X } from "lucide-react";
import DashboardLayout from "@/components/Layout/DashboardLayout";
import { supabase } from "@/integrations/supabase/client";
import { useOrgContext } from "@/hooks/useOrgContext";
import { useNotification } from "@/hooks/useNotification";
import { ALWAYS_VISIBLE } from "@/hooks/useViewPermissions";
import { menuRegistry } from "@/lib/menuRegistry";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";

interface Person { id: string; name: string }
const ALL_TEAMS = "all";

/**
 * View Controller (all organisations): an admin picks people and switches side-menu items off for them.
 * The list is this organisation's own menu, as the sidebar draws it. Admins always see everything, so
 * they are not listed. Nothing is hidden until an admin switches it off.
 */
export default function ViewController() {
  const { effectiveOrgId } = useOrgContext();
  const notify = useNotification();
  const queryClient = useQueryClient();
  const menu = useSyncExternalStore(menuRegistry.subscribe, menuRegistry.get);
  const items = useMemo(() => menu.filter((m) => !ALWAYS_VISIBLE.has(m.path)), [menu]);
  const sections = useMemo(() => {
    const out: { name: string; items: typeof items }[] = [];
    for (const it of items) {
      const last = out[out.length - 1];
      if (last && last.name === it.section) last.items.push(it); else out.push({ name: it.section, items: [it] });
    }
    return out;
  }, [items]);

  const [teamId, setTeamId] = useState(ALL_TEAMS);
  const [teamOpen, setTeamOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [copyFrom, setCopyFrom] = useState("");
  const [copyOpen, setCopyOpen] = useState(false);
  const [view, setView] = useState<Map<string, boolean>>(new Map());
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [saving, setSaving] = useState(false);
  // View-only team dashboard: the team members the chosen person may see.
  const [team, setTeam] = useState<string[]>([]);
  const [savingTeam, setSavingTeam] = useState(false);

  const { data: people = [] } = useQuery({
    queryKey: ["view-controller-people", effectiveOrgId],
    queryFn: async (): Promise<Person[]> => {
      const { data: roles } = await supabase.from("user_roles").select("user_id, role")
        .eq("org_id", effectiveOrgId!).eq("is_active", true);
      const ids = (roles ?? []).filter((r) => r.role !== "admin" && r.role !== "super_admin").map((r) => r.user_id);
      if (!ids.length) return [];
      const { data: profiles } = await supabase.from("profiles").select("id, first_name, last_name").in("id", ids);
      return (profiles ?? [])
        .map((p) => ({ id: p.id, name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || "User" }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    enabled: !!effectiveOrgId,
  });

  const { data: teams = [] } = useQuery({
    queryKey: ["view-controller-teams", effectiveOrgId],
    queryFn: async () => {
      const { data: t } = await supabase.from("teams").select("id, name").eq("org_id", effectiveOrgId!).order("name");
      const ids = (t ?? []).map((x) => x.id);
      const { data: m } = ids.length ? await supabase.from("team_members").select("team_id, user_id").in("team_id", ids) : { data: [] };
      return (t ?? []).map((x) => ({ id: x.id, name: x.name, members: new Set((m ?? []).filter((r) => r.team_id === x.id).map((r) => r.user_id)) }));
    },
    enabled: !!effectiveOrgId,
  });

  const shownPeople = teamId === ALL_TEAMS ? people : people.filter((p) => teams.find((t) => t.id === teamId)?.members.has(p.id));
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "User";

  const loadFor = async (userId: string) => {
    const { data } = await supabase.from("user_view_permissions" as never).select("item_path, can_view")
      .eq("org_id", effectiveOrgId!).eq("user_id", userId);
    return new Map(((data ?? []) as { item_path: string; can_view: boolean }[]).map((r) => [r.item_path, r.can_view]));
  };

  // Show the first chosen person's current menu.
  useEffect(() => {
    if (!selected.length || !effectiveOrgId) { setView(new Map()); return; }
    let live = true;
    setLoadingPerms(true);
    loadFor(selected[0]).then((m) => { if (live) { setView(m); setLoadingPerms(false); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected[0], effectiveOrgId]);

  // Load the one chosen person's team members.
  useEffect(() => {
    if (selected.length !== 1) { setTeam([]); return; }
    let live = true;
    supabase.from("viewer_scope" as never).select("user_id").eq("viewer_id", selected[0])
      .then(({ data }) => { if (live) setTeam(((data ?? []) as { user_id: string }[]).map((r) => r.user_id)); });
    return () => { live = false; };
  }, [selected]);

  const saveTeam = async () => {
    if (selected.length !== 1 || !effectiveOrgId) return;
    setSavingTeam(true);
    try {
      const viewer = selected[0];
      const { error: delError } = await supabase.from("viewer_scope" as never).delete().eq("viewer_id", viewer);
      if (delError) throw delError;
      if (team.length) {
        const { error } = await supabase.from("viewer_scope" as never)
          .insert(team.map((user_id) => ({ org_id: effectiveOrgId, viewer_id: viewer, user_id })) as never);
        if (error) throw error;
      }
      notify.success("Saved", team.length
        ? `${nameOf(viewer)} now sees only the Dashboard and Reports for ${team.length} ${team.length === 1 ? "person" : "people"}.`
        : `${nameOf(viewer)} is back to normal access.`);
    } catch (e) {
      notify.error("Couldn't save", e instanceof Error ? e.message : "Please try again");
    } finally {
      setSavingTeam(false);
    }
  };

  const visible = (path: string) => view.get(path) ?? true;
  const setAll = (on: boolean) => setView(new Map(items.map((i) => [i.path, on])));
  const toggle = (userId: string) => setSelected((s) => (s.includes(userId) ? s.filter((x) => x !== userId) : [...s, userId]));

  const copy = async () => {
    if (!copyFrom) return;
    setView(await loadFor(copyFrom));
    notify.success("Copied", `${nameOf(copyFrom)}'s menu is shown. Save to apply it.`);
  };

  const save = async () => {
    if (!selected.length || !effectiveOrgId) return;
    setSaving(true);
    try {
      const { data: auth } = await supabase.auth.getUser();
      const rows = selected.flatMap((user_id) => items.map((i) => ({
        org_id: effectiveOrgId, user_id, item_path: i.path, can_view: visible(i.path), updated_by: auth.user?.id ?? null, updated_at: new Date().toISOString(),
      })));
      const { error } = await supabase.from("user_view_permissions" as never).upsert(rows as never, { onConflict: "org_id,user_id,item_path" });
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["my-view-permissions"] });
      notify.success("Saved", `Menu saved for ${selected.length} ${selected.length === 1 ? "person" : "people"}.`);
    } catch (e) {
      notify.error("Couldn't save", e instanceof Error ? e.message : "Please try again");
    } finally {
      setSaving(false);
    }
  };

  const hiddenCount = items.filter((i) => !visible(i.path)).length;

  return (
    <DashboardLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold">View Controller</h1>
          <p className="text-muted-foreground">Choose what each person sees in the side menu. Admins always see everything.</p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Choose people</CardTitle>
            <CardDescription>Pick a team if you like, then one or more people. Saving applies the same menu to everyone chosen.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-3">
              <Popover open={teamOpen} onOpenChange={setTeamOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="w-full sm:w-56 justify-between font-normal">
                    {teamId === ALL_TEAMS ? "All teams" : teams.find((t) => t.id === teamId)?.name}
                    <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-56 p-0">
                  <Command>
                    <CommandInput placeholder="Search teams" />
                    <CommandList>
                      <CommandEmpty>No team found.</CommandEmpty>
                      <CommandGroup>
                        {[{ id: ALL_TEAMS, name: "All teams" }, ...teams].map((t) => (
                          <CommandItem key={t.id} value={t.name} onSelect={() => { setTeamId(t.id); setTeamOpen(false); }}>
                            <Check className={cn("mr-2 h-4 w-4", teamId === t.id ? "opacity-100" : "opacity-0")} />{t.name}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>

              <Popover open={userOpen} onOpenChange={setUserOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="w-full sm:w-72 justify-between font-normal">
                    {selected.length ? `${selected.length} chosen` : "Choose people"}
                    <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-72 p-0">
                  <Command>
                    <CommandInput placeholder="Search people" />
                    <CommandList>
                      <CommandEmpty>No one found.</CommandEmpty>
                      <CommandGroup>
                        {shownPeople.map((p) => (
                          <CommandItem key={p.id} value={`${p.name} ${p.id}`} onSelect={() => toggle(p.id)}>
                            <Check className={cn("mr-2 h-4 w-4", selected.includes(p.id) ? "opacity-100" : "opacity-0")} />{p.name}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            {selected.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {selected.map((id) => (
                  <Badge key={id} variant="secondary" className="gap-1">
                    {nameOf(id)}
                    <button type="button" onClick={() => toggle(id)} aria-label={`Remove ${nameOf(id)}`}><X className="h-3 w-3" /></button>
                  </Badge>
                ))}
              </div>
            )}

            {selected.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setAll(true)}><Eye className="mr-1.5 h-4 w-4" />Show all</Button>
                <Button variant="outline" size="sm" onClick={() => setAll(false)}><EyeOff className="mr-1.5 h-4 w-4" />Hide all</Button>
                <Popover open={copyOpen} onOpenChange={setCopyOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="font-normal">{copyFrom ? `Copy from ${nameOf(copyFrom)}` : "Copy from…"}</Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-64 p-0">
                    <Command>
                      <CommandInput placeholder="Search people" />
                      <CommandList>
                        <CommandEmpty>No one found.</CommandEmpty>
                        <CommandGroup>
                          {people.filter((p) => !selected.includes(p.id)).map((p) => (
                            <CommandItem key={p.id} value={`${p.name} ${p.id}`} onSelect={() => { setCopyFrom(p.id); setCopyOpen(false); }}>{p.name}</CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
                <Button variant="outline" size="sm" onClick={copy} disabled={!copyFrom}><Copy className="mr-1.5 h-4 w-4" />Copy</Button>
              </div>
            )}
          </CardContent>
        </Card>

        {selected.length > 1 && (
          <p className="text-sm text-muted-foreground">To give someone a view-only team dashboard, choose just that one person.</p>
        )}

        {selected.length === 1 && (
          <Card>
            <CardHeader>
              <CardTitle>View-only team dashboard</CardTitle>
              <CardDescription>
                Tick the team members {nameOf(selected[0])} should see. If anyone is ticked, {nameOf(selected[0])} sees only the
                Dashboard and Reports, for the ticked people only, and nothing else. Untick everyone to return to normal access.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {people.filter((p) => p.id !== selected[0]).map((p) => (
                  <label key={p.id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <Checkbox checked={team.includes(p.id)} onCheckedChange={(on) => setTeam((t) => (on ? [...t, p.id] : t.filter((x) => x !== p.id)))} />
                    {p.name}
                  </label>
                ))}
              </div>
              <div className="flex justify-end">
                <Button onClick={saveTeam} disabled={savingTeam}>
                  {savingTeam && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save team dashboard
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {selected.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Side menu</CardTitle>
              <CardDescription>
                {selected.length > 1 ? `Showing ${nameOf(selected[0])}'s current menu. ` : ""}
                {hiddenCount ? `${hiddenCount} item${hiddenCount === 1 ? "" : "s"} hidden.` : "Everything is shown."} The Dashboard always stays on.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {loadingPerms ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
              ) : (
                sections.map((s) => (
                  <div key={s.name}>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{s.name}</p>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {s.items.map((i) => (
                        <label key={i.path} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                          <span className={visible(i.path) ? "" : "text-muted-foreground line-through"}>{i.label}</span>
                          <Switch checked={visible(i.path)} onCheckedChange={(on) => setView((m) => new Map(m).set(i.path, on))} />
                        </label>
                      ))}
                    </div>
                  </div>
                ))
              )}
              <div className="flex justify-end">
                <Button onClick={save} disabled={saving || loadingPerms}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save for {selected.length} {selected.length === 1 ? "person" : "people"}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </DashboardLayout>
  );
}
