import { nukePrice } from "@/game/missiles";
import { describe,it,expect } from 'vitest';
import { canStart, MAX_PLAYERS, applyAction, startWorld, readRules } from './rules';
import { encode, decode } from './codec';
import { createGame } from '@/game/state';
import { ATLANTIC } from '@/game/scenarios';
import { flagLibrary } from '@/game/flags';
import type { Terrain } from '@/game/terrain';
function world(){ const n=100; const t={w:10,h:10,terrain:new Uint8Array(n).fill(1),waterDist:new Uint16Array(n),landDist:new Uint16Array(n),river:new Uint8Array(n),ford:new Uint8Array(n),riverWide:new Uint8Array(n),continent:new Int32Array(n),continents:[{id:0,size:n}],shore:new Uint8Array(n),landCount:n,initialOwner:Int16Array.from({length:n},(_,i)=>i<50?0:1)} satisfies Terrain;return createGame(t,ATLANTIC); }
describe('private multiplayer rules',()=>{
 it('allows 1–10 ready players, not 11',()=>{const rows=(n:number)=>Array.from({length:n},(_,country_id)=>({country_id,ready:true})); expect(MAX_PLAYERS).toBe(10);expect(canStart(rows(1))).toBe(true);expect(canStart(rows(10))).toBe(true);expect(canStart(rows(11))).toBe(false);});
 it('requires unique countries and every player ready',()=>{expect(canStart([{country_id:0,ready:true},{country_id:0,ready:true}])).toBe(false);expect(canStart([{country_id:0,ready:true},{country_id:1,ready:false}])).toBe(false);});
 it('marks both humans and keeps AI countries computer-run',()=>{const s=world();startWorld(s,[0,1]);expect(s.empires[0].isPlayer).toBe(true);expect(s.empires[1].isPlayer).toBe(true);expect(s.empires[2].isPlayer).toBe(false);expect(s.godMode).toBe(false);});
 it('uses initialized Tokens combat for multiplayer',()=>{const s=world();startWorld(s,[0,1]);expect(s.combatMode).toBe('tokens');expect(s.tokens).toBeDefined();});
 it('orders only the authenticated peer country, ignoring a forged country ID',()=>{const s=world();startWorld(s,[0,1]);s.empires[1].troops=1000;applyAction(s,1,{type:'attack',cell:20,share:0.25,country:0});expect(s.offensives[0]?.from).toBe(1);expect(s.offensives[0]?.target).toBe(0);});
 it('rejects orders for computer countries and invalid locations',()=>{const s=world();startWorld(s,[0,1]);expect(applyAction(s,2,{type:'expand'})).toBe('Order unavailable');expect(applyAction(s,1,{type:'attack',cell:100})).toBe('Invalid location');expect(s.offensives).toHaveLength(0);});
 it('preserves typed map arrays, sets and treaty maps through compression',()=>{const x={owner:new Int16Array([-1,0,1]),wars:new Map([[1,20]]),allies:new Set([7])};const y=decode<typeof x>(encode(x));expect(y.owner).toEqual(x.owner);expect(y.wars.get(1)).toBe(20);expect(y.allies.has(7)).toBe(true);});
});
import { describe as d2, it as i2, expect as e2 } from 'vitest';
d2('host rules',()=>{i2('refuses missile orders when the host turned missiles off',()=>{const s=world();startWorld(s,[0,1],{rebellions:false,chaos:false,missiles:false});e2(s.culturesOn).toBe(false);e2(applyAction(s,0,{type:'silo'})).toBe('Missiles are off in this game');e2(applyAction(s,0,{type:'nuke',cell:60})).toBe('Missiles are off in this game');});});
d2('lobby game settings',()=>{
 i2('scales every country\'s starting troops by the host setting',()=>{const a=world(),b=world();const base=b.empires[2].troops;startWorld(b,[0,1],{rebellions:true,chaos:false,missiles:true,troops:2});startWorld(a,[0,1]);e2(b.empires[2].troops).toBeCloseTo(base*2);e2(a.empires[2].troops).toBeCloseTo(base);});
 i2('applies the host combat engine',()=>{const s=world();startWorld(s,[0,1],{rebellions:true,chaos:false,missiles:true,combat:'fronts'});e2(s.combatMode).toBe('fronts');});
 i2('ignores tampered stored settings',()=>{const r=readRules({troops:50,combat:'nukes',chaos:'yes'});e2(r.troops).toBe(1);e2(r.combat).toBe('tokens');e2(r.chaos).toBe(false);});
 i2('validates host game speed choices',()=>{e2(readRules({speed:1.5}).speed).toBe(1.5);e2(readRules({speed:2}).speed).toBe(2);e2(readRules({speed:8}).speed).toBe(1);});
 i2('updates a player country flag when valid and rejects unknown flags',()=>{const s=world();startWorld(s,[0,1]);const valid=flagLibrary()[0]?.id??'';e2(valid).not.toBe('');e2(applyAction(s,1,{type:'flag',flagPick:'not-a-real-flag'})).toBe('Flag unavailable');e2(applyAction(s,1,{type:'flag',flagPick:valid})).toBe('Flag updated');e2(s.empires[1].flagPick).toBe(valid);});
 i2('sets reserve only for the ordering country',()=>{const s=world();startWorld(s,[0,1]);applyAction(s,1,{type:'reserve',value:0.3});e2(s.empires[1].reserveShare).toBeCloseTo(0.3);e2(s.empires[0].reserveShare).not.toBeCloseTo(0.3);});
 i2('host-validates nuclear orders and charges 3M only to the ordering country while Tools /nuke stays free',()=>{const s=world();startWorld(s,[0,1]);s.empires[1].cells=1000;s.empires[1].troops=5000;const price=nukePrice(s,1),other=s.empires[0].troops;e2(price).toBe(3000);e2(applyAction(s,1,{type:'nuke',cell:10})).toBe('Nuke launched');e2(s.empires[1].troops).toBe(2000);e2(s.empires[0].troops).toBe(other);e2(s.missiles?.inFlight[0]?.kind).toBe('nuke');s.empires[1].troops=0;e2(applyAction(s,1,{type:'tools',command:'/nuke 0'})).toBe('Nuclear missile launched.');e2(s.empires[1].troops).toBe(0);});
 i2('applies shared Tools world commands for guests and blocks solo-only commands',()=>{const s=world();startWorld(s,[0,1]);s.empires[1].name='Guestland';const before=s.empires[1].troops;e2(applyAction(s,1,{type:'tools',command:'/troops 25k'})).toContain('25,100');e2(s.empires[1].troops).toBe(before+25000);e2(applyAction(s,1,{type:'tools',command:'/speed 8'})).toContain('solo-only');});
 i2('enforces the host missile rule through Tools too',()=>{const s=world();startWorld(s,[0,1],{rebellions:true,chaos:false,missiles:false});e2(applyAction(s,1,{type:'tools',command:'/nuke 0'})).toBe('Missiles are off in this game');});
});
