import { expect, it } from "vitest";
import { emailSettingsView } from "./instance-email.ts";

it("ignores blank environment placeholders when stored email is configured", () => {
  expect(
    emailSettingsView(
      {
        emailProvider: "smtp",
        emailFrom: "Veltic <hello@example.com>",
        emailSecretCiphertext: "encrypted-value",
      },
      { EMAIL_FROM: "", SMTP_URL: "", RESEND_API_KEY: "" },
    ),
  ).toEqual({
    provider: "smtp",
    from: "Veltic <hello@example.com>",
    configured: true,
    source: "instance",
  });
  expect(emailSettingsView(undefined, { EMAIL_FROM: "", SMTP_URL: "", RESEND_API_KEY: "" })).toEqual({
    provider: null,
    from: null,
    configured: false,
    source: "none",
  });
});
