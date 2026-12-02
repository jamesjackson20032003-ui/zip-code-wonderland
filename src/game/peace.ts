// Sparse occupation history; no land scans during the clock or rendering.
import { capOf, currentWars, endWar, godWarLocked, isAtWar, msg, type GameState } from "./state";
import { emitEvent } from "./events";
import { markFlowChange } from "./flow";
import { transferPopulation } from "./demographics";
import { liberatePuppet, makePuppet } from "./warfare";

export const peaceKey = (a: number, b: number) => Math.min(a, b) * 4096 + Math.max(a, b);
export interface PeaceWar { land: Record<number, number>; casualties: Record<number, number>; owners: Map<number, number> }
export interface Reparation { from: number; to: number; until: number }
export const PEACE_DAYS = 300;
export const PEACE_TERMS = ["land", "reparations", "demilitarize", "liberate", "puppet"] as const;
export type PeaceTerm = typeof PEACE_TERMS[number];
export const TERM_LABELS: Record<PeaceTerm, string> = { land: "Annex occupied land", reparations: "War reparations", demilitarize: "Demilitarization & truce", liberate: "Release puppets & break alliances", puppet: "Complete subjugation" };

export function rememberWar(s: GameState, a: number, b: number): PeaceWar {
  const wars = s.peaceWars ??= new Map();
  const key = peaceKey(a, b), old = wars.get(key);
  if (old) return old;
  const war: PeaceWar = { land: { [a]: s.empires[a]?.cells ?? 0, [b]: s.empires[b]?.cells ?? 0 }, casualties: { [a]: s.empires[a]?.militaryCasualties ?? 0, [b]: s.empires[b]?.militaryCasualties ?? 0 }, owners: new Map() };
  wars.set(key, war);
  return war;
}

export function rememberOccupation(s: GameState, cell: number, from: number, to: number) {
  if (from < 0 || to < 0 || !isAtWar(s, from, to)) return;
  const war = rememberWar(s, from, to);
  if (!war.owners.has(cell)) war.owners.set(cell, from);
}

export function peaceScore(s: GameState, victor: number, loser: number) {
  const war = s.peaceWars?.get(peaceKey(victor, loser));
  let occupied = 0;
  for (const [cell, owner] of war?.owners ?? []) if (owner === loser && s.owner[cell] === victor) occupied++;
  const land = Math.min(50, 50 * occupied / Math.max(1, war?.land[loser] ?? s.peakCells[loser] ?? 1));
  const capital = s.capital[loser];
  const capitalPoints = capital !== undefined && capital >= 0 && s.owner[capital] === victor ? 40 : 0;
  // National casualty deltas since this war opened; not lifetime totals.
  const ownLoss = Math.max(0, (s.empires[victor]?.militaryCasualties ?? 0) - (war?.casualties[victor] ?? 0));
  const enemyLoss = Math.max(0, (s.empires[loser]?.militaryCasualties ?? 0) - (war?.casualties[loser] ?? 0));
  const casualties = enemyLoss > ownLoss ? Math.min(10, 10 * (enemyLoss - ownLoss) / Math.max(1, enemyLoss)) : 0;
  return { score: Math.min(100, Math.floor(land + capitalPoints + casualties)), occupied, land: Math.floor(land), capital: capitalPoints, casualties: Math.floor(casualties) };
}

export function offerPeaceConference(s: GameState, loser: number, victor: number): boolean {
  if (!s.empires[victor]?.isPlayer || !isAtWar(s, victor, loser) || godWarLocked(s, victor, loser) || s.overlord?.has(loser)) return false;
  if (s.pendingTreaty) return true;
  if (peaceScore(s, victor, loser).score <= 0) return false;
  s.pendingTreaty = { victor, loser };
  const text = `${s.empires[loser]?.name} sues for peace`;
  msg(s, text); emitEvent(s, "proposal", "Peace conference offered", text, [loser, victor]);
  return true;
}

export function termCost(term: PeaceTerm, occupied: number, landPoints: number): number {
  if (term === "land") return occupied > 0 ? Math.min(40, 20 + Math.floor(landPoints * 0.4)) : 20;
  return { reparations: 15, demilitarize: 10, liberate: 20, puppet: 70 }[term];
}

/** Remove old diplomatic links, including custom-map faction membership. */
export function clearCountryTreaties(s: GameState, id: number) {
  for (const set of [s.allies, s.naps, s.defensivePacts]) for (const key of set) if (Math.floor(key / 4096) === id || key % 4096 === id) set.delete(key);
  const country = s.empires[id];
  if (country) for (const bloc of s.blocs ?? []) bloc.members.delete(country);
  s.proposals?.delete(id);
  s.proposalCooldowns?.delete(id);
}

