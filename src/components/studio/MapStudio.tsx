import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, Download, Eraser, Flag, Globe2, Hand, Mountain, MoreHorizontal, MoreVertical, PaintBucket, Paintbrush,
  PanelRightClose, PanelRightOpen, Pipette, Play, Plus, Redo2, Settings2, Star, Trash2, Undo2, Upload, Users, Waves, FolderOpen, Palette, Wand2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { ColorPicker } from "@/components/ui/color-picker";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsMobile } from "@/hooks/use-mobile";
import { FlagImage } from "@/components/CountryFlag";
import { FlagPicker } from "@/components/FlagPicker";
import { FlagCreator } from "./FlagCreator";
import { LeaderEditor } from "./LeaderEditor";
import { AlliancesPanel } from "./AlliancesPanel";
import { detachColony, type CustomAlliance, type Diplomacy } from "@/game/customDiplomacy";
import { StudioCanvas, type Tool } from "./StudioCanvas";
import type { Scenario } from "@/game/scenarios";
import {
  addColony, addCountry, cellCounts, customScenario, exportCustomMap, importCustomMap, removeCountry, SEA_CELL,
  type CustomCountry, type CustomMapData,
} from "@/game/customMap";
import { defaultDesign, flagDataUrl, imageFlagDesign } from "@/game/flagDesign";
import { generatedFlag, libraryEntry, openFrontName, resolveFlag } from "@/game/flags";
import { REGION_TEMPLATES, SCENARIO_TEMPLATES, groundForMap, loadTemplate, type TemplateDef } from "@/game/customTemplates";
import { deleteMap, listMaps, saveMap } from "@/game/customMapStore";

interface Loaded { map: CustomMapData; ground: Uint8Array }
interface HistoryEntry {
  cells?: { idx: Int32Array; before: Int16Array; after: Int16Array };
  full?: { before: Int16Array; after: Int16Array };
  countries?: { before: CustomCountry[]; after: CustomCountry[] };
  diplo?: { before: Diplomacy; after: Diplomacy };
}
const diploOf = (m: CustomMapData): Diplomacy => structuredClone({ alliances: m.alliances ?? [], relations: m.relations ?? [] });

const TOOLS: { id: Tool; label: string; icon: typeof Hand; tip: string }[] = [
  { id: "pan", label: "Move", icon: Hand, tip: "Drag to move the map, tap a country to select it" },
  { id: "pick", label: "Select country", icon: Pipette, tip: "Tap a country to select it" },
  { id: "country", label: "Paint country", icon: Paintbrush, tip: "Paint the selected country onto land" },
  { id: "fill", label: "Fill area", icon: PaintBucket, tip: "Fill a whole area or island with the selected country" },
  { id: "neutral", label: "Unclaim land", icon: Eraser, tip: "Turn land back into unclaimed land" },
  { id: "land", label: "Add land", icon: Mountain, tip: "Draw new land into the sea" },
  { id: "sea", label: "Erase to sea", icon: Waves, tip: "Turn land into sea, carve lakes and coasts" },
  { id: "deleteLand", label: "Sink landmass", icon: Trash2, tip: "Tap an island or continent to remove it" },
  { id: "capital", label: "Place capital", icon: Star, tip: "Tap a country's land to put its capital there" },
];
const BRUSH_TOOLS = new Set<Tool>(["country", "neutral", "land", "sea"]);
/** Phone toolbar: the everyday tools stay one tap away, the rest sit behind "More". */
const PRIMARY_TOOLS = new Set<Tool>(["pan", "country", "fill", "land", "sea"]);
const SHORT_LABEL: Partial<Record<Tool, string>> = { pan: "Move", country: "Paint", fill: "Fill", land: "Land", sea: "Sea" };

const hashName = (t: string) => { let n = 2166136261; for (const c of t) n = Math.imul(n ^ c.charCodeAt(0), 16777619); return n >>> 0; };
function flagSources(c: Pick<CustomCountry, "name" | "flagDesign" | "flagPick">, date: string): string[] {
  if (c.flagDesign) return [flagDataUrl(c.flagDesign)];
  const picked = c.flagPick ? libraryEntry(c.flagPick) : undefined;
  const fallback = generatedFlag(hashName(c.name)).src!;
  if (picked) return [picked.src, fallback];
  const f = resolveFlag(c.name, date);
  return [f.src, ...(f.fallbacks ?? []), fallback].filter((s): s is string => Boolean(s));
}

