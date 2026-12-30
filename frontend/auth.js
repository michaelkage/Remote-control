import { createAuthClient } from "https://esm.sh/@neon/auth";
const authUrl = window.REMOTE_CONFIG?.NEON_AUTH_URL;
if (!authUrl) throw new Error("Neon Auth URL is not configured.");
export const authClient = createAuthClient(authUrl);
export async function getAccessToken() {
  const result = await authClient.token();
  if (result.error) throw new Error(result.error.message || "Could not refresh your session.");
  const token = result.data?.token;
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  return token;
}
