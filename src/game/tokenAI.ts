import { CONFIG } from "./config";
import { toolsAiFrozen } from "./extraDevCommands";
import { flowNeighbors, flowPassable } from "./flow";
import type { GameState, Offensive } from "./state";
import { splitDivision, tokenDefense } from "./tokens";

type Kind = "aggressive" | "cautious" | "opportunist";
interface Sector { cells: number[]; center: number; score: number }

const dist = (s: GameState, a: number, b: number) => Math.abs(a % s.t.w - b % s.t.w) + Math.abs(Math.floor(a / s.t.w) - Math.floor(b / s.t.w));

export function aiKind(s: GameState, empire: number): Kind {
  const a = s.empires[empire]?.personality.aggression ?? 0.5;
  return a > 0.6 ? "aggressive" : a < 0.35 ? "cautious" : "opportunist";
}

/** Score front sectors by local enemy strength and terrain; lower = weaker. */
export function scoreSectors(s: GameState, o: Offensive): Sector[] {
  const border: number[] = [], enemy: number[] = [];
  for (let k = 0; k < s.flow.count; k++) {
    const c = s.flow.border[k];
    if (s.owner[c] !== o.from) continue;
    const n = flowNeighbors(s, c).find((x) => flowPassable(s, x) && s.owner[x] === o.target);
    if (n !== undefined) { border.push(c); enemy.push(n); }
  }
  if (border.length < 3) return [];
  const xs = border.map((c) => c % s.t.w), ys = border.map((c) => Math.floor(c / s.t.w));
  const wide = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
  const idx = border.map((_, i) => i).sort((a, b) => wide ? xs[a] - xs[b] : ys[a] - ys[b]);
  const n = Math.min(4, Math.max(1, Math.floor(border.length / 3)));
  const units = s.tokens?.divisions ?? [], pickets = s.tokens?.garrisons ?? [];
  const sectors: Sector[] = [];
  for (let k = 0; k < n; k++) {
    const part = idx.slice(Math.floor(k * idx.length / n), Math.floor((k + 1) * idx.length / n));
    const center = border[part[Math.floor(part.length / 2)]];
    const r = CONFIG.tokens.battleRadius * 2;
    let foe = 0;
    for (const d of units) if (d.empire === o.target && dist(s, d.cell, center) <= r) foe += d.strength;
    for (const g of pickets) if (g.empire === o.target && dist(s, g.cell, center) <= r) foe += g.strength;
    let def = 0;
    for (const i of part) def += tokenDefense(s, enemy[i]);
    def /= part.length;
    // Nearby enemy cities make a sector worth hitting.
    let city = 0;
    const cx = center % s.t.w, cy = Math.floor(center / s.t.w);
    for (let y = Math.max(0, cy - 8); y <= Math.min(s.t.h - 1, cy + 8) && !city; y++)
      for (let x = Math.max(0, cx - 8); x <= Math.min(s.t.w - 1, cx + 8); x++) {
        const c = y * s.t.w + x;
        if (s.owner[c] === o.target && (s.capitalAt[c] >= 0 || s.importantAt[c] >= 0)) { city = 0.5; break; }
      }
    sectors.push({ cells: part.map((i) => border[i]), center, score: (foe + 100) * def / (1 + city) });
  }
  return sectors;
}

function command(s: GameState, o: Offensive, random: () => number) {
  const e = s.empires[o.from], kind = aiKind(s, o.from);
  const units = (s.tokens?.divisions ?? []).filter((d) => d.army === o.id);
  // Keep at least three real divisions' worth of troops on the front when the reserve allows.
  const need = CONFIG.tokens.minPerFront * CONFIG.tokens.troopsPerDivision * 0.8;
  if (o.troops < need && e.troops > 0) {
    const give = Math.min(e.troops * (kind === "cautious" ? 0.3 : 0.5), need - o.troops);
    e.troops -= give; o.troops += give;
  }
  // Defend home: divisions near a threatened capital turn back to cover it.
  const cap = s.capital[o.from];
  if (cap >= 0 && s.owner[cap] === o.from && (s.tokens?.divisions ?? []).some((d) => d.empire !== o.from && d.army !== o.id && dist(s, d.cell, cap) <= 10)) {
    for (const d of [...units].sort((a, b) => dist(s, a.cell, cap) - dist(s, b.cell, cap)).slice(0, 2)) d.target = cap;
    const relief = e.troops * 0.2; e.troops -= relief; o.troops += relief;
    return;
  }
  const sectors = scoreSectors(s, o);
  if (!sectors.length) return;
  const ranked = [...sectors].sort((a, b) => a.score - b.score), main = ranked[0];
  const enemyTotal = sectors.reduce((n, x) => n + x.score, 0) / sectors.length;
  const ratio = o.troops / Math.max(1, enemyTotal);
  const readiness = units.length ? units.reduce((n, d) => n + d.readiness, 0) / units.length : 1;
  if (ratio < (kind === "cautious" ? 0.7 : 0.45) && readiness < 0.6) o.order = "hold";
  else o.order = "advance";
  o.focus = { x: main.center % s.t.w + 0.5, y: Math.floor(main.center / s.t.w) + 0.5 };
  // Main push with ~60%, the rest pin other sectors; humans rarely reshuffle everything.
  const pin = Math.round(units.length * (1 - CONFIG.tokens.aiMainShare));
  const byDistance = [...units].sort((a, b) => dist(s, b.cell, main.center) - dist(s, a.cell, main.center));
  byDistance.forEach((d, i) => {
    if (d.target >= 0 && random() > 0.25) return;
    const sector = i < pin && ranked.length > 1 ? ranked[1 + (i % (ranked.length - 1))] : main;
    d.target = sector === main ? -1 : sector.center;
  });
  // Opportunists love splitting a strong division to exploit two gaps at once.
  if (ranked.length > 1 && units.length < CONFIG.tokens.maxPerArmy && random() < CONFIG.tokens.aiSplitChance * (kind === "opportunist" ? 2 : 1)) {
    const big = [...units].sort((a, b) => b.strength - a.strength)[0];
    const halves = big && splitDivision(s, big.id);
    if (halves) { halves[0].target = main.center; halves[1].target = ranked[1].center; }
  }
}

/** Human-like commanders for AI armies in Tokens mode: periodic, delayed and sometimes wrong. */
export function tokenAI(s: GameState, random: () => number) {
  const state = s.tokens;
  if (!state) return;
  const next = state.aiNext ??= {};
  for (const o of s.offensives) {
    const e = s.empires[o.from];
    if (!e?.alive || e.isPlayer || toolsAiFrozen(s, e) || o.target < 0) continue;
    if ((next[o.id] ?? 0) > s.tick) continue;
    next[o.id] = s.tick + CONFIG.tokens.aiThinkTicks + Math.floor(random() * CONFIG.tokens.aiThinkJitter);
    if (random() < CONFIG.tokens.aiMistake) continue;
    command(s, o, random);
  }
}
