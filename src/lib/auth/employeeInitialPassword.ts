import { createHash, timingSafeEqual } from "node:crypto";

function normalizeLettersAndNumbers(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function normalizeEmployeeNumber(value: string) {
  const normalized = normalizeLettersAndNumbers(value.trim());
  const withoutLegacyPrefix = /^emp\d+$/u.test(normalized)
    ? normalized.slice(3)
    : normalized;

  return withoutLegacyPrefix.replace(/^0+/u, "") || "0";
}

export function deriveEmployeeInitialPassword(args: {
  lastName: string;
  employeeNo: string;
}) {
  return `${normalizeLettersAndNumbers(args.lastName)}${normalizeEmployeeNumber(
    args.employeeNo,
  )}`;
}

function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

export function verifyEmployeeInitialPassword(args: {
  password: string;
  lastName: string;
  employeeNo: string;
}) {
  const expected = digest(
    deriveEmployeeInitialPassword({
      lastName: args.lastName,
      employeeNo: args.employeeNo,
    }),
  );
  const actual = digest(args.password);

  return timingSafeEqual(actual, expected);
}
