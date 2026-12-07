import { redirect } from "next/navigation";
import { ChatApp } from "@/components/chat-app";
import { getCurrentUser } from "@/lib/auth";

export default async function ChatPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <ChatApp initialUser={{ id: user.id, email: user.email, role: user.role }} />;
}
