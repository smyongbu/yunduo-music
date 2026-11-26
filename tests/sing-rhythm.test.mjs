import assert from 'node:assert/strict';
import test from 'node:test';
import {vocalAccents} from '../web/app/sing-rhythm.js';

const silence = length => Array(length).fill(0);
const phrase = () => [...silence(20), .03, .1, .18, .2, .18, .12, .06, .02, ...silence(15), .02, .08, .16, .18, .14, .06, .01, ...silence(20)];

test('静音、空数据和无效采样间隔不产生标记', () => {
  for (const input of [[], silence(100), [NaN, Infinity, -1], Array(100).fill(.00001)])
    assert.deepEqual(vocalAccents(input), []);
  for (const step of [0, -1, NaN, Infinity]) assert.deepEqual(vocalAccents(phrase(), step), []);
});

test('一段持续长音只标记起音，不把小幅颤动和衰减尾音铺满', () => {
  const sustained = [...silence(20), ...Array.from({length:100}, (_, i) => .2 + .008 * Math.sin(i)),
    ...Array.from({length:40}, (_, i) => .2 * Math.exp(-i / 8)), ...silence(20)];
  const accents = vocalAccents(sustained);
  assert.equal(accents.length, 1);
  assert.ok(accents[0].time >= .9 && accents[0].time <= 1.1);
});

test('两次独立发声保留各自起点，停顿期间留白', () => {
  const accents = vocalAccents(phrase());
  assert.equal(accents.length, 2);
  assert.ok(accents[0].time >= 1 && accents[0].time <= 1.15);
  assert.ok(accents[1].time >= 2.15 && accents[1].time <= 2.3);
});

test('音量整体缩小后，正常可听范围内的节奏时间不改变', () => {
  const loud = vocalAccents(phrase());
  const quiet = vocalAccents(phrase().map(x => x * .05));
  assert.deepEqual(quiet.map(x => x.time), loud.map(x => x.time));
});

test('密集抖动有最小间隔，结果有序、有限且不依赖播放位置', () => {
  const input = Array.from({length:2000}, (_, i) => .08 * (1 + Math.sin(i * 1.3)));
  const accents = vocalAccents(input);
  assert.ok(accents.length > 0);
  accents.forEach((accent, i) => {
    assert.ok(Number.isFinite(accent.time) && accent.strength > 0 && accent.strength <= 1);
    if (i) assert.ok(accent.time - accents[i - 1].time >= .2 - 1e-9);
  });
  assert.deepEqual(vocalAccents(input), accents);
});
