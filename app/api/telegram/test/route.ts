import { NextResponse } from "next/server";
import { sendTestMessage } from "@/src/lib/rextora/telegramService";
import { denyUnlessPermitted } from "@/src/lib/rextora/auth/requireUser";

export async function POST(request: Request) {
  const denied = await denyUnlessPermitted(request, "settings:write");
  if (denied) return denied;
  const result = await sendTestMessage();
  if ("blocked" in result && result.blocked) {
    return NextResponse.json(result, { status: 403 });
  }
  return NextResponse.json(result);
}
