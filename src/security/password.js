import { promisify } from "node:util";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const scryptAsync = promisify(scrypt);
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 200;

function normalizePassword(password) {
  return String(password ?? "");
}

export async function hashPassword(password) {
  const value = normalizePassword(password);
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`密码长度必须为 ${PASSWORD_MIN_LENGTH}～${PASSWORD_MAX_LENGTH} 个字符`);
  }
  const salt = randomBytes(16);
  const derived = await scryptAsync(value, salt, 64);
  return `scrypt$${salt.toString("hex")}$${Buffer.from(derived).toString("hex")}`;
}

export async function verifyPassword(password, passwordHash) {
  const value = normalizePassword(password);
  const hash = String(passwordHash || "");
  const parts = hash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  if (!salt.length || !expected.length) return false;
  const derived = Buffer.from(await scryptAsync(value, salt, expected.length));
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}
