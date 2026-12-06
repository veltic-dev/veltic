import { useMutation, useQuery } from "@tanstack/react-query";
import { deviceDecision, deviceUserCode, deviceVerification } from "@veltic/shared";

const errorText = (body: { error?: string }) =>
  body.error === "expired_token"
    ? "This code has expired. Request a new code on your phone."
    : body.error === "access_denied"
      ? "This code belongs to another signed-in account. Request a new code on your phone."
      : "This code is invalid or has already been used. Request a new code on your phone.";

export function useDeviceRequest(userCode: string) {
  return useQuery({
    queryKey: ["device-request", userCode],
    enabled: deviceUserCode.safeParse(userCode).success,
    retry: false,
    queryFn: async () => {
      const response = await fetch(`/api/auth/device?user_code=${encodeURIComponent(userCode)}`);
      const body = await response.json();
      if (!response.ok) throw new Error(errorText(body));
      if (body.status !== "pending") throw new Error(errorText(body));
      return deviceVerification.parse(body);
    },
  });
}

export function useDeviceDecision() {
  return useMutation({
    mutationFn: async ({ userCode, decision }: { userCode: string; decision: "approve" | "deny" }) => {
      const input = deviceDecision.parse({ userCode });
      const verification = await fetch(`/api/auth/device?user_code=${encodeURIComponent(input.userCode)}`);
      const verified = await verification.json();
      if (!verification.ok) throw new Error(errorText(verified));
      const response = await fetch(`/api/auth/device/${decision}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) throw new Error(errorText(await response.json()));
      return decision;
    },
  });
}
