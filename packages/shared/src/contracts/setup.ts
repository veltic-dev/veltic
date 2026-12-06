import { z } from "zod";
import { signinEmail } from "../domain/signin.ts";

const commonPasswords = new Set([
  "password1234",
  "password12345",
  "password123456",
  "123456789012",
  "1234567890123456",
  "qwertyuiop12",
  "qwerty123456",
  "administrator",
  "admin12345678",
  "letmein123456",
  "welcome12345",
  "welcome123456",
  "changeme12345",
  "iloveyou12345",
  "abcdefghijkl",
  "veltic-dev-password",
]);
export const instancePassword = z
  .string()
  .min(12, "Use at least 12 characters.")
  .max(128)
  .refine((value) => !commonPasswords.has(value.toLowerCase()), "Choose a less common password.");
export const setupCode = z
  .string()
  .trim()
  .toUpperCase()
  .transform((value) => value.replaceAll("-", ""))
  .pipe(z.string().regex(/^[A-Z2-9]{8}$/, "Enter the 8-character code from the server logs."));
export const setupPublicContracts = {
  status: {
    name: "setup.status",
    input: z.object({}),
    output: z.object({
      required: z.boolean(),
      step: z.enum(["owner", "models", "optional"]),
      passwordSignin: z.boolean(),
    }),
  },
  verifyCode: {
    name: "setup.verifyCode",
    input: z.object({ code: setupCode }),
    output: z.object({ ok: z.literal(true) }),
  },
  claim: {
    name: "setup.claim",
    input: z.object({
      code: setupCode,
      name: z.string().trim().min(1).max(100),
      email: signinEmail,
      password: instancePassword,
      organization: z.string().trim().min(1).max(100),
    }),
    output: z.object({ email: signinEmail }),
  },
  complete: {
    name: "setup.complete",
    input: z.object({ officialClisOnly: z.boolean() }),
    output: z.object({ ok: z.literal(true) }),
  },
} as const;
