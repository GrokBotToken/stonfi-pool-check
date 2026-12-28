// TON user-friendly address helpers: decode base64url, verify CRC16-CCITT, and compare
// addresses across bounceable (EQ...) and non-bounceable (UQ...) forms.

const CRC16_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
})();

export function crc16(bytes) {
  let crc = 0;
  for (const b of bytes) crc = ((crc << 8) ^ CRC16_TABLE[((crc >> 8) ^ b) & 0xff]) & 0xffff;
  return crc;
}

/** Returns { workchain, hash: hex } or null if not a valid user-friendly address. */
export function decodeFriendly(addr) {
  if (typeof addr !== "string" || !/^[A-Za-z0-9_+/-]{48}$/.test(addr)) return null;
  let buf;
  try {
    buf = Buffer.from(addr.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  } catch {
    return null;
  }
  if (buf.length !== 36) return null;
  const body = buf.subarray(0, 34);
  const check = (buf[34] << 8) | buf[35];
  if (crc16(body) !== check) return null;
  const wc = body[1] === 0xff ? -1 : body[1];
  return { workchain: wc, hash: body.subarray(2).toString("hex") };
}

export function isFriendlyAddress(addr) {
  return decodeFriendly(addr) !== null;
}

/** Canonical key "wc:hash" so EQ... and UQ... forms of one address compare equal. */
export function addressKey(addr) {
  const d = decodeFriendly(addr);
  return d ? `${d.workchain}:${d.hash}` : String(addr);
}

export function sameAddress(a, b) {
  return addressKey(a) === addressKey(b);
}
