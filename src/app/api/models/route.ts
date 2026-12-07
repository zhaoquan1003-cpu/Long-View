import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getAvailableModels } from "@/lib/config";
import { jsonError } from "@/lib/http";

export async function GET() {
  if (!(await getCurrentUser())) return jsonError("请先登录。", 401);
  return NextResponse.json({ models: await getAvailableModels(), defaultModel: process.env.DEFAULT_MODEL || "auto" });
}
