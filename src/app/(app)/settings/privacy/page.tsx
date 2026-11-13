import { privateChatsEnabled } from "@/lib/chat/private-chat";
import { requireUserId } from "@/lib/auth/current-user";
import { PrivacySettings } from "./privacy-settings";

export const dynamic = "force-dynamic";

export default async function PrivacySettingsPage() {
  await requireUserId();
  return <PrivacySettings available={privateChatsEnabled()} />;
}
