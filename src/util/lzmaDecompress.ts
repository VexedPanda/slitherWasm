/**
 * Decompresses LZMA data in the .lzma ("LZMA_Alone") format, e.g. from `xz --format=lzma`, which compresses the pattern
 * rule data (data/mixed-groups/, see bin/compress-rule-data.js) about 30% smaller than deflate. It follows the
 * reference decoder in the LZMA SDK (DOC/lzma-specification.txt, public domain), but decodes straight into the output,
 * so the header must have the uncompressed size (the dictionary is then the output itself).
 */
export const lzmaDecompress = (input: Uint8Array): Uint8Array => {
  if (input.length < 13) {
    throw new Error('LZMA: truncated header');
  }

  let properties = input[0];
  if (properties >= 9 * 5 * 5) {
    throw new Error('LZMA: bad properties');
  }
  const lc = properties % 9;
  properties = Math.floor(properties / 9);
  const lp = properties % 5;
  const pb = Math.floor(properties / 5);

  // (bytes 1-4 are the dictionary size, which we don't need)
  let size = 0;
  let sizeKnown = false;
  for (let i = 7; i >= 0; i--) {
    const byte = input[5 + i];
    sizeKnown ||= byte !== 0xff;
    size = size * 256 + byte;
  }
  if (!sizeKnown || size > 0x7fffffff) {
    throw new Error('LZMA: the uncompressed size is needed');
  }
  const output = new Uint8Array(size);

  // Range decoder state: [range, code], unsigned 32-bit. (In a typed array, since the helper functions below change
  // them, and numbers that don't fit in a small integer would otherwise be boxed on every change, which is far slower.)
  let inputIndex = 13;
  if (input[inputIndex++] !== 0) {
    throw new Error('LZMA: bad range coder start');
  }
  const rc = new Uint32Array(2);
  rc[0] = 0xffffffff;
  for (let i = 0; i < 4; i++) {
    rc[1] = rc[1] * 256 + input[inputIndex++];
  }
  if (rc[1] === rc[0]) {
    throw new Error('LZMA: corrupt data');
  }

  // All probabilities in one array, at these offsets
  const NUM_STATES = 12;
  const POS_STATES_MAX = 1 << 4;
  const IS_MATCH = 0;
  const IS_REP = IS_MATCH + NUM_STATES * POS_STATES_MAX;
  const IS_REP_G0 = IS_REP + NUM_STATES;
  const IS_REP_G1 = IS_REP_G0 + NUM_STATES;
  const IS_REP_G2 = IS_REP_G1 + NUM_STATES;
  const IS_REP0_LONG = IS_REP_G2 + NUM_STATES;
  const POS_SLOT = IS_REP0_LONG + NUM_STATES * POS_STATES_MAX; // 4 trees of 6 bits
  const POS_DECODERS = POS_SLOT + (4 << 6); // 1 + 128 (full distances) - 14 (end pos model index)
  const ALIGN = POS_DECODERS + 115; // 4 bits
  const LEN_DECODER = ALIGN + 16;
  // Each length decoder: choice, choice 2, low (16 trees of 3 bits), mid (16 trees of 3 bits), high (8 bits)
  const LEN_CHOICE = 0;
  const LEN_CHOICE_2 = 1;
  const LEN_LOW = 2;
  const LEN_MID = LEN_LOW + (POS_STATES_MAX << 3);
  const LEN_HIGH = LEN_MID + (POS_STATES_MAX << 3);
  const LEN_DECODER_SIZE = LEN_HIGH + 256;
  const REP_LEN_DECODER = LEN_DECODER + LEN_DECODER_SIZE;
  const LITERAL = REP_LEN_DECODER + LEN_DECODER_SIZE;
  const probs = new Uint16Array(LITERAL + (0x300 << (lc + lp))).fill(1 << 10);

  const decodeBit = (index: number): number => {
    const prob = probs[index];
    const range = rc[0];
    const code = rc[1];
    const bound = (range >>> 11) * prob;
    if (code < bound) {
      probs[index] = prob + (((1 << 11) - prob) >>> 5);
      if (bound < 0x1000000) {
        rc[0] = bound * 256;
        rc[1] = code * 256 + input[inputIndex++];
      } else {
        rc[0] = bound;
      }
      return 0;
    } else {
      probs[index] = prob - (prob >>> 5);
      if (range - bound < 0x1000000) {
        rc[0] = (range - bound) * 256;
        rc[1] = (code - bound) * 256 + input[inputIndex++];
      } else {
        rc[0] = range - bound;
        rc[1] = code - bound;
      }
      return 1;
    }
  };

  const decodeDirectBits = (numBits: number): number => {
    let result = 0;
    let range = rc[0];
    let code = rc[1];
    for (; numBits > 0; numBits--) {
      range = range >>> 1;
      let bit = 0;
      if (code >= range) {
        code -= range;
        bit = 1;
      }
      result = result * 2 + bit;
      if (range < 0x1000000) {
        range *= 256;
        code = code * 256 + input[inputIndex++];
      }
    }
    rc[0] = range;
    rc[1] = code;
    return result;
  };

  const decodeBitTree = (base: number, numBits: number): number => {
    let m = 1;
    for (let i = 0; i < numBits; i++) {
      m = (m << 1) + decodeBit(base + m);
    }
    return m - (1 << numBits);
  };

  const decodeReverseBitTree = (base: number, numBits: number): number => {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < numBits; i++) {
      const bit = decodeBit(base + m);
      m = (m << 1) + bit;
      symbol |= bit << i;
    }
    return symbol;
  };

  const decodeLength = (base: number, posState: number): number => {
    if (decodeBit(base + LEN_CHOICE) === 0) {
      return decodeBitTree(base + LEN_LOW + (posState << 3), 3);
    }
    if (decodeBit(base + LEN_CHOICE_2) === 0) {
      return 8 + decodeBitTree(base + LEN_MID + (posState << 3), 3);
    }
    return 16 + decodeBitTree(base + LEN_HIGH, 8);
  };

  const decodeDistance = (length: number): number => {
    const lenState = length > 3 ? 3 : length;
    const posSlot = decodeBitTree(POS_SLOT + (lenState << 6), 6);
    if (posSlot < 4) {
      return posSlot;
    }
    const numDirectBits = (posSlot >>> 1) - 1;
    let distance = (2 | (posSlot & 1)) * 2 ** numDirectBits;
    if (posSlot < 14) {
      distance += decodeReverseBitTree(POS_DECODERS + distance - posSlot, numDirectBits);
    } else {
      distance += decodeDirectBits(numDirectBits - 4) * 16;
      distance += decodeReverseBitTree(ALIGN, 4);
    }
    return distance;
  };

  const pbMask = (1 << pb) - 1;
  const lpMask = (1 << lp) - 1;
  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;
  let outputIndex = 0;

  while (outputIndex < size) {
    const posState = outputIndex & pbMask;

    if (decodeBit(IS_MATCH + (state << 4) + posState) === 0) {
      // Literal
      const previousByte = outputIndex > 0 ? output[outputIndex - 1] : 0;
      const base = LITERAL + 0x300 * (((outputIndex & lpMask) << lc) + (previousByte >>> (8 - lc)));
      let symbol = 1;
      if (state >= 7) {
        let matchByte = output[outputIndex - rep0 - 1];
        do {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte <<= 1;
          const bit = decodeBit(base + ((1 + matchBit) << 8) + symbol);
          symbol = (symbol << 1) | bit;
          if (matchBit !== bit) {
            break;
          }
        } while (symbol < 0x100);
      }
      while (symbol < 0x100) {
        symbol = (symbol << 1) | decodeBit(base + symbol);
      }
      output[outputIndex++] = symbol - 0x100;
      state =
        state < 4 ? 0
        : state < 10 ? state - 3
        : state - 6;
      continue;
    }

    let length;
    if (decodeBit(IS_REP + state) !== 0) {
      if (outputIndex === 0) {
        throw new Error('LZMA: corrupt data');
      }
      if (decodeBit(IS_REP_G0 + state) === 0) {
        if (decodeBit(IS_REP0_LONG + (state << 4) + posState) === 0) {
          // Short rep: one byte
          state = state < 7 ? 9 : 11;
          output[outputIndex] = output[outputIndex - rep0 - 1];
          outputIndex++;
          continue;
        }
      } else {
        let distance;
        if (decodeBit(IS_REP_G1 + state) === 0) {
          distance = rep1;
        } else {
          if (decodeBit(IS_REP_G2 + state) === 0) {
            distance = rep2;
          } else {
            distance = rep3;
            rep3 = rep2;
          }
          rep2 = rep1;
        }
        rep1 = rep0;
        rep0 = distance;
      }
      length = decodeLength(REP_LEN_DECODER, posState);
      state = state < 7 ? 8 : 11;
    } else {
      rep3 = rep2;
      rep2 = rep1;
      rep1 = rep0;
      length = decodeLength(LEN_DECODER, posState);
      state = state < 7 ? 7 : 10;
      rep0 = decodeDistance(length);
      if (rep0 === 0xffffffff) {
        // End marker (only valid at the end, which the loop condition would have stopped at)
        throw new Error('LZMA: data ended early');
      }
      if (rep0 >= outputIndex) {
        throw new Error('LZMA: corrupt data');
      }
    }

    length += 2;
    if (outputIndex + length > size) {
      throw new Error('LZMA: corrupt data');
    }
    const source = outputIndex - rep0 - 1;
    for (let i = 0; i < length; i++) {
      output[outputIndex + i] = output[source + i];
    }
    outputIndex += length;
  }

  return output;
};

// For base64 of LZMA data (as in data/mixed-groups/, see bin/compress-rule-data.js)
export const lzmaDecompressBase64 = (base64: string): Uint8Array => {
  const binary = atob(base64);
  const input = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    input[i] = binary.charCodeAt(i);
  }
  return lzmaDecompress(input);
};
