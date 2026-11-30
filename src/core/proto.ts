export type ProtoFieldValue = number | Buffer;
export type ProtoMessage = Map<number, ProtoFieldValue[]>;

export function readVarint(buf: Uint8Array, offset: number): [number, number] {
  let low = 0;
  let high = 0;
  let shift = 0;
  let i = offset;

  while (i < buf.length) {
    const byte = buf[i++];
    if (shift < 28) {
      low |= (byte & 0x7f) << shift;
    } else if (shift === 28) {
      low |= (byte & 0x0f) << 28;
      high |= (byte & 0x70) >>> 4;
    } else {
      high |= (byte & 0x7f) << (shift - 32);
    }
    if ((byte & 0x80) === 0) {
      break;
    }
    shift += 7;
    if (shift > 63) {
      break;
    }
  }

  const value = high ? (high >>> 0) * 4294967296 + (low >>> 0) : low >>> 0;
  return [value, i];
}

export function decodeProtoMessage(input: Uint8Array | Buffer | null | undefined): ProtoMessage {
  const fields: ProtoMessage = new Map();
  if (!input || !input.length) {
    return fields;
  }
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);

  let pos = 0;
  while (pos < buf.length) {
    const [tag, nextPos] = readVarint(buf, pos);
    pos = nextPos;
    const fieldNumber = tag >>> 3;
    const wireType = tag & 7;
    if (!fieldNumber) {
      break;
    }

    let val: ProtoFieldValue;
    if (wireType === 0) {
      [val, pos] = readVarint(buf, pos);
    } else if (wireType === 2) {
      const [len, dataStart] = readVarint(buf, pos);
      if (len < 0 || dataStart + len > buf.length) {
        break;
      }
      val = buf.subarray(dataStart, dataStart + len);
      pos = dataStart + len;
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) {
        break;
      }
      val = buf.subarray(pos, pos + 8);
      pos += 8;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) {
        break;
      }
      val = buf.subarray(pos, pos + 4);
      pos += 4;
    } else {
      break;
    }

    let arr = fields.get(fieldNumber);
    if (!arr) {
      arr = [];
      fields.set(fieldNumber, arr);
    }
    arr.push(val);
  }
  return fields;
}

export function firstField(msg: ProtoMessage | null | undefined, field: number): ProtoFieldValue | null {
  return msg?.get(field)?.[0] ?? null;
}

export function firstNumber(msg: ProtoMessage | null | undefined, field: number, fallback = 0): number {
  const v = firstField(msg, field);
  return typeof v === 'number' ? v : fallback;
}

export function subMessage(msg: ProtoMessage | null | undefined, field: number): ProtoMessage {
  const v = firstField(msg, field);
  return v && typeof v !== 'number' ? decodeProtoMessage(v) : new Map();
}

export function firstString(msg: ProtoMessage | null | undefined, field: number): string {
  const v = firstField(msg, field);
  if (!v || typeof v === 'number') {
    return '';
  }
  return Buffer.isBuffer(v) ? v.toString('utf8') : Buffer.from(v).toString('utf8');
}

export function decodeTimestampMs(val: ProtoFieldValue | null | undefined): number | null {
  if (!val || typeof val === 'number') {
    return null;
  }
  const msg = decodeProtoMessage(val);
  const seconds = firstNumber(msg, 1, 0);
  const nanos = firstNumber(msg, 2, 0);
  if (!seconds && !nanos) {
    return null;
  }
  return seconds * 1000 + Math.round(nanos / 1_000_000);
}

export function decodePackedVarints(values: ProtoFieldValue[] = []): number[] {
  const out: number[] = [];
  for (const entry of values) {
    if (typeof entry === 'number') {
      out.push(entry);
      continue;
    }
    if (!entry || !entry.length) {
      continue;
    }
    let pos = 0;
    while (pos < entry.length) {
      const [num, next] = readVarint(entry, pos);
      out.push(num);
      if (next <= pos) {
        break;
      }
      pos = next;
    }
  }
  return out;
}