export function resetPuppetDiplomacy(s: GameState, id: number) {
  for (const [a, b] of currentWars(s)) if (a === id || b === id) {
    endWar(s, a, b);
    s.godWarUntil?.delete(peaceKey(a, b));
    (s.truces ??= new Map()).set(peaceKey(a, b), s.tick + PEACE_DAYS);
  }
  clearCountryTreaties(s, id);
  s.reparations = s.reparations?.filter((r) => r.from !== id && r.to !== id) ?? [];
  if (s.pendingTreaty?.loser === id || s.pendingTreaty?.victor === id) delete s.pendingTreaty;
}

function returnOccupiedLand(s: GameState, a: number, b: number, keep: boolean) {
  const war = s.peaceWars?.get(peaceKey(a, b));
  for (const [cell, original] of war?.owners ?? []) {
    const current = s.owner[cell];
    if (current !== a && current !== b || current === original || (keep && current === a && original === b)) continue;
    const old = current === undefined ? undefined : s.empires[current], owner = s.empires[original];
    if (!old || !owner?.alive) continue;
    old.cells--; owner.cells++;
    transferPopulation(s, cell, current ?? -1, original);
    s.owner[cell] = original;
    const town = s.towns?.[s.townAt?.[cell] ?? -1];
    if (town) town.owner = original;
    s.siegeProgress[cell] = 0; s.siegeAttacker[cell] = -1;
    markFlowChange(s, cell);
  }
}

export function signPeace(s: GameState, victor: number, loser: number, terms: PeaceTerm[]): string {
  if (!s.empires[victor]?.alive || !s.empires[loser]?.alive || victor === loser || !isAtWar(s, victor, loser)) return "That war has ended";
  if (s.overlord?.has(victor) || s.overlord?.has(loser)) return "Puppets follow their overlord";
  if (godWarLocked(s, victor, loser)) return "This forced war cannot end yet";
  if (s.empires[loser]?.isPlayer && terms.length > 0) return "Player countries must agree to white peace";
  const demands = [...new Set(terms)];
  const score = peaceScore(s, victor, loser);
  if (demands.includes("land") && !score.occupied) return "No occupied land to annex";
  if (demands.includes("puppet") && demands.length > 1) return "Subjugation is a separate settlement";
  const cost = demands.reduce((n, t) => n + termCost(t, score.occupied, score.land), 0);
  if (cost > score.score) return "Not enough war score";
  returnOccupiedLand(s, victor, loser, demands.includes("land"));
  endWar(s, victor, loser);
  (s.truces ??= new Map()).set(peaceKey(victor, loser), s.tick + PEACE_DAYS);
  if (demands.includes("liberate")) {
    for (const [p, lord] of [...s.overlord ?? []]) if (lord === loser) liberatePuppet(s, p);
    clearCountryTreaties(s, loser);
  }
  if (demands.includes("reparations")) {
    const reparations = s.reparations ??= [];
    reparations.push({ from: loser, to: victor, until: s.tick + PEACE_DAYS });
  }
  if (demands.includes("demilitarize")) {
    const country = s.empires[loser];
    if (country) { country.demilitarizedUntil = s.tick + PEACE_DAYS; country.troopCapFactor = 0.5; country.troops = Math.min(country.troops, capOf(country)); }
  }
  if (demands.includes("puppet")) makePuppet(s, victor, loser);
  if (s.pendingTreaty?.victor === victor && s.pendingTreaty.loser === loser) delete s.pendingTreaty;
  s.flow.revision++;
  const text = `${s.empires[victor]?.name} and ${s.empires[loser]?.name} sign ${demands.length ? "a peace treaty" : "white peace"} — 300-day truce`;
  msg(s, text); emitEvent(s, "peace", "Peace conference concluded", text, [victor, loser]);
  return text;
}

export function recruitmentReparations(s: GameState, id: number, gain: number): number {
  let paid = 0;
  for (const r of s.reparations ?? []) if (r.from === id && r.until >= s.tick && s.empires[r.to]?.alive) {
    const amount = Math.min(gain - paid, gain * 0.2), recipient = s.empires[r.to];
    if (recipient) { recipient.troops = Math.min(capOf(recipient), recipient.troops + amount); paid += amount; }
  }
  return gain - paid;
}