import { Rng } from './rng';

/**
 * A tiny, untrained, randomly mutated neural net (in the spirit of Fraser
 * Price's particles). It never learns within a lifetime; selection is the
 * only teacher. It is the sprite's inner aspect: given what it senses, how
 * does it spend what it has?
 *
 * inputs (12): bias, reserve, integrity, income/upkeep, light per area,
 *              water, runoff, minerals, fog, crowding, age, extent
 * outputs (6): softmax over [extend, entrench, seed, split, store]
 *              (plus the genome's priors) and sigmoid pigment expression
 */
export const BRAIN_IN = 12;
export const BRAIN_HID = 8;
export const BRAIN_OUT = 6;
export const BRAIN_SIZE = BRAIN_IN * BRAIN_HID + BRAIN_HID + BRAIN_HID * BRAIN_OUT + BRAIN_OUT;

export function randomBrain(rng: Rng): Float32Array {
  const w = new Float32Array(BRAIN_SIZE);
  for (let i = 0; i < BRAIN_SIZE; i++) w[i] = rng.normal() * 0.7;
  return w;
}

export function mutateBrain(w: Float32Array, rng: Rng, rate = 1): Float32Array {
  const out = new Float32Array(w);
  for (let i = 0; i < BRAIN_SIZE; i++) {
    if (rng.chance(0.2 * rate)) out[i] += rng.normal() * 0.18 * rate;
    if (rng.chance(0.005 * rate)) out[i] = rng.normal() * 0.7;
  }
  return out;
}

const hidden = new Float32Array(BRAIN_HID);
const outv = new Float32Array(BRAIN_OUT);

/** Returns the allocation over the five strategies in `alloc`, and pigment expression. */
export function think(w: Float32Array, x: ArrayLike<number>, prior: ArrayLike<number>, alloc: Float32Array): number {
  let o = 0;
  for (let h = 0; h < BRAIN_HID; h++) {
    let s = 0;
    for (let i = 0; i < BRAIN_IN; i++) s += w[o + h * BRAIN_IN + i] * x[i];
    hidden[h] = s;
  }
  o += BRAIN_IN * BRAIN_HID;
  for (let h = 0; h < BRAIN_HID; h++) hidden[h] = Math.tanh(hidden[h] + w[o + h]);
  o += BRAIN_HID;
  for (let k = 0; k < BRAIN_OUT; k++) {
    let s = 0;
    for (let h = 0; h < BRAIN_HID; h++) s += w[o + k * BRAIN_HID + h] * hidden[h];
    outv[k] = s;
  }
  o += BRAIN_HID * BRAIN_OUT;
  for (let k = 0; k < BRAIN_OUT; k++) outv[k] += w[o + k];
  let m = -Infinity;
  for (let k = 0; k < 5; k++) m = Math.max(m, outv[k] + prior[k]);
  let z = 0;
  for (let k = 0; k < 5; k++) z += alloc[k] = Math.exp(outv[k] + prior[k] - m);
  for (let k = 0; k < 5; k++) alloc[k] /= z;
  return 1 / (1 + Math.exp(-outv[5]));
}