const cloneMap = (m: CustomMapData): CustomMapData => ({ ...m, cells: m.cells.slice(), countries: structuredClone(m.countries), ...diploOf(m) });

/** Full-screen map and scenario studio: draw land, countries, colonies and capitals, design flags, save and play. */
export function MapStudio({ onClose, onPlay, initialMap }: { onClose: () => void; onPlay: (sc: Scenario) => void; initialMap?: CustomMapData | undefined }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("pan");
  const [brushSize, setBrushSize] = useState(6);
  const [selected, setSelected] = useState<number | null>(null);
  const [landJoins, setLandJoins] = useState(true);
  const [revision, setRevision] = useState(0);
  const [labelsRev, setLabelsRev] = useState(0);
  const [tab, setTab] = useState<"countries" | "alliances" | "map">("countries");
  const [panel, setPanel] = useState(true);
  const [sheet, setSheet] = useState(false);
  const isMobile = useIsMobile();
  const [confirm, confirmDialog] = useConfirm();
  const [hint, setHint] = useState<string | null>(null);
  const [saved, setSaved] = useState<"saved" | "saving" | "unsaved">("saved");
  const [flagEdit, setFlagEdit] = useState<{ idx: number; mode: "design" | "pick"; alliance?: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const undoStack = useRef<HistoryEntry[]>([]);
  const redoStack = useRef<HistoryEntry[]>([]);
  const [, setHistoryTick] = useState(0);
  const [dirtyTick, setDirtyTick] = useState(0);
  const map = loaded?.map;

  const open = useCallback(async (m: CustomMapData) => {
    setBusy("Opening your map");
    try {
      const ground = await groundForMap(m);
      undoStack.current = []; redoStack.current = [];
      setSelected(null); setTool("pan"); setSaved("saved");
      setLoaded({ map: m, ground });
    } finally { setBusy(null); }
  }, []);
  useEffect(() => { if (initialMap) void open(initialMap); }, [initialMap, open]);

  // Hints fade on their own.
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(null), 2600); return () => clearTimeout(t); }, [hint]);

  // Autosave shortly after every change.
  const touch = useCallback(() => { setSaved("unsaved"); setDirtyTick((n) => n + 1); }, []);
  useEffect(() => {
    if (!map || !dirtyTick) return;
    const t = setTimeout(() => {
      map.updated = Date.now(); setSaved("saving");
      saveMap(map).then(() => setSaved("saved")).catch(() => { setSaved("unsaved"); setHint("Could not save in this browser"); });
    }, 1200);
    return () => clearTimeout(t);
  }, [dirtyTick, map]);

  const push = (e: HistoryEntry) => {
    undoStack.current.push(e);
    if (undoStack.current.length > 40) undoStack.current.shift();
    redoStack.current = [];
    setHistoryTick((n) => n + 1);
    touch();
  };

  const onStroke = useCallback((rec: Map<number, number>) => {
    if (!map) return;
    const idx = Int32Array.from(rec.keys()), before = Int16Array.from(rec.values()), after = new Int16Array(idx.length);
    for (let k = 0; k < idx.length; k++) after[k] = map.cells[idx[k]];
    push({ cells: { idx, before, after } });
    setLabelsRev((n) => n + 1);
  }, [map]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Roster changes are undoable; `cells` also snapshots the grid (deleting a country rewrites it). */
  const mutate = (fn: (m: CustomMapData) => void, cells = false) => {
    if (!map) return;
    const before = structuredClone(map.countries), dBefore = diploOf(map), cellsBefore = cells ? map.cells.slice() : undefined;
    fn(map);
    push({ countries: { before, after: structuredClone(map.countries) }, diplo: { before: dBefore, after: diploOf(map) }, ...(cellsBefore ? { full: { before: cellsBefore, after: map.cells.slice() } } : {}) });
    setRevision((n) => n + 1);
  };
  /** Live edits (typing a name, dragging a colour) skip history so one change is not 40 undo steps. */
  const edit = (idx: number, patch: Partial<CustomCountry>) => {
    if (!map?.countries[idx]) return;
    Object.assign(map.countries[idx], patch);
    setRevision((n) => n + 1);
    touch();
  };

  const apply = (e: HistoryEntry, dir: "before" | "after") => {
    if (!map) return;
    if (e.cells) { const vals = e.cells[dir]; for (let k = 0; k < e.cells.idx.length; k++) map.cells[e.cells.idx[k]] = vals[k]; }
    if (e.full) map.cells.set(e.full[dir]);
    if (e.countries) map.countries = structuredClone(e.countries[dir]);
    if (e.diplo) { const d = structuredClone(e.diplo[dir]); map.alliances = d.alliances; map.relations = d.relations; }
    if (selected !== null && selected >= map.countries.length) setSelected(null);
    setRevision((n) => n + 1); setLabelsRev((n) => n + 1); touch();
  };
  const undo = () => { const e = undoStack.current.pop(); if (!e) return; apply(e, "before"); redoStack.current.push(e); setHistoryTick((n) => n + 1); };
  const redo = () => { const e = redoStack.current.pop(); if (!e) return; apply(e, "after"); undoStack.current.push(e); setHistoryTick((n) => n + 1); };
  const undoRef = useRef(undo); undoRef.current = undo;
  const redoRef = useRef(redo); redoRef.current = redo;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && t.closest("input, textarea, select")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); (e.shiftKey ? redoRef.current : undoRef.current)(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redoRef.current(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const counts = useMemo(() => (map ? cellCounts(map) : []), [map, revision, labelsRev]); // eslint-disable-line react-hooks/exhaustive-deps
  const landTotal = useMemo(() => { if (!map) return 1; let n = 0; for (const v of map.cells) if (v !== SEA_CELL) n++; return Math.max(1, n); }, [map, revision, labelsRev]); // eslint-disable-line react-hooks/exhaustive-deps

  const newCountry = () => {
    let idx = -1;
    mutate((m) => { idx = addCountry(m); });
    setSelected(idx); setTab("countries"); setTool(map && counts.length === 0 && landTotal <= 1 ? "land" : "country");
    setHint("Now paint your new country onto the map");
    if (isMobile) setSheet(false);
  };
  const newColony = (parent: number) => {
    let idx = -1;
    mutate((m) => { idx = addColony(m, parent); });
    if (idx >= 0) { setSelected(idx); setTool("country"); setHint("Paint the colony's territory"); if (isMobile) setSheet(false); }
  };
  const play = async () => {
    if (!map) return;
    const alive = counts.filter((n) => n > 0).length;
    if (!alive) { setHint("Draw at least one country before playing"); return; }
    map.updated = Date.now();
    try { await saveMap(map); setSaved("saved"); } catch { /* playing still works */ }
    onPlay(customScenario(cloneMap(map)));
  };
  /** Picking a tool on a phone closes the sheet so the whole map is free to draw on. */
  const chooseTool = (t: Tool, tip?: string) => {
    setTool(t); setHint(tip ?? TOOLS.find((x) => x.id === t)?.tip ?? null);
    if (isMobile) setSheet(false);
  };
  const openAnother = async () => { if (!map) return; map.updated = Date.now(); await saveMap(map).catch(() => undefined); setLoaded(null); };
  const exportFile = () => {
    if (!map) return;
    const blob = new Blob([exportCustomMap(map)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(map.name || "landgrab-map").replace(/[^\w-]+/g, "_")}.landgrab.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  if (!map || !loaded) {
    return <TemplateScreen busy={busy} onClose={onClose} onOpen={open} onTemplate={async (def, keep) => {
      setBusy("Loading the template");
      try {
        const t = await loadTemplate(def, keep, (m) => setBusy(m));
        undoStack.current = []; redoStack.current = [];
        setSelected(null); setTool(t.map.countries.length ? "pan" : def.id === "blank" ? "land" : "pan");
        setLoaded(t); touch();
      } catch (e) { setHint(e instanceof Error ? e.message : "Template unavailable"); }
      finally { setBusy(null); }
    }} hint={hint} />;
  }

  const sel = selected !== null ? map.countries[selected] : undefined;
  const activeTool = TOOLS.find((t) => t.id === tool)!;
  const order = (() => {
    // Parents first, each followed by its colonies.
    const q = query.trim().toLowerCase();
    const roots = map.countries.map((_, i) => i).filter((i) => map.countries[i].colonyOf === undefined || !map.countries[map.countries[i].colonyOf!]);
    const out: { idx: number; depth: number }[] = [];
    for (const r of roots) {
      out.push({ idx: r, depth: 0 });
      map.countries.forEach((c, i) => { if (c.colonyOf === r && i !== r) out.push({ idx: i, depth: 1 }); });
    }
    return q ? out.filter(({ idx }) => map.countries[idx].name.toLowerCase().includes(q)) : out;
  })();

  // The flag dialogs serve both countries and alliances.
  const flagTarget: Pick<CustomCountry, "name" | "color" | "flagPick" | "flagDesign"> | undefined =
    flagEdit ? (flagEdit.alliance ? map.alliances?.[flagEdit.idx] : map.countries[flagEdit.idx]) : undefined;
  const setFlag = (f: { flagPick?: string; flagDesign?: CustomCountry["flagDesign"] }) => {
    if (!flagEdit) return;
    const { idx, alliance } = flagEdit;
    mutate((m) => {
      const t = alliance ? m.alliances?.[idx] : m.countries[idx];
      if (!t) return;
      delete t.flagPick; delete t.flagDesign;
      Object.assign(t, f);
    });
  };

  const panelBody = (
    <>
            <div className="flex shrink-0 border-b border-border text-sm">
              {(["countries", "alliances", "map"] as const).map((t) => (
                <button key={t} type="button" onClick={() => setTab(t)} aria-pressed={tab === t}
                  className={`flex-1 py-2 font-medium capitalize ${tab === t ? "border-b-2 border-primary" : "text-muted-foreground"}`}>{t === "countries" ? `Countries (${map.countries.length})` : t === "alliances" ? `Alliances (${map.alliances?.length ?? 0})` : "Map & save"}</button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
              {tab === "alliances" ? (
                <AlliancesPanel map={map} counts={counts} mutate={(fn) => mutate(fn)} onHint={setHint} confirm={confirm}
                  live={(fn) => { fn(map); setRevision((n) => n + 1); touch(); }}
                  onFlag={(idx, mode) => setFlagEdit({ idx, mode, alliance: true })}
                  flagSources={(a: CustomAlliance) => flagSources(a, map.startDate)} />
              ) : tab === "countries" ? (
                <div className="flex flex-col gap-2.5">
                  <Button size="sm" onClick={newCountry}><Plus />New country</Button>
                  {sel && selected !== null && (
                    <section aria-label="Selected country" className="flex flex-col gap-2 rounded-md border border-border p-2">
                      <div className="flex items-center gap-2">
                        <FlagImage key={flagSources(sel, map.startDate).join("|")} sources={flagSources(sel, map.startDate)} alt={`${sel.name} flag`} className="h-9 w-14 shrink-0 rounded-sm border border-border object-cover" />
                        <input aria-label="Country name" value={sel.name} maxLength={40} onChange={(e) => edit(selected, { name: e.target.value })}
                          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm font-medium" />
                        <ColorPicker label="Country colour" value={sel.color} onChange={(hex) => edit(selected, { color: hex })} inUse={map.countries.map((c) => c.color)} className="w-10" />
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        <Button size="sm" variant="outline" onClick={() => setFlagEdit({ idx: selected, mode: "pick" })}><Flag />Choose</Button>
                        <Button size="sm" variant="outline" onClick={() => setFlagEdit({ idx: selected, mode: "design" })}><Palette />Design</Button>
                        <Button size="sm" variant="ghost" disabled={!sel.flagPick && !sel.flagDesign} onClick={() => mutate((m) => { delete m.countries[selected].flagPick; delete m.countries[selected].flagDesign; })}><Wand2 />Auto</Button>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {sel.flagDesign ? "Custom-designed flag" : sel.flagPick ? `Flag: ${openFrontName(sel.flagPick) ?? "library"}` : "Automatic flag from the name"}
                        {" · "}{((counts[selected] ?? 0) / landTotal * 100).toFixed(1)}% of land
                      </p>
                      <div className="flex flex-col gap-1 text-xs">Belongs to
                        <ChoiceSelect label="Colony of" value={sel.colonyOf ?? -1} onChange={(v) => mutate((m) => { m.countries[selected].colonyOf = v >= 0 ? v : undefined; if (v >= 0) detachColony(m, selected); })}
                          options={[{ value: -1, label: "Independent country" }, ...map.countries.flatMap((c, i) => i !== selected && c.colonyOf === undefined
                            ? [{ value: i, label: `Colony of ${c.name}`, icon: <span className="size-3 shrink-0 rounded-sm border border-foreground/20" style={{ background: c.color }} /> }] : [])]} />
                      </div>
                      <label className="flex flex-col gap-1 text-xs">Capital
                        <div className="flex gap-1">
                          <input aria-label="Capital name" placeholder={sel.capital !== undefined ? "Capital name" : "Placed automatically"} value={sel.capitalName ?? ""} maxLength={40}
                            onChange={(e) => edit(selected, { capitalName: e.target.value })} className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm" />
                          <Button size="sm" variant={tool === "capital" ? "default" : "outline"} aria-label="Place capital on the map" onClick={() => chooseTool("capital", "Tap this country's land to place its capital")}><Star /></Button>
                        </div>
                      </label>
                      <label className="flex flex-col gap-1 text-xs"><span className="flex justify-between">How warlike (computer)<span className="text-muted-foreground">{Math.round(sel.aggression * 100)}%</span></span>
                        <Slider aria-label="How warlike" value={[Math.round(sel.aggression * 100)]} min={0} max={100} step={5} onValueChange={([v]) => edit(selected, { aggression: v / 100 })} />
                      </label>
                      <LeaderEditor leaders={sel.leaders}
                        stirnerIn={map.countries.find((c, i) => i !== selected && c.leaders?.marshals?.some((m) => m.stirner))?.name ?? null}
                        onLive={(next) => edit(selected, { leaders: next })}
                        onCommit={(next) => mutate((m) => { m.countries[selected].leaders = next; })} />
                      <div className="grid grid-cols-2 gap-1">
                        <Button size="sm" variant={tool === "country" ? "default" : "outline"} onClick={() => chooseTool("country")}><Paintbrush />Paint</Button>
                        <Button size="sm" variant={tool === "fill" ? "default" : "outline"} onClick={() => chooseTool("fill")}><PaintBucket />Fill</Button>
                        {sel.colonyOf === undefined && <Button size="sm" variant="outline" onClick={() => newColony(selected)}><Plus />Add colony</Button>}
                        <Button size="sm" variant="outline" className="text-destructive" onClick={async () => {
                          const idx = selected;
                          if (!(await confirm({ title: `Delete ${sel.name}?`, description: "Its land becomes unclaimed. You can undo this.", confirmLabel: "Delete country", destructive: true }))) return;
                          if (idx !== selected) return;
                          mutate((m) => removeCountry(m, selected), true); setSelected(null); setLabelsRev((n) => n + 1);
                        }}><Trash2 />Delete</Button>
                      </div>
                    </section>
                  )}
                  {map.countries.length > 8 && (
                    <input aria-label="Search countries" placeholder="Search countries" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(60); }}
                      className="rounded-md border border-border bg-background px-2 py-1 text-sm" />
                  )}
                  <ul className="flex flex-col gap-0.5">
                    {order.slice(0, limit).map(({ idx, depth }) => {
                      const c = map.countries[idx];
                      return (
                        <li key={idx}>
                          <button type="button" onClick={() => setSelected(idx)} aria-pressed={idx === selected}
                            className={`flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-sm hover:bg-accent ${idx === selected ? "bg-accent ring-1 ring-primary" : ""}`}
                            style={{ paddingLeft: depth ? 22 : undefined }}>
                            <span className="inline-block size-3 shrink-0 rounded-sm border border-border" style={{ background: c.color }} />
                            <span className="min-w-0 flex-1 truncate">{depth ? "↳ " : ""}{c.name}</span>
                            <span className="text-[11px] tabular-nums text-muted-foreground">{counts[idx] ? `${((counts[idx] / landTotal) * 100).toFixed(1)}%` : "no land"}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {order.length > limit && <Button size="sm" variant="ghost" onClick={() => setLimit((n) => n + 120)}>Show more</Button>}
                  {!map.countries.length && <p className="text-xs text-muted-foreground">No countries yet. Tap “New country”, then paint it onto land.</p>}
                </div>
              ) : (
                <div className="flex flex-col gap-3 text-sm">
                  <label className="flex flex-col gap-1 text-xs">Start date
                    <input type="date" aria-label="Start date" value={map.startDate} onChange={(e) => { if (e.target.value) { map.startDate = e.target.value; setRevision((n) => n + 1); touch(); } }}
                      className="rounded-md border border-border bg-background px-2 py-1 text-sm" />
                  </label>
                  <label className="flex flex-col gap-1 text-xs"><span className="flex justify-between">Land needed to win<span className="text-muted-foreground">{Math.round(map.winShare * 100)}%</span></span>
                    <Slider aria-label="Land needed to win" value={[Math.round(map.winShare * 100)]} min={30} max={100} step={5} onValueChange={([v]) => { map.winShare = v / 100; setRevision((n) => n + 1); touch(); }} />
                  </label>
                  <dl className="grid grid-cols-2 gap-1 rounded-md border border-border p-2 text-xs">
                    <dt className="text-muted-foreground">Template</dt><dd>{map.template?.label ?? "Empty ocean"}</dd>
                    <dt className="text-muted-foreground">Countries</dt><dd>{counts.filter((n) => n > 0).length} with land</dd>
                    <dt className="text-muted-foreground">Colonies</dt><dd>{map.countries.filter((c) => c.colonyOf !== undefined).length}</dd>
                    <dt className="text-muted-foreground">Unclaimed</dt><dd>{(((landTotal - counts.reduce((a, b) => a + b, 0)) / landTotal) * 100).toFixed(0)}% of land</dd>
                  </dl>
                  <p className="text-[11px] text-muted-foreground">Unclaimed land can be taken by anyone. Colonies fight alongside the country they belong to until they are freed.</p>
                  <Button size="sm" variant="outline" onClick={exportFile}><Download />Download map file</Button>
                  <Button size="sm" variant="outline" onClick={openAnother}><FolderOpen />Open or start another map</Button>
                  <Button size="sm" onClick={play}><Play />Play this map</Button>
                </div>
              )}
            </div>
    </>
  );

  const secondary = TOOLS.filter((t) => !PRIMARY_TOOLS.has(t.id));
  const secondaryActive = !PRIMARY_TOOLS.has(tool);
  const showsCountry = tool === "country" || tool === "fill" || tool === "capital" || (tool === "land" && landJoins);
  const statusText = saved === "saved" ? "Saved" : saved === "saving" ? "Saving…" : "Unsaved";

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-background text-foreground">
      {confirmDialog}
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-1.5">
        <Button size="icon" variant="ghost" onClick={onClose} aria-label="Leave the studio" className="md:w-auto md:px-3"><ArrowLeft /><span className="hidden md:inline">Exit</span></Button>
        <input aria-label="Map name" value={map.name} maxLength={60} onChange={(e) => { map.name = e.target.value; setRevision((n) => n + 1); touch(); }}
          className="min-w-0 max-w-[14rem] flex-1 truncate rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-semibold hover:border-border focus:border-border" />
        <span className="hidden text-[11px] text-muted-foreground md:inline" role="status">{statusText}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <Button size="icon" variant="ghost" aria-label="Undo" disabled={!undoStack.current.length} onClick={undo}><Undo2 /></Button>
          <Button size="icon" variant="ghost" aria-label="Redo" disabled={!redoStack.current.length} onClick={redo}><Redo2 /></Button>
          <Button size="icon" variant="ghost" className="hidden md:inline-flex" aria-label={panel ? "Hide side panel" : "Show side panel"} onClick={() => setPanel((v) => !v)}>{panel ? <PanelRightClose /> : <PanelRightOpen />}</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label="More map options"><MoreVertical /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[90] w-56">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{statusText} in this browser</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => { setTab("map"); setSheet(true); setPanel(true); }}><Settings2 />Map settings</DropdownMenuItem>
              <DropdownMenuItem onSelect={exportFile}><Download />Download map file</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void openAnother()}><FolderOpen />Open or start another map</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" onClick={play} className="ml-0.5"><Play />Play</Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Tools" className="hidden w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border py-1.5 md:flex">
          {TOOLS.map((t) => (
            <Button key={t.id} size="icon" variant={tool === t.id ? "default" : "ghost"} aria-label={t.label} title={`${t.label} — ${t.tip}`} aria-pressed={tool === t.id}
              onClick={() => chooseTool(t.id)}><t.icon /></Button>
          ))}
        </nav>
        <main className="relative min-w-0 flex-1 overflow-hidden">
          <StudioCanvas map={map} ground={loaded.ground} revision={revision} labelsRev={labelsRev} tool={tool} brushSize={brushSize} selected={selected} landJoins={landJoins} allied={tab === "alliances"}
            onStroke={onStroke} onSelect={(i) => { setSelected(i); if (i !== null) setTab("countries"); }} onHint={setHint}
            onCapital={(c, cell) => { mutate((m) => { m.countries[c].capital = cell; }); setSelected(c); setHint(`Capital of ${map.countries[c].name} placed`); }} />
          <div className="pointer-events-none absolute inset-x-2 top-2 flex flex-col items-start gap-1.5">
            <div className="hud-panel pointer-events-auto flex max-w-full items-center gap-1.5 py-1 pl-2 pr-1 text-xs">
              <activeTool.icon className="size-3.5 shrink-0" aria-label={activeTool.label} />
              <span className="hidden font-medium sm:inline">{activeTool.label}</span>
              {showsCountry && (
                <button type="button" onClick={() => { setTab("countries"); setSheet(true); setPanel(true); }} aria-label="Selected country, open the countries list"
                  className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-muted-foreground hover:bg-accent">
                  {sel ? <><span className="inline-block size-2.5 shrink-0 rounded-sm border border-border" style={{ background: sel.color }} /><span className="max-w-[8.5rem] truncate text-foreground">{sel.name}</span></> : "Pick a country"}
                </button>
              )}
              {BRUSH_TOOLS.has(tool) && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" aria-label={`Brush size ${brushSize}, change`} className="flex items-center gap-0.5 rounded-full border border-border px-1.5 py-0.5 tabular-nums hover:bg-accent">
                      <span className="inline-block rounded-full bg-foreground" style={{ width: 4 + Math.min(10, brushSize / 4), height: 4 + Math.min(10, brushSize / 4) }} />{brushSize}<ChevronDown className="size-3" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="z-[90] flex w-56 flex-col gap-3 p-3 text-xs">
                    <label className="flex flex-col gap-2"><span className="flex justify-between">Brush size<span className="tabular-nums text-muted-foreground">{brushSize}</span></span>
                      <Slider aria-label="Brush size" value={[brushSize]} min={1} max={40} step={1} onValueChange={([v]) => setBrushSize(v)} />
                    </label>
                    {tool === "land" && (
                      <label className="flex items-center justify-between gap-2">New land joins the selected country<Switch checked={landJoins} onCheckedChange={setLandJoins} aria-label="New land joins the selected country" /></label>
                    )}
                  </PopoverContent>
                </Popover>
              )}
            </div>
            {hint && <div role="status" className="hud-panel max-w-full px-2.5 py-1 text-xs">{hint}</div>}
          </div>
          {isMobile && (
            <section aria-label="Countries and map settings" aria-hidden={!sheet}
              className={`absolute inset-x-0 bottom-0 z-10 flex max-h-[65%] flex-col rounded-t-xl border-t border-border bg-background shadow-2xl transition-transform duration-200 ${sheet ? "translate-y-0" : "pointer-events-none translate-y-full"}`}>
              <button type="button" onClick={() => setSheet(false)} aria-label="Close the panel" className="flex shrink-0 justify-center py-2">
                <span className="h-1 w-10 rounded-full bg-muted-foreground/40" />
              </button>
              {sheet && panelBody}
            </section>
          )}
        </main>
        {panel && !isMobile && (
          <aside className="hidden w-[17rem] shrink-0 flex-col border-l border-border md:flex">
            {panelBody}
          </aside>
        )}
      </div>
      {isMobile && (
        <nav aria-label="Tools" className="flex h-14 shrink-0 items-stretch gap-0.5 border-t border-border bg-background px-1 pb-[env(safe-area-inset-bottom)]">
          {TOOLS.filter((t) => PRIMARY_TOOLS.has(t.id)).map((t) => (
            <button key={t.id} type="button" aria-label={t.label} aria-pressed={tool === t.id} onClick={() => chooseTool(t.id)}
              className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-[10px] ${tool === t.id ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
              <t.icon className="size-5" />{SHORT_LABEL[t.id]}
            </button>
          ))}
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" aria-label="More tools" aria-pressed={secondaryActive}
                className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-[10px] ${secondaryActive ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
                {secondaryActive ? <activeTool.icon className="size-5" /> : <MoreHorizontal className="size-5" />}More
              </button>
            </PopoverTrigger>
            <PopoverContent side="top" align="end" className="z-[90] grid w-60 grid-cols-2 gap-1 p-1.5">
              {secondary.map((t) => (
                <Button key={t.id} size="sm" variant={tool === t.id ? "default" : "ghost"} className="h-11 justify-start" aria-pressed={tool === t.id} onClick={() => chooseTool(t.id)}>
                  <t.icon />{t.label}
                </Button>
              ))}
            </PopoverContent>
          </Popover>
          <button type="button" aria-label={sheet ? "Hide countries" : "Show countries"} aria-pressed={sheet} onClick={() => { if (!sheet) setTab("countries"); setSheet((v) => !v); }}
            className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-[10px] ${sheet ? "bg-accent text-foreground" : "text-muted-foreground"}`}>
            {sel ? <span className="size-5 rounded border border-border" style={{ background: sel.color }} /> : <Users className="size-5" />}Countries
          </button>
        </nav>
      )}
      {flagEdit && flagTarget && (flagEdit.mode === "design" ? (
        <FlagCreator title={`Design a flag for ${flagTarget.name}`}
          initial={flagTarget.flagDesign ?? defaultDesign(flagTarget.color)}
          onCancel={() => setFlagEdit(null)}
          onSave={(d) => { setFlag({ flagDesign: d }); setFlagEdit(null); }} />
      ) : (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-background/80 p-3 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Choose a flag" className="hud-panel flex max-h-[94dvh] w-[26rem] max-w-full flex-col gap-2 overflow-hidden p-3">
            <h2 className="text-base font-semibold">Choose a flag for {flagTarget.name}</h2>
            <FlagPicker current={flagTarget.flagPick} onCancel={() => setFlagEdit(null)}
              onUpload={(image) => { setFlag({ flagDesign: imageFlagDesign(image) }); setFlagEdit(null); }}
              onPick={(asset) => { setFlag({ flagPick: asset }); setFlagEdit(null); }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function TemplateScreen({ busy, hint, onClose, onOpen, onTemplate }: {
  busy: string | null; hint: string | null; onClose: () => void; onOpen: (m: CustomMapData) => void; onTemplate: (def: TemplateDef, keep: boolean) => void;
}) {
  const [maps, setMaps] = useState<CustomMapData[] | null>(null);
  const [keep, setKeep] = useState(true);
  const [scenarioId, setScenarioId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [confirm, confirmDialog] = useConfirm();
  const refresh = () => listMaps().then(setMaps).catch(() => setMaps([]));
  useEffect(() => { void refresh(); }, []);
  return (
    <div className="fixed inset-0 z-[80] flex flex-col overflow-y-auto bg-background text-foreground">
      {confirmDialog}
      <header className="sticky top-0 z-10 flex h-11 shrink-0 items-center gap-2 border-b border-border bg-background px-2">
        <Button size="sm" variant="ghost" onClick={onClose}><ArrowLeft />Back to game</Button>
        <h1 className="text-base font-semibold">Map studio</h1>
      </header>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4">
        {busy && <div role="status" className="hud-panel px-3 py-2 text-sm">{busy}…</div>}
        {(hint || error) && <div role="alert" className="hud-panel px-3 py-2 text-sm text-destructive">{error ?? hint}</div>}
        {!!maps?.length && (
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">Your maps</h2>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {maps.map((m) => (
                <li key={m.id} className="flex items-center gap-2 rounded-md border border-border p-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{m.name || "Untitled map"}</p>
                    <p className="text-[11px] text-muted-foreground">{m.countries.length} countries · {new Date(m.updated).toLocaleDateString()}</p>
                  </div>
                  <Button size="sm" disabled={!!busy} onClick={() => onOpen(m)}>Edit</Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${m.name}`} onClick={async () => { if (await confirm({ title: `Delete “${m.name || "Untitled map"}”?`, description: "This map is removed from this device for good.", confirmLabel: "Delete map", destructive: true })) { await deleteMap(m.id); void refresh(); } }}><Trash2 /></Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Start a new map</h2>
            <label className="flex items-center gap-2 text-xs"><Switch checked={keep} onCheckedChange={setKeep} aria-label="Keep the template's countries" />Keep the template's countries</label>
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {REGION_TEMPLATES.map((t) => (
              <Button key={t.id} variant="outline" disabled={!!busy} className="h-auto justify-start py-2.5" onClick={() => onTemplate(t, keep)}>
                <Globe2 />{t.label}
              </Button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">Templates give you real coastlines. Switch off “Keep the template's countries” to start with empty land and draw every border yourself.</p>
        </section>
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Start from a scenario</h2>
          <div className="flex gap-2">
            <ChoiceSelect label="Scenario to start from" placeholder="Choose a scenario…" value={scenarioId} onChange={setScenarioId} className="flex-1"
              options={SCENARIO_TEMPLATES.map((t) => ({ value: t.id, label: t.label }))} />
            <Button disabled={!scenarioId || !!busy} onClick={() => { const t = SCENARIO_TEMPLATES.find((x) => x.id === scenarioId); if (t) onTemplate(t, keep); }}>Start</Button>
          </div>
        </section>
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Open a map file</h2>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" aria-label="Map file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try { const m = importCustomMap(await f.text()); await saveMap(m); onOpen(m); }
              catch (err) { setError(err instanceof Error ? err.message : "That file could not be opened"); }
            }} />
          <Button variant="outline" className="self-start" onClick={() => fileRef.current?.click()}><Upload />Open a .landgrab.json file</Button>
        </section>
      </div>
    </div>
  );
}
