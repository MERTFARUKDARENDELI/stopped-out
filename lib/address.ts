const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** True for a Solana address: base58 text that decodes to exactly 32 bytes. */
export function isWallet(x: unknown): x is string {
  if (typeof x !== "string" || x.length < 32 || x.length > 44) return false;
  let n = BigInt(0);
  for (const c of x) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) return false;
    n = n * BigInt(58) + BigInt(i);
  }
  const zeros = x.length - x.replace(/^1+/, "").length;
  const hex = n.toString(16);
  const bytes = n === BigInt(0) ? 0 : Math.ceil(hex.length / 2);
  return zeros + bytes === 32;
}
