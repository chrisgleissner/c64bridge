/*
C64 Bridge - Local RAG Embeddings
GPL-2.0-only
*/

import crypto from "node:crypto";

export type EmbeddingVector = Float32Array;

export interface EmbeddingModel {
  embed(text: string): Promise<EmbeddingVector>;
  /** The same direction in whole numbers, quick enough that an index needs no vectors: they follow from its texts. */
  whole?(text: string): number[];
  dim: number;
}

/**
 * Deterministic local embedding model using SHA-256 feature hashing.
 * Provides stable, cosine-comparable vectors without external services.
 */
export class LocalMiniHashEmbedding implements EmbeddingModel {
  public readonly dim: number;
  private readonly numHashBuckets: number;
  private readonly tokenRegex = /[A-Za-z0-9_$#]+|[^\s]/g;

  constructor(dim: number = 384, numHashBuckets: number = 2048) {
    this.dim = dim;
    this.numHashBuckets = numHashBuckets;
  }

  async embed(text: string): Promise<EmbeddingVector> {
    const vector = this.sums(text);
    const norm = Math.hypot(...Array.from(vector));
    if (norm > 0) {
      for (let i = 0; i < vector.length; i++) vector[i] /= norm;
    }
    return vector;
  }

  /** Every sum is a multiple of a quarter. */
  whole(text: string): number[] {
    return Array.from(this.sums(text), (value) => value * 4 + 0);
  }

  private sums(text: string): EmbeddingVector {
    const vector = new Float32Array(this.dim);
    if (!text) return vector;

    const tokens = text.match(this.tokenRegex) ?? [];
    if (tokens.length === 0) return vector;

    for (const token of tokens) {
      const h = this.hash(token);
      const bucket = h % this.numHashBuckets;
      const sign = (h & 1) === 0 ? 1 : -1;

      const base = (bucket * 3) % this.dim;
      vector[base] += sign * 1.0;
      vector[(base + 97) % this.dim] += sign * 0.5;
      vector[(base + 211) % this.dim] += sign * 0.25;
    }

    return vector;
  }

  /** The texts of the index repeat their words, so each word is hashed once. */
  private readonly hashes = new Map<string, number>();

  private hash(input: string): number {
    const known = this.hashes.get(input);
    if (known !== undefined) return known;
    const hash = crypto.createHash("sha256").update(input).digest().readUInt32BE(0);
    if (this.hashes.size < 50_000) this.hashes.set(input, hash);
    return hash;
  }
}

export function cosineSimilarity(a: EmbeddingVector, b: EmbeddingVector): number {
  if (a.length !== b.length) throw new Error("Vector size mismatch");
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
