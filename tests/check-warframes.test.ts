/**
 * The Warframe cross-check against DE's Public Export (tools/check-warframes.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWarframes, type ExportWarframe } from '../tools/check-warframes.ts';
import type { WarframeData } from '../src/types.ts';

const frame = (name: string, more: Partial<WarframeData> = {}): WarframeData =>
  ({ id: name, name, health: 270, shield: 455, armor: 240, energy: 100, sprintSpeed: 0.95, abilities: ['Rhino Charge', 'Roar'], ...more });
const exported = (name: string, more: Partial<ExportWarframe> = {}): ExportWarframe => ({
  name, productCategory: 'Suits', health: 270, shield: 455, armor: 240, power: 100, sprintSpeed: 0.94999999,
  abilities: [{ abilityName: 'Rhino Charge' }, { abilityName: 'Roar' }], ...more,
});

void test('cross-check: equal figures and abilities agree; the export calls energy "power" and rounds sprint speed its own way', () => {
  assert.deepEqual(compareWarframes([frame('Rhino')], [exported('Rhino')]), { same: 1, different: [], notInExport: [], notInSnapshot: [] });
});

void test('cross-check: a differing figure is named with both values', () => {
  const report = compareWarframes([frame('Rhino', { health: 300, energy: 150 })], [exported('Rhino')]);
  assert.deepEqual(report.different, ['Rhino: health 300 (export 270); energy 150 (export 100)']);
  assert.equal(report.same, 0);
});

void test('cross-check: an ability the snapshot lacks is reported, in any letter case', () => {
  const report = compareWarframes([frame('Rhino', { abilities: ['rhino charge'] })], [exported('Rhino')]);
  assert.deepEqual(report.different, ['Rhino: abilities missing: Roar']);
});

void test('cross-check: frames only one side has are listed; Archwings and the Helminth are no missing Warframes', () => {
  const report = compareWarframes([frame('Rhino'), frame('Nobody'), frame('Helminth')], [exported('Rhino'), exported('Newcomer'), exported('<ARCHWING> Amesha', { productCategory: 'SpaceSuits' })]);
  assert.deepEqual([report.notInExport, report.notInSnapshot], [['Nobody'], ['Newcomer']]);
});
