import assert from 'node:assert/strict';
import test from 'node:test';
import {liveRhythmLevel, vocalEnvelope} from '../web/app/sing-rhythm.js';
import {drawKaraokeChart} from '../web/app/sing-chart.js';

const silence = length => Array(length).fill(0);
const phrase = () => [...silence(20), .03, .1, .18, .2, .18, .12, .06, .02, ...silence(15), .02, .08, .16, .18, .14, .06, .01, ...silence(20)];

test('静音与无效数据保持空白，帧数量不变', () => {
  for (const input of [[], silence(100), [NaN, Infinity, -1], Array(100).fill(.00001)])
    assert.deepEqual(vocalEnvelope(input), silence(input.length));
  for (const step of [0, -1, NaN, Infinity]) assert.deepEqual(vocalEnvelope(phrase(), step), []);
});

test('持续长音保留连续波团，衰减尾音收回零线', () => {
  const sustained = [...silence(20), ...Array.from({length:100}, (_, i) => .2 + .008 * Math.sin(i)),
    ...Array.from({length:40}, (_, i) => .2 * Math.exp(-i / 8)), ...silence(20)];
  const envelope = vocalEnvelope(sustained);
  assert.ok(envelope.slice(25, 115).every(x => x > .5));
  assert.ok(envelope.slice(150).every(x => x === 0));
});

test('两次发声形成连续波团，保留中间停顿和高低变化', () => {
  const envelope = vocalEnvelope(phrase());
  assert.ok(envelope[23] > envelope[21]);
  assert.ok(envelope[24] > envelope[26]);
  assert.ok(envelope.slice(31, 39).every(x => x === 0));
  assert.ok(envelope[46] > .2);
});

test('音量整体缩小后，正常可听范围内的形状保持稳定', () => {
  const loud = vocalEnvelope(phrase());
  const quiet = vocalEnvelope(phrase().map(x => x * .05));
  loud.forEach((value, i) => assert.ok(Math.abs(value - quiet[i]) < 1e-8));
});

test('已有音高辅助屏蔽无声段残留，保留发声边缘', () => {
  const samples = Array.from({length:200}, (_, i) => i >= 80 && i < 100 ? 220 : 0);
  const envelope = vocalEnvelope(Array(200).fill(.15), .05, {samples, hop:.05});
  assert.ok(envelope.slice(0, 75).every(x => x === 0));
  assert.ok(envelope.slice(84, 96).every(x => x > .5));
  assert.ok(envelope.slice(105).every(x => x === 0));
  assert.ok(envelope[79] > 0);
});

test('输出有界、可复现，不修改音量和音高源数据', () => {
  const rms = Object.freeze(phrase());
  const pitch = Object.freeze({hop:.05,samples:Object.freeze(rms.map(x => x > .01 ? 220 : 0))});
  const envelope = vocalEnvelope(rms, .05, pitch);
  assert.equal(envelope.length, rms.length);
  assert.ok(envelope.every(x => Number.isFinite(x) && x >= 0 && x <= 1));
  assert.deepEqual(vocalEnvelope(rms, .05, pitch), envelope);
});

test('本人节奏波形显示较轻的声音并保留强弱差', () => {
  for (const level of [undefined, NaN, -1, 0, .0003]) assert.equal(liveRhythmLevel(level), 0);
  const quiet = liveRhythmLevel(.003);
  const stronger = liveRhythmLevel(.015);
  assert.ok(quiet > .15 && stronger > quiet);
  assert.equal(liveRhythmLevel(.3), 1);

  const context = new Proxy({
    peak: 100,
    createLinearGradient: () => ({addColorStop() {}}),
    quadraticCurveTo(_x, y) {
      if (this.strokeStyle !== '#9391ff') return;
      this.peak = Math.min(this.peak, y);
    },
  }, {get: (target, key) => target[key] ?? (() => {})});
  const canvas = {clientWidth: 360, clientHeight: 100, getContext: () => context};
  const scale = globalThis.devicePixelRatio;
  globalThis.devicePixelRatio = 1;
  try {
    drawKaraokeChart(canvas, {
      pos: 3, reference: null, notes: [], rhythm: [], pitchStyle: 'bars', activePitch: 0,
      voice: [[0, 0], [0, .003], [0, .015], [0, 0]],
    });
  } finally {
    if (scale === undefined) delete globalThis.devicePixelRatio;
    else globalThis.devicePixelRatio = scale;
  }
  // 即使未检测到稳定音高，本人的发声强弱也应形成波形。
  assert.ok(context.peak < 91);
});
